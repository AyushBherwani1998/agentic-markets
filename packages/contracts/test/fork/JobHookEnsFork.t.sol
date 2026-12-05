// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm, console2} from "forge-std/Test.sol";

import {JobHookSubnameRegistrar} from "../../src/JobHookSubnameRegistrar.sol";
import {
    IPermissionedResolver,
    IRegistry,
    IReverseRegistrar,
    IUniversalResolver,
    IUserRegistry,
    RegistryRolesLib
} from "../../src/interfaces/ens/IENSv2.sol";
import {EnsNameLib} from "../../src/libraries/EnsNameLib.sol";
import {EnsSepolia} from "../../script/base/EnsSepolia.sol";
import {JobHookEnsSetup} from "../../script/base/JobHookEnsSetup.sol";
import {IEntryPoint, IHybridDeleGator, PackedUserOperation} from "./utils/ERC4337.sol";

/// @notice End-to-end proof on a Sepolia fork (in memory, nothing is broadcast):
///         register the parent on ENSv2, wire its UserRegistry and the JobHook registrar, then
///         send the web app's claim user operation from a real MetaMask Hybrid smart account
///         through EntryPoint v0.7 and resolve the result through the Universal Resolver.
///
///   SEPOLIA_RPC_URL=... forge test --match-path 'test/fork/*' -vv
///   forge test --match-path 'test/fork/*' --fork-url $SEPOLIA_RPC_URL -vv
///
/// Skipped when neither a fork nor SEPOLIA_RPC_URL is available.
contract JobHookEnsForkTest is Test, JobHookEnsSetup {
    IEntryPoint internal constant ENTRY_POINT = IEntryPoint(EnsSepolia.ENTRY_POINT_V07);
    IUniversalResolver internal constant UR = IUniversalResolver(EnsSepolia.UNIVERSAL_RESOLVER);
    IReverseRegistrar internal constant REVERSE = IReverseRegistrar(EnsSepolia.REVERSE_REGISTRAR);

    bytes32 internal constant PACKED_USER_OP_TYPEHASH = keccak256(
        "PackedUserOperation(address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData,address entryPoint)"
    );

    struct HybridAccount {
        address addr;
        address signer;
        uint256 signerKey;
        address factory;
        bytes factoryData;
    }

    EnsConfig internal cfg;
    address internal parentOwner;
    IUserRegistry internal registry;
    JobHookSubnameRegistrar internal registrar;
    address internal bundler;

    function setUp() public {
        if (block.chainid != EnsSepolia.CHAIN_ID) {
            string memory rpc = vm.envOr("SEPOLIA_RPC_URL", string(""));
            if (bytes(rpc).length == 0) {
                vm.skip(true);
                return;
            }
            vm.createSelectFork(rpc);
        }

        cfg = _loadConfig();
        // Use the real parent when it is still free (proves the exact deployment); otherwise
        // (e.g. after the real deploy) fall back to a throwaway parent.
        if (!cfg.ethRegistrar.isAvailable(cfg.parentLabel)) {
            cfg.parentLabel = string.concat("jobhook-fork-", vm.toString(block.number));
            cfg.parentName = string.concat(cfg.parentLabel, ".eth");
        }
        console2.log("parent:", cfg.parentName);

        // A fresh key, never used on Sepolia (the default anvil key has a 7702 delegation there
        // and fails ERC-1155 acceptance checks).
        parentOwner = makeAddr("jobhook-parent-owner");
        bundler = makeAddr("bundler");
        assertEq(parentOwner.code.length, 0, "parent owner must be a plain EOA");
        vm.deal(parentOwner, 1 ether);
        vm.deal(bundler, 1 ether);

        vm.startPrank(parentOwner);
        bytes32 secret = keccak256("jobhook fork test secret");
        cfg.ethRegistrar.commit(_commitment(cfg, parentOwner, secret));
        vm.warp(block.timestamp + cfg.ethRegistrar.MIN_COMMITMENT_AGE() + 1);
        _registerParent(cfg, parentOwner, secret);
        registry = _deployUserRegistry(cfg, parentOwner);
        _wireUserRegistry(cfg, registry);
        registrar = _deployRegistrar(cfg, registry, parentOwner);
        vm.stopPrank();
    }

    function test_parentIsRegisteredAndWired() public view {
        uint256 parentId = uint256(EnsNameLib.labelhash(cfg.parentLabel));
        assertEq(cfg.ethRegistry.getOwner(parentId), parentOwner, "parent owner");
        assertEq(address(cfg.ethRegistry.getSubregistry(cfg.parentLabel)), address(registry));
        assertEq(cfg.verifiableFactory.verifyContract(address(registry)), cfg.userRegistryImpl);

        (IRegistry parent, string memory label) = registry.getParent();
        assertEq(address(parent), address(cfg.ethRegistry), "canonical parent registry");
        assertEq(label, cfg.parentLabel, "canonical parent label");

        assertTrue(registry.hasRootRoles(RegistryRolesLib.ROLE_REGISTRAR, address(registrar)));
        assertTrue(registry.hasRootRoles(REGISTRY_ADMIN_ROLES, parentOwner));
        assertFalse(registry.hasRootRoles(RegistryRolesLib.ROLE_UNREGISTER, parentOwner));
        assertEq(address(registrar.REGISTRY()), address(registry));
        assertEq(registrar.parentName(), cfg.parentName);
        assertFalse(registrar.available("admin"), "reserved");
    }

    function test_claimInSameUserOpAsAccountDeployment() public {
        HybridAccount memory acct = _hybridAccount("privy-embedded-wallet-alice");
        string memory label = "alice";
        string memory name = string.concat(label, ".", cfg.parentName);
        address resolver = _predictResolver(acct.addr);

        assertEq(acct.factory, EnsSepolia.DELEGATOR_SIMPLE_FACTORY, "kit factory");
        assertEq(acct.addr.code.length, 0, "account starts counterfactual");
        assertEq(resolver.code.length, 0, "resolver starts counterfactual");
        assertTrue(registrar.available(label));

        (bool success,) = _sendClaimUserOp(acct, label, resolver);
        assertTrue(success, "user op failed");

        // The single user op deployed the real Hybrid DeleGator...
        assertGt(acct.addr.code.length, 0, "account deployed");
        assertEq(IHybridDeleGator(acct.addr).owner(), acct.signer, "account owner");

        // ...deployed its own PermissionedResolver through VerifiableFactory...
        assertEq(
            cfg.verifiableFactory.verifyContract(resolver),
            EnsSepolia.PERMISSIONED_RESOLVER_IMPL,
            "resolver is a verifiable PermissionedResolver proxy"
        );

        // ...and minted the subname token to the account in the parent's UserRegistry.
        uint256 labelId = uint256(EnsNameLib.labelhash(label));
        uint256 tokenId = registry.getTokenId(labelId);
        assertEq(registry.ownerOf(tokenId), acct.addr, "ERC-1155 owner");
        assertEq(registry.balanceOf(acct.addr, tokenId), 1, "ERC-1155 balance");
        assertEq(registry.getExpiry(labelId), type(uint64).max, "non-expiring");
        assertEq(registry.getResolver(label), resolver, "registry resolver");
        assertEq(registry.roles(labelId, acct.addr), registrar.OWNER_ROLES(), "token roles");
        assertEq(registrar.nameOf(acct.addr), name);
        assertFalse(registrar.available(label));

        // Forward resolution through the Universal Resolver (RootRegistry -> ETHRegistry ->
        // UserRegistry -> PermissionedResolver).
        bytes memory dnsName = EnsNameLib.dnsEncode(name);
        bytes32 node = EnsNameLib.namehash(name);
        (bytes memory result, address resolvedBy) =
            UR.resolve(dnsName, abi.encodeWithSignature("addr(bytes32)", node));
        assertEq(abi.decode(result, (address)), acct.addr, "UR addr(bytes32)");
        assertEq(resolvedBy, resolver, "UR resolver");
        (result,) = UR.resolve(dnsName, abi.encodeWithSignature("addr(bytes32,uint256)", node, 60));
        assertEq(abi.decode(result, (bytes)), abi.encodePacked(acct.addr), "UR addr(bytes32,60)");

        // Reverse (primary name) through the Universal Resolver, which also checks forward.
        (string memory primary,,) = UR.reverse(abi.encodePacked(acct.addr), 60);
        assertEq(primary, name, "UR reverse");
        console2.log("claimed", name, "for", acct.addr);
    }

    function test_takenLabelRevertsWholeBatch() public {
        HybridAccount memory alice = _hybridAccount("privy-embedded-wallet-alice");
        (bool ok,) = _sendClaimUserOp(alice, "alice", _predictResolver(alice.addr));
        assertTrue(ok);

        HybridAccount memory bob = _hybridAccount("privy-embedded-wallet-bob");
        address bobResolver = _predictResolver(bob.addr);
        (bool success, bytes memory reason) = _sendClaimUserOp(bob, "alice", bobResolver);
        assertFalse(success, "duplicate label must fail");
        assertGt(reason.length, 0, "revert reason surfaced");
        // initCode still ran (that's ERC-4337), but nothing from the batch persisted.
        assertGt(bob.addr.code.length, 0);
        assertEq(bobResolver.code.length, 0, "resolver deployment rolled back");
        assertEq(bytes(registrar.nameOf(bob.addr)).length, 0);
        (string memory primary,,) = _tryReverse(bob.addr);
        assertEq(bytes(primary).length, 0, "no primary name");
    }

    function test_secondClaimFromSameAccountReverts() public {
        HybridAccount memory acct = _hybridAccount("privy-embedded-wallet-alice");
        (bool ok,) = _sendClaimUserOp(acct, "alice", _predictResolver(acct.addr));
        assertTrue(ok);

        vm.prank(acct.addr);
        vm.expectRevert(
            abi.encodeWithSelector(
                JobHookSubnameRegistrar.AlreadyClaimed.selector, acct.addr, "alice"
            )
        );
        registrar.claim("alice2", address(0));
    }

    // ------------------------------------------------------------------
    // helpers
    // ------------------------------------------------------------------

    function _ownedResolverSalt(address owner) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode(keccak256("OwnedResolver"), owner, uint256(0))));
    }

    function _predictResolver(address account) internal view returns (address) {
        return cfg.verifiableFactory.predictProxyAddress(account, _ownedResolverSalt(account));
    }

    function _ffi(string memory mode, address owner, string memory params)
        internal
        returns (bytes memory)
    {
        string[] memory cmd = new string[](bytes(params).length == 0 ? 5 : 6);
        cmd[0] = "node";
        cmd[1] = "--no-warnings";
        cmd[2] = string.concat(vm.projectRoot(), "/test/fork/ffi/claim-userop.mts");
        cmd[3] = mode;
        cmd[4] = vm.toString(owner);
        if (cmd.length == 6) cmd[5] = params;
        return vm.ffi(cmd);
    }

    function _hybridAccount(string memory signerLabel) internal returns (HybridAccount memory a) {
        (a.signer, a.signerKey) = makeAddrAndKey(signerLabel);
        address entryPoint;
        (a.addr, a.factory, a.factoryData, entryPoint) =
            abi.decode(_ffi("account", a.signer, ""), (address, address, bytes, address));
        assertEq(entryPoint, address(ENTRY_POINT), "kit entry point");
    }

    function _claimCallData(HybridAccount memory a, string memory label, address resolver)
        internal
        returns (bytes memory)
    {
        string memory params = string.concat(
            '{"label":"',
            label,
            '","parentName":"',
            cfg.parentName,
            '","resolver":"',
            vm.toString(resolver),
            '","resolverDeployed":',
            resolver.code.length > 0 ? "true" : "false",
            ',"addresses":{"subnameRegistrar":"',
            vm.toString(address(registrar)),
            '","verifiableFactory":"',
            vm.toString(address(cfg.verifiableFactory)),
            '","permissionedResolverImpl":"',
            vm.toString(EnsSepolia.PERMISSIONED_RESOLVER_IMPL),
            '","reverseRegistrar":"',
            vm.toString(address(REVERSE)),
            '"}}'
        );
        return abi.decode(_ffi("calldata", a.signer, params), (bytes));
    }

    /// @dev Builds, signs (EIP-712, as the kit does) and submits the claim user op. No paymaster:
    ///      the account prefunds gas itself, standing in for Pimlico's sponsorship.
    function _sendClaimUserOp(HybridAccount memory a, string memory label, address resolver)
        internal
        returns (bool success, bytes memory revertReason)
    {
        PackedUserOperation memory op;
        op.sender = a.addr;
        op.nonce = ENTRY_POINT.getNonce(a.addr, 0);
        if (a.addr.code.length == 0) op.initCode = abi.encodePacked(a.factory, a.factoryData);
        op.callData = _claimCallData(a, label, resolver);
        op.accountGasLimits = bytes32((uint256(2_000_000) << 128) | 3_000_000);
        op.preVerificationGas = 100_000;
        op.gasFees = bytes32((uint256(1 gwei) << 128) | 2 gwei);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(a.signerKey, _userOpDigest(op));
        op.signature = abi.encodePacked(r, s, v);

        vm.deal(a.addr, 1 ether);
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.recordLogs();
        vm.prank(bundler, bundler);
        ENTRY_POINT.handleOps(ops, payable(bundler));

        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(ENTRY_POINT)) continue;
            if (logs[i].topics[0] == IEntryPoint.UserOperationEvent.selector) {
                (, success,,) = abi.decode(logs[i].data, (uint256, bool, uint256, uint256));
                found = true;
            } else if (logs[i].topics[0] == IEntryPoint.UserOperationRevertReason.selector) {
                (, revertReason) = abi.decode(logs[i].data, (uint256, bytes));
            }
        }
        assertTrue(found, "UserOperationEvent not emitted");
        if (!success) console2.logBytes(revertReason);
        if (success) {
            assertEq(
                IHybridDeleGator(a.addr).getPackedUserOperationTypedDataHash(op),
                _userOpDigest(op),
                "typed-data digest matches the account's"
            );
        }
    }

    function _userOpDigest(PackedUserOperation memory op) internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                PACKED_USER_OP_TYPEHASH,
                op.sender,
                op.nonce,
                keccak256(op.initCode),
                keccak256(op.callData),
                op.accountGasLimits,
                op.preVerificationGas,
                op.gasFees,
                keccak256(op.paymasterAndData),
                address(ENTRY_POINT)
            )
        );
        bytes32 domainSeparator = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("HybridDeleGator"),
                keccak256("1"),
                block.chainid,
                op.sender
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash));
    }

    function _tryReverse(address account)
        internal
        view
        returns (string memory primary, address resolver, address reverseResolver)
    {
        try UR.reverse(abi.encodePacked(account), 60) returns (
            string memory p, address r, address rr
        ) {
            return (p, r, rr);
        } catch {}
    }
}
