// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/libraries/Hooks.sol";

import {AgentTokens} from "../src/AgentTokens.sol";
import {DemoVault} from "../src/DemoVault.sol";
import {JobHook} from "../src/JobHook.sol";
import {JobHookRecords} from "../src/JobHookRecords.sol";
import {JobMarket} from "../src/JobMarket.sol";
import {JobMarketEnforcer} from "../src/JobMarketEnforcer.sol";
import {JobSwapAdapter} from "../src/JobSwapAdapter.sol";
import {SellerVerifier} from "../src/SellerVerifier.sol";
import {IJobMarket} from "../src/interfaces/IJobMarket.sol";
import {IIdentityRegistry} from "../src/interfaces/IERC8004.sol";
import {IPermissionedRegistry, IVerifiableFactory} from "../src/interfaces/ens/IENSv2.sol";
import {EnsSepolia} from "./base/EnsSepolia.sol";
import {JobHookSepolia} from "./base/JobHookSepolia.sol";

/// @notice Deploys JobHook v2 and writes every address to
///         deployments/sepolia/jobhook-contracts.json:
///
/// - JobMarket (orders, fee escrow, bonds and stakes, disputes);
/// - AgentTokens (agent token launches, revenue and penalty swaps);
/// - JobHook, at a mined CREATE2 address carrying exactly its permission bits
///   (beforeInitialize | beforeSwap | afterSwap | afterSwapReturnDelta);
/// - JobMarketEnforcer (the hire delegation's caveat), with its venue registry filled in:
///   JobSwapAdapter swaps and the DemoVault deposits;
/// - JobSwapAdapter and two DemoVaults (testnet yield venues, clearly named as demos).
///
/// JobHookRecords and SellerVerifier are reused from the v1 deployment (sellers' resolvers fix the
/// records writer's address) unless JOBHOOK_RECORDS / SELLER_VERIFIER are set to 0x0, in which
/// case fresh ones are deployed. The deployer must own JobHookRecords to point it at the new
/// market.
///
///   forge script script/DeployJobHook.s.sol --rpc-url $SEPOLIA_RPC_URL                 # dry run
///   forge script script/DeployJobHook.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
///
/// Env: DEPLOYER_PRIVATE_KEY; optional JOBHOOK_OWNER (two-step handover for JobMarket,
/// JobHookRecords and JobMarketEnforcer; JobHook takes it directly), DISPUTE_RESOLVER, market
/// config (MIN_BOND, DISPUTE_BOND, MAX_FEE, MIN_STAKE, SLASH_STAKE_BPS, SETTLE_GRACE, WINDOW_NEW,
/// WINDOW_TRUSTED, TRUSTED_AFTER, DISPUTE_TIMEOUT, EXIT_DELAY), LAUNCH_TICK, and hook params
/// (BASE_FEE, REVENUE_FEE, SURGE_FEE, MAX_DEVIATION_BPS, BURN_BPS, PROTOCOL_BPS, TREASURY).
contract DeployJobHook is Script {
    // CREATE2_FACTORY (forge-std Base): forge routes `new X{salt: s}` through it when broadcasting.
    uint160 internal constant HOOK_FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
            | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG
    );
    uint256 internal constant MAX_MINING_ITERATIONS = 2_000_000;
    /// 1e-5 USDC (6 decimals) per agent token (18 decimals): raw price 1e-17, tick -391,459,
    /// rounded to the 200 tick spacing. A 1e9 supply launches at about $10k.
    int24 internal constant DEFAULT_LAUNCH_TICK = -391_400;

    struct Deployed {
        JobHookRecords records;
        SellerVerifier verifier;
        JobMarket market;
        AgentTokens agentTokens;
        JobHook hook;
        bytes32 hookSalt;
        JobMarketEnforcer enforcer;
        JobSwapAdapter adapter;
        DemoVault vaultA;
        DemoVault vaultB;
    }

    function run() external returns (Deployed memory d) {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);
        address owner = vm.envOr("JOBHOOK_OWNER", deployer);
        address poolManager = vm.envOr("POOL_MANAGER", JobHookSepolia.POOL_MANAGER);
        address ethRegistry = vm.envOr("ENS_ETH_REGISTRY", EnsSepolia.ETH_REGISTRY);
        IERC20 usdc = IERC20(vm.envOr("BOND_TOKEN", JobHookSepolia.USDC));
        console2.log("deployer:", deployer);
        console2.log("owner:   ", owner);

        vm.startBroadcast(pk);
        d.records = JobHookRecords(vm.envOr("JOBHOOK_RECORDS", JobHookSepolia.JOBHOOK_RECORDS));
        if (address(d.records) == address(0)) d.records = new JobHookRecords(deployer);
        d.verifier = SellerVerifier(vm.envOr("SELLER_VERIFIER", JobHookSepolia.SELLER_VERIFIER));
        if (address(d.verifier) == address(0)) d.verifier = _verifier(ethRegistry, d.records);

        d.market = new JobMarket(
            deployer,
            JobMarket.Deps({bondToken: usdc, verifier: d.verifier, records: d.records}),
            _config()
        );
        d.agentTokens = new AgentTokens(
            IPoolManager(poolManager),
            usdc,
            address(d.market),
            int24(vm.envOr("LAUNCH_TICK", int256(DEFAULT_LAUNCH_TICK)))
        );

        JobHook.Params memory params = _hookParams(owner);
        bytes memory hookArgs = abi.encode(poolManager, address(d.agentTokens), owner, params);
        address predicted;
        (d.hookSalt, predicted) = mineHookSalt(hookArgs);
        d.hook = new JobHook{salt: d.hookSalt}(
            IPoolManager(poolManager), address(d.agentTokens), owner, params
        );
        require(address(d.hook) == predicted, "hook address mismatch");
        d.agentTokens.setHook(IHooks(address(d.hook)));

        d.enforcer = new JobMarketEnforcer(
            deployer,
            IJobMarket(address(d.market)),
            vm.envOr("DELEGATION_MANAGER", JobHookSepolia.DELEGATION_MANAGER),
            IPermissionedRegistry(ethRegistry)
        );
        d.adapter = new JobSwapAdapter(IPoolManager(poolManager));
        d.vaultA = new DemoVault(usdc, "JobHook Demo Vault A (testnet)", "jhdvA", 450, owner);
        d.vaultB = new DemoVault(usdc, "JobHook Demo Vault B (testnet)", "jhdvB", 610, owner);
        _registerVenues(d);

        d.market.setEnforcer(address(d.enforcer));
        d.market.setAgentTokens(address(d.agentTokens));
        if (d.records.owner() == deployer) d.records.setMarket(address(d.market));
        else console2.log("JobHookRecords isn't the deployer's: its owner must call setMarket");
        address resolver = vm.envOr("DISPUTE_RESOLVER", owner);
        if (resolver != deployer) d.market.setDisputeResolver(resolver);
        if (owner != deployer) {
            d.market.transferOwnership(owner);
            d.enforcer.transferOwnership(owner);
            if (d.records.owner() == deployer) d.records.transferOwnership(owner);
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

    function _verifier(address ethRegistry, JobHookRecords records)
        internal
        returns (SellerVerifier)
    {
        return new SellerVerifier(
            IIdentityRegistry(vm.envOr("IDENTITY_REGISTRY", JobHookSepolia.IDENTITY_REGISTRY)),
            IPermissionedRegistry(ethRegistry),
            IVerifiableFactory(vm.envOr("ENS_VERIFIABLE_FACTORY", EnsSepolia.VERIFIABLE_FACTORY)),
            vm.envOr("ENS_PERMISSIONED_RESOLVER_IMPL", EnsSepolia.PERMISSIONED_RESOLVER_IMPL),
            vm.envOr("ENS_USER_REGISTRY_IMPL", EnsSepolia.USER_REGISTRY_IMPL),
            address(records)
        );
    }

    /// @dev What a seller may do from a buyer's account: swap through the adapter (any v4
    ///      pool) and deposit into the demo vaults, after approving either.
    function _registerVenues(Deployed memory d) internal {
        d.enforcer.setAllowedCall(address(d.adapter), JobSwapAdapter.swapExactIn.selector, true);
        d.enforcer.setApprovedSpender(address(d.adapter), true);
        DemoVault[2] memory vaults = [d.vaultA, d.vaultB];
        for (uint256 i; i < vaults.length; ++i) {
            d.enforcer.setAllowedCall(address(vaults[i]), vaults[i].deposit.selector, true);
            d.enforcer.setApprovedSpender(address(vaults[i]), true);
            d.enforcer.addVault(address(vaults[i]));
        }
    }

    function _config() internal view returns (JobMarket.Config memory) {
        return JobMarket.Config({
            minBond: uint128(vm.envOr("MIN_BOND", uint256(10e6))), // 10 USDC
            disputeBond: uint128(vm.envOr("DISPUTE_BOND", uint256(5e6))), // 5 USDC
            maxFee: uint128(vm.envOr("MAX_FEE", uint256(100e6))), // 100 USDC per job
            minStake: uint128(vm.envOr("MIN_STAKE", uint256(10_000_000e18))), // 1% of supply
            slashStakeBps: uint16(vm.envOr("SLASH_STAKE_BPS", uint256(5_000))),
            settleGrace: uint32(vm.envOr("SETTLE_GRACE", uint256(1 hours))),
            // Short windows: caveats already enforce the outcome at execution; the window only
            // covers off-chain quality (see docs/design-v2.md).
            windowNew: uint32(vm.envOr("WINDOW_NEW", uint256(10 minutes))),
            windowTrusted: uint32(vm.envOr("WINDOW_TRUSTED", uint256(10 minutes))),
            trustedAfter: uint32(vm.envOr("TRUSTED_AFTER", uint256(10))),
            disputeTimeout: uint32(vm.envOr("DISPUTE_TIMEOUT", uint256(1 days))),
            exitDelay: uint32(vm.envOr("EXIT_DELAY", uint256(1 days)))
        });
    }

    function _hookParams(address owner) internal view returns (JobHook.Params memory) {
        return JobHook.Params({
            baseFee: uint24(vm.envOr("BASE_FEE", uint256(10_000))), // 1%
            revenueFee: uint24(vm.envOr("REVENUE_FEE", uint256(3_000))), // 0.3%
            surgeFee: uint24(vm.envOr("SURGE_FEE", uint256(100_000))), // 10%
            maxDeviationBps: uint16(vm.envOr("MAX_DEVIATION_BPS", uint256(300))), // 3%
            burnBps: uint16(vm.envOr("BURN_BPS", uint256(3_000))),
            protocolBps: uint16(vm.envOr("PROTOCOL_BPS", uint256(500))),
            treasury: vm.envOr("TREASURY", owner)
        });
    }

    function _write(Deployed memory d, address owner) internal {
        string memory k = "jobhook";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeString(k, "version", "2");
        vm.serializeAddress(k, "owner", owner);
        vm.serializeAddress(k, "JobHookRecords", address(d.records));
        vm.serializeAddress(k, "SellerVerifier", address(d.verifier));
        vm.serializeAddress(k, "JobMarket", address(d.market));
        vm.serializeAddress(k, "AgentTokens", address(d.agentTokens));
        vm.serializeAddress(k, "JobMarketEnforcer", address(d.enforcer));
        vm.serializeAddress(k, "JobSwapAdapter", address(d.adapter));
        vm.serializeAddress(k, "DemoVaultA", address(d.vaultA));
        vm.serializeAddress(k, "DemoVaultB", address(d.vaultB));
        vm.serializeBytes32(k, "JobHookSalt", d.hookSalt);
        string memory json = vm.serializeAddress(k, "JobHook", address(d.hook));
        // Only a real broadcast records addresses; a dry run writes beside it.
        bool live = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast)
            || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        string memory file = live ? "jobhook-contracts.json" : "jobhook-contracts.dry-run.json";
        if (block.chainid == EnsSepolia.CHAIN_ID) {
            vm.writeJson(json, string.concat(vm.projectRoot(), "/deployments/sepolia/", file));
        }
        console2.log("JobMarket:        ", address(d.market));
        console2.log("AgentTokens:      ", address(d.agentTokens));
        console2.log("JobHook:          ", address(d.hook));
        console2.log("JobMarketEnforcer:", address(d.enforcer));
        console2.log("JobSwapAdapter:   ", address(d.adapter));
        console2.log("DemoVaultA:       ", address(d.vaultA));
        console2.log("DemoVaultB:       ", address(d.vaultB));
    }
}
