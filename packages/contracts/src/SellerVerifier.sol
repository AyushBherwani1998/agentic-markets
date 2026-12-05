// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IIdentityRegistry} from "./interfaces/IERC8004.sol";
import {
    IPermissionedRegistry,
    IPermissionedResolver,
    IRecordReads,
    IVerifiableFactory,
    RegistryRolesLib,
    ResolverRolesLib
} from "./interfaces/ens/IENSv2.sol";
import {AgentRegistrationLib} from "./libraries/AgentRegistrationLib.sol";
import {EnsNameLib} from "./libraries/EnsNameLib.sol";

/// @title SellerVerifier
/// @notice Stateless checks that a seller's ERC-8004 identity and ENSv2 setup are what JobHook
///         requires (docs/design.md, section 5.1). JobMarket runs `verify` at `registerSeller`;
///         apps can call `check` for a per-item checklist.
contract SellerVerifier {
    /// @notice One item per check, in this order.
    enum Check {
        AgentOwner,
        Label,
        NameOwner,
        Resolver,
        ResolverVerified,
        SellerResolverRoles,
        RecordsWriterRoles,
        AgentRegistration,
        ExecutorRegistry,
        ExecutorRegistryVerified,
        SellerRegistryRoles
    }

    uint256 public constant CHECK_COUNT = 11;

    IIdentityRegistry public immutable IDENTITY_REGISTRY;
    IPermissionedRegistry public immutable ETH_REGISTRY;
    IVerifiableFactory public immutable VERIFIABLE_FACTORY;
    address public immutable RESOLVER_IMPL;
    address public immutable REGISTRY_IMPL;
    /// @notice JobHookRecords: must hold the text role on every seller's main resolver.
    address public immutable RECORDS;

    error ZeroAddress();
    error CheckFailed(Check check);

    constructor(
        IIdentityRegistry identityRegistry,
        IPermissionedRegistry ethRegistry,
        IVerifiableFactory verifiableFactory,
        address resolverImpl,
        address registryImpl,
        address records
    ) {
        if (
            address(identityRegistry) == address(0) || address(ethRegistry) == address(0)
                || address(verifiableFactory) == address(0) || resolverImpl == address(0)
                || registryImpl == address(0) || records == address(0)
        ) revert ZeroAddress();
        IDENTITY_REGISTRY = identityRegistry;
        ETH_REGISTRY = ethRegistry;
        VERIFIABLE_FACTORY = verifiableFactory;
        RESOLVER_IMPL = resolverImpl;
        REGISTRY_IMPL = registryImpl;
        RECORDS = records;
    }

    /// @notice Reverts with `CheckFailed(check)` at the first failing check.
    ///         - `seller` owns or operates ERC-8004 `agentId`;
    ///         - `label` is one non-empty DNS label and `seller` owns `<label>.eth` (unexpired);
    ///         - the name's resolver is `resolver`, a verified PermissionedResolver proxy in which
    ///           `seller` holds no text, link or upgrade role (nor their admins), JobHookRecords holds
    ///           the text role and its admin, and the ENSIP-25 record for `agentId` reads "1";
    ///         - the name's subregistry is `executorRegistry`, a verified UserRegistry proxy in which
    ///           `seller` holds no upgrade role. (Other accounts can't be enumerated; the factory
    ///           deploys with the seller's grants only.)
    function verify(
        address seller,
        uint256 agentId,
        string calldata label,
        address resolver,
        address executorRegistry
    ) external view {
        bool[CHECK_COUNT] memory ok = _run(seller, agentId, label, resolver, executorRegistry);
        for (uint256 i; i < CHECK_COUNT; ++i) {
            if (!ok[i]) revert CheckFailed(Check(i));
        }
    }

    /// @notice Every check's result, for a checklist UI. Never reverts on bad input.
    function check(
        address seller,
        uint256 agentId,
        string calldata label,
        address resolver,
        address executorRegistry
    ) external view returns (bool[CHECK_COUNT] memory) {
        return _run(seller, agentId, label, resolver, executorRegistry);
    }

    /// @notice The ENSIP-25 key read on the seller's resolver.
    function agentRegistrationKey(uint256 agentId) public view returns (string memory) {
        return AgentRegistrationLib.key(block.chainid, address(IDENTITY_REGISTRY), agentId);
    }

    function _run(
        address seller,
        uint256 agentId,
        string calldata label,
        address resolver,
        address executorRegistry
    ) internal view returns (bool[CHECK_COUNT] memory ok) {
        ok[uint256(Check.AgentOwner)] = _try(
            address(IDENTITY_REGISTRY),
            abi.encodeCall(IIdentityRegistry.isAuthorizedOrOwner, (seller, agentId))
        );
        ok[uint256(Check.Label)] = _validLabel(label);
        if (!ok[uint256(Check.Label)]) return ok;

        ok[uint256(Check.NameOwner)] = seller != address(0)
            && ETH_REGISTRY.getOwner(uint256(keccak256(bytes(label)))) == seller;

        ok[uint256(Check.Resolver)] =
            resolver != address(0) && ETH_REGISTRY.getResolver(label) == resolver;
        ok[uint256(Check.ResolverVerified)] = _verified(resolver, RESOLVER_IMPL);
        if (ok[uint256(Check.ResolverVerified)]) {
            ok[uint256(Check.SellerResolverRoles)] = _resolverRolesOk(resolver, seller);
            IPermissionedResolver r = IPermissionedResolver(resolver);
            ok[uint256(Check.RecordsWriterRoles)] = r.hasRootRoles(
                ResolverRolesLib.ROLE_SET_TEXT, RECORDS
            ) && r.hasRootRoles(ResolverRolesLib.ROLE_SET_TEXT_ADMIN, RECORDS);
            ok[uint256(Check.AgentRegistration)] = keccak256(
                bytes(
                    readText(resolver, string.concat(label, ".eth"), agentRegistrationKey(agentId))
                )
            ) == keccak256("1");
        }

        ok[uint256(Check.ExecutorRegistry)] = executorRegistry != address(0)
            && address(ETH_REGISTRY.getSubregistry(label)) == executorRegistry;
        ok[uint256(Check.ExecutorRegistryVerified)] = _verified(executorRegistry, REGISTRY_IMPL);
        if (ok[uint256(Check.ExecutorRegistryVerified)]) {
            IPermissionedRegistry reg = IPermissionedRegistry(executorRegistry);
            ok[uint256(Check.SellerRegistryRoles)] = !reg.hasRootRoles(
                    RegistryRolesLib.ROLE_UPGRADE, seller
                ) && !reg.hasRootRoles(RegistryRolesLib.ROLE_UPGRADE_ADMIN, seller);
        }
    }

    /// @notice Reads a text record straight from a PermissionedResolver through ENSIP-10
    ///         `resolve` (it has no direct getter). Empty if the resolver doesn't answer.
    function readText(address resolver, string memory name, string memory key)
        public
        view
        returns (string memory)
    {
        bytes memory call = abi.encodeCall(IRecordReads.text, (EnsNameLib.namehash(name), key));
        try IPermissionedResolver(resolver).resolve(EnsNameLib.dnsEncode(name), call) returns (
            bytes memory ret
        ) {
            return ret.length < 64 ? "" : abi.decode(ret, (string));
        } catch {
            return "";
        }
    }

    function _resolverRolesOk(address resolver, address seller) internal view returns (bool) {
        uint256[6] memory forbidden = [
            ResolverRolesLib.ROLE_SET_TEXT,
            ResolverRolesLib.ROLE_SET_TEXT_ADMIN,
            ResolverRolesLib.ROLE_LINK,
            ResolverRolesLib.ROLE_LINK_ADMIN,
            ResolverRolesLib.ROLE_UPGRADE,
            ResolverRolesLib.ROLE_UPGRADE_ADMIN
        ];
        for (uint256 i; i < forbidden.length; ++i) {
            if (IPermissionedResolver(resolver).hasRootRoles(forbidden[i], seller)) return false;
        }
        return true;
    }

    /// @dev True only for a contract the VerifiableFactory deployed with `impl`.
    function _verified(address proxy, address impl) internal view returns (bool) {
        if (proxy == address(0) || proxy.code.length == 0) return false;
        try VERIFIABLE_FACTORY.verifyContract(proxy) returns (address actual) {
            return actual == impl;
        } catch {
            return false;
        }
    }

    function _validLabel(string calldata label) internal pure returns (bool) {
        bytes calldata b = bytes(label);
        if (b.length == 0 || b.length > 255) return false;
        for (uint256 i; i < b.length; ++i) {
            if (b[i] == ".") return false;
        }
        return true;
    }

    /// @dev A view call that returns `true`; reverts and bad return data count as false.
    function _try(address target, bytes memory data) internal view returns (bool) {
        (bool success, bytes memory ret) = target.staticcall(data);
        return success && ret.length >= 32 && abi.decode(ret, (bool));
    }
}
