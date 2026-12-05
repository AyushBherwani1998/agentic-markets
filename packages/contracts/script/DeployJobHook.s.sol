// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/libraries/Hooks.sol";

import {JobHook} from "../src/JobHook.sol";
import {JobHookRecords} from "../src/JobHookRecords.sol";
import {JobMarket} from "../src/JobMarket.sol";
import {JobRouter} from "../src/JobRouter.sol";
import {SellerVerifier} from "../src/SellerVerifier.sol";
import {IDelegationManager} from "../src/interfaces/IDelegationManager.sol";
import {IJobMarket, IJobMarketRouter} from "../src/interfaces/IJobMarket.sol";
import {IIdentityRegistry} from "../src/interfaces/IERC8004.sol";
import {IPermissionedRegistry, IVerifiableFactory} from "../src/interfaces/ens/IENSv2.sol";
import {EnsSepolia} from "./base/EnsSepolia.sol";
import {JobHookSepolia} from "./base/JobHookSepolia.sol";

/// @notice Deploys JobHookRecords, SellerVerifier, JobMarket, JobRouter and JobHook (at a mined
///         CREATE2 address carrying exactly the beforeSwap | afterSwap permission bits), wires
///         them together, and writes every address to deployments/sepolia/jobhook-contracts.json.
///
///   forge script script/DeployJobHook.s.sol --rpc-url $SEPOLIA_RPC_URL                 # dry run
///   forge script script/DeployJobHook.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
///
/// Env: DEPLOYER_PRIVATE_KEY; optional JOBHOOK_OWNER (two-step handover: the new owner must call
/// acceptOwnership on JobMarket and JobHookRecords), DISPUTE_RESOLVER, and the market config
/// (MIN_BOND, DISPUTE_BOND, MAX_FEE_BPS, WINDOW_NEW, WINDOW_TRUSTED, TRUSTED_AFTER,
/// DISPUTE_TIMEOUT, EXIT_DELAY). Third-party addresses default to JobHookSepolia / EnsSepolia.
contract DeployJobHook is Script {
    // CREATE2_FACTORY (forge-std Base): forge routes `new X{salt: s}` through it when broadcasting.
    uint160 internal constant HOOK_FLAGS = uint160(Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG);
    uint256 internal constant MAX_MINING_ITERATIONS = 500_000;

    struct Deployed {
        JobHookRecords records;
        SellerVerifier verifier;
        JobMarket market;
        JobRouter router;
        JobHook hook;
        bytes32 hookSalt;
    }

    function run() external returns (Deployed memory d) {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address owner = vm.envOr("JOBHOOK_OWNER", deployer);
        address poolManager = vm.envOr("POOL_MANAGER", JobHookSepolia.POOL_MANAGER);
        address ethRegistry = vm.envOr("ENS_ETH_REGISTRY", EnsSepolia.ETH_REGISTRY);
        console2.log("deployer:", deployer);
        console2.log("owner:   ", owner);

        vm.startBroadcast(pk);
        d.records = new JobHookRecords(deployer);
        d.verifier = new SellerVerifier(
            IIdentityRegistry(vm.envOr("IDENTITY_REGISTRY", JobHookSepolia.IDENTITY_REGISTRY)),
            IPermissionedRegistry(ethRegistry),
            IVerifiableFactory(vm.envOr("ENS_VERIFIABLE_FACTORY", EnsSepolia.VERIFIABLE_FACTORY)),
            vm.envOr("ENS_PERMISSIONED_RESOLVER_IMPL", EnsSepolia.PERMISSIONED_RESOLVER_IMPL),
            vm.envOr("ENS_USER_REGISTRY_IMPL", EnsSepolia.USER_REGISTRY_IMPL),
            address(d.records)
        );
        d.market = new JobMarket(
            deployer,
            JobMarket.Deps({
                bondToken: IERC20(vm.envOr("BOND_TOKEN", JobHookSepolia.USDC)),
                verifier: d.verifier,
                records: d.records
            }),
            _config()
        );
        d.router = new JobRouter(
            IPoolManager(poolManager),
            IJobMarketRouter(address(d.market)),
            IDelegationManager(vm.envOr("DELEGATION_MANAGER", JobHookSepolia.DELEGATION_MANAGER))
        );

        bytes memory hookArgs =
            abi.encode(poolManager, address(d.market), address(d.router), ethRegistry);
        address predicted;
        (d.hookSalt, predicted) = mineHookSalt(hookArgs);
        d.hook = new JobHook{salt: d.hookSalt}(
            IPoolManager(poolManager),
            IJobMarket(address(d.market)),
            address(d.router),
            IPermissionedRegistry(ethRegistry)
        );
        require(address(d.hook) == predicted, "hook address mismatch");

        d.market.setHook(address(d.hook));
        d.market.setRouter(address(d.router));
        d.records.setMarket(address(d.market));
        address resolver = vm.envOr("DISPUTE_RESOLVER", owner);
        if (resolver != deployer) d.market.setDisputeResolver(resolver);
        if (owner != deployer) {
            d.market.transferOwnership(owner);
            d.records.transferOwnership(owner);
        }
        vm.stopBroadcast();

        _write(d, owner);
    }

    /// @notice First salt whose CREATE2 address has exactly JobHook's permission bits in its low
    ///         14 bits (v4 reads hook permissions from the address).
    function mineHookSalt(bytes memory constructorArgs)
        public
        pure
        returns (bytes32 salt, address hook)
    {
        bytes32 initCodeHash =
            keccak256(abi.encodePacked(type(JobHook).creationCode, constructorArgs));
        for (uint256 i; i < MAX_MINING_ITERATIONS; ++i) {
            salt = bytes32(i);
            hook = _create2(salt, initCodeHash);
            if (uint160(hook) & Hooks.ALL_HOOK_MASK == HOOK_FLAGS) return (salt, hook);
        }
        revert("no hook salt found");
    }

    function _create2(bytes32 salt, bytes32 initCodeHash) internal pure returns (address) {
        return address(
            uint160(
                uint256(
                    keccak256(abi.encodePacked(bytes1(0xff), CREATE2_FACTORY, salt, initCodeHash))
                )
            )
        );
    }

    function _config() internal view returns (JobMarket.Config memory) {
        return JobMarket.Config({
            minBond: uint128(vm.envOr("MIN_BOND", uint256(10e6))), // 10 USDC
            disputeBond: uint128(vm.envOr("DISPUTE_BOND", uint256(5e6))), // 5 USDC
            maxFeeBps: uint16(vm.envOr("MAX_FEE_BPS", uint256(500))),
            windowNew: uint32(vm.envOr("WINDOW_NEW", uint256(1 days))),
            windowTrusted: uint32(vm.envOr("WINDOW_TRUSTED", uint256(1 hours))),
            trustedAfter: uint32(vm.envOr("TRUSTED_AFTER", uint256(10))),
            disputeTimeout: uint32(vm.envOr("DISPUTE_TIMEOUT", uint256(2 days))),
            exitDelay: uint32(vm.envOr("EXIT_DELAY", uint256(2 days)))
        });
    }

    function _write(Deployed memory d, address owner) internal {
        string memory k = "jobhook";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "owner", owner);
        vm.serializeAddress(k, "JobHookRecords", address(d.records));
        vm.serializeAddress(k, "SellerVerifier", address(d.verifier));
        vm.serializeAddress(k, "JobMarket", address(d.market));
        vm.serializeAddress(k, "JobRouter", address(d.router));
        vm.serializeBytes32(k, "JobHookSalt", d.hookSalt);
        string memory json = vm.serializeAddress(k, "JobHook", address(d.hook));
        // Only a real broadcast records addresses; a dry run writes beside it.
        bool live = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)
            || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        string memory file = live ? "jobhook-contracts.json" : "jobhook-contracts.dry-run.json";
        if (block.chainid == EnsSepolia.CHAIN_ID) {
            vm.writeJson(json, string.concat(vm.projectRoot(), "/deployments/sepolia/", file));
        }
        console2.log("JobHookRecords:", address(d.records));
        console2.log("SellerVerifier:", address(d.verifier));
        console2.log("JobMarket:     ", address(d.market));
        console2.log("JobRouter:     ", address(d.router));
        console2.log("JobHook:       ", address(d.hook));
    }
}
