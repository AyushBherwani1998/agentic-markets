// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {FullMath} from "v4-core/libraries/FullMath.sol";
import {Hooks} from "v4-core/libraries/Hooks.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {PoolModifyLiquidityTest} from "v4-core/test/PoolModifyLiquidityTest.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";

import {AgentTokens} from "../../src/AgentTokens.sol";
import {DemoVault} from "../../src/DemoVault.sol";
import {JobHook} from "../../src/JobHook.sol";
import {JobHookRecords} from "../../src/JobHookRecords.sol";
import {CompoundUSDCVault, IComet} from "../../src/CompoundUSDCVault.sol";
import {JobMandates} from "../../src/JobMandates.sol";
import {JobMarket} from "../../src/JobMarket.sol";
import {JobMarketEnforcer, Execution} from "../../src/JobMarketEnforcer.sol";
import {JobSwapAdapter} from "../../src/JobSwapAdapter.sol";
import {SellerVerifier} from "../../src/SellerVerifier.sol";
import {Caveat, Delegation, IDelegationManager} from "../../src/interfaces/IDelegationManager.sol";
import {IAgentTokens, IJobMarket} from "../../src/interfaces/IJobMarket.sol";
import {IJobMandates} from "../../src/interfaces/IJobMandates.sol";
import {IERC4626} from "@openzeppelin/contracts/interfaces/IERC4626.sol";
import {IIdentityRegistry} from "../../src/interfaces/IERC8004.sol";
import {
    Grant,
    IPermissionedRegistry,
    IPermissionedResolver,
    IRegistry,
    IUserRegistry,
    IVerifiableFactory,
    RegistryRolesLib,
    ResolverRolesLib
} from "../../src/interfaces/ens/IENSv2.sol";
import {AgentRegistrationLib} from "../../src/libraries/AgentRegistrationLib.sol";
import {EnsNameLib} from "../../src/libraries/EnsNameLib.sol";
import {EnsSepolia} from "../../script/base/EnsSepolia.sol";
import {JobHookEnsSetup} from "../../script/base/JobHookEnsSetup.sol";
import {JobHookSepolia} from "../../script/base/JobHookSepolia.sol";

interface IIdentityRegister {
    function register(string calldata agentURI) external returns (uint256 agentId);
}

interface IWETH {
    function deposit() external payable;
}

/// @notice The whole v2 job on a Sepolia fork, against the real deployed infrastructure: Uniswap
///         v4 PoolManager, MetaMask DelegationManager and its caveat enforcers (ERC20BalanceChange,
///         Timestamp, LimitedCalls, Redeemer), a MetaMask Hybrid smart account as the buyer,
///         ENSv2 names, resolvers and registries, ERC-8004 identity, and Circle USDC / WETH. Only
///         our contracts are new. Nothing is broadcast.
///
///   SEPOLIA_RPC_URL=... forge test --match-path test/fork/JobFlowFork.t.sol -vv
///
/// Skipped without SEPOLIA_RPC_URL (or a Sepolia --fork-url).
contract JobFlowForkTest is Test, JobHookEnsSetup {
    IPoolManager constant POOL_MANAGER = IPoolManager(JobHookSepolia.POOL_MANAGER);
    IDelegationManager constant DM = IDelegationManager(JobHookSepolia.DELEGATION_MANAGER);
    IERC20 constant USDC = IERC20(JobHookSepolia.USDC);
    IERC20 constant WETH = IERC20(JobHookSepolia.WETH);
    bytes32 constant BATCH = bytes32(uint256(1) << 248);

    uint128 constant AMOUNT_IN = 100e6; // 100 USDC
    uint128 constant MIN_OUT = 0.03e18; // venue pool seeded at 3,000 USDC/ETH, so ~0.0332 WETH
    uint128 constant FEE = 0.5e6; // 0.50 USDC per job
    uint128 constant MIN_STAKE = 10_000_000e18;

    EnsConfig internal cfg;
    string internal label;
    uint256 internal agentId;
    IPermissionedResolver internal mainResolver;
    IUserRegistry internal executorRegistry;
    uint256 internal executorTokenId;

    address internal owner = makeAddr("jobhook-owner");
    address internal seller = makeAddr("jobhook-fork-seller");
    address internal executor = makeAddr("jobhook-fork-executor");
    address internal buyerSigner;
    uint256 internal buyerSignerKey;
    address internal buyer; // Hybrid smart account

    JobHookRecords internal records;
    SellerVerifier internal verifier;
    JobMarket internal market;
    AgentTokens internal agentTokens;
    JobHook internal hook;
    JobMarketEnforcer internal enforcer;
    JobMandates internal mandates;
    DemoVault internal vaultB;
    JobSwapAdapter internal adapter;
    DemoVault internal vault;
    IERC20 internal agentToken;
    PoolKey internal venue; // an ordinary hookless USDC/WETH pool
    uint256 internal salt;

    function setUp() public {
        if (block.chainid != EnsSepolia.CHAIN_ID) {
            string memory rpc = vm.envOr("SEPOLIA_RPC_URL", string(""));
            if (bytes(rpc).length == 0) {
                vm.skip(true);
                return;
            }
            vm.createSelectFork(rpc);
        }
        _deployJobHook();
        _onboardSeller();
        _createBuyerAndExecutor();
        _createVenue();
    }

    // ---------------------------------------------------------------------------------------
    // Tests
    // ---------------------------------------------------------------------------------------

    function test_fork_fullJob() public {
        (bytes32 orderId, bytes memory ctx) = _order(_caveats(AMOUNT_IN, MIN_OUT));
        uint256 buyerUsdc = USDC.balanceOf(buyer);
        _redeem(ctx, _swapCalls(AMOUNT_IN));

        JobMarket.Order memory o = market.getOrder(orderId);
        console2.log("buyer received WETH (wei):", o.amountOut);
        assertEq(uint8(o.status), uint8(IJobMarket.OrderStatus.Filled));
        assertEq(USDC.balanceOf(buyer), buyerUsdc - AMOUNT_IN, "buyer paid the amount");
        assertEq(WETH.balanceOf(buyer), o.amountOut, "output delivered to the buyer");
        assertGe(o.amountOut, MIN_OUT, "outcome respected");

        vm.warp(o.challengeEnds);
        uint256 sellerTokens = agentToken.balanceOf(seller);
        uint256 supply = agentToken.totalSupply();
        market.settle(orderId);
        (uint128 revenueUsdc,, uint128 burned, uint64 revenueSwaps,) = hook.stats(agentId);
        assertEq(revenueUsdc, FEE, "fee bought the agent token");
        assertEq(revenueSwaps, 1);
        assertEq(supply - agentToken.totalSupply(), burned, "part of it burned");
        assertGt(agentToken.balanceOf(seller), sellerTokens, "the rest paid to the seller");

        string memory name = string.concat(label, ".eth");
        assertEq(verifier.readText(address(mainResolver), name, "jobhook.fills"), "1");
        assertEq(verifier.readText(address(mainResolver), name, "jobhook.score"), "100");
    }

    function test_fork_vaultJob() public {
        Caveat[] memory c = _caveats(AMOUNT_IN, 0);
        (bytes32 orderId, bytes memory ctx) =
            _order(c, IJobMarket.Outcome.VaultValue, AMOUNT_IN - 1);
        Execution[] memory calls = new Execution[](2);
        calls[0] = Execution(
            address(USDC), 0, abi.encodeCall(IERC20.approve, (address(vault), AMOUNT_IN))
        );
        calls[1] = Execution(address(vault), 0, abi.encodeCall(vault.deposit, (AMOUNT_IN, buyer)));
        _redeem(ctx, abi.encode(calls));
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Filled));
        assertGe(vault.convertToAssets(vault.balanceOf(buyer)), AMOUNT_IN - 1);
    }

    /// @dev A yield job into Compound III through CompoundUSDCVault: the real DelegationManager and
    ///      caveats, the enforcer valuing the vault it was called on, real Compound underneath.
    function test_fork_vaultJobIntoCompound() public {
        CompoundUSDCVault cv = new CompoundUSDCVault(
            IComet(JobHookSepolia.COMPOUND_USDC_COMET), "JobHook Compound USDC (testnet)", "jhcUSDC"
        );
        Caveat[] memory c = _caveats(AMOUNT_IN, 0);
        (bytes32 orderId, bytes memory ctx) =
            _order(c, IJobMarket.Outcome.VaultValue, AMOUNT_IN - 3);
        Execution[] memory calls = new Execution[](2);
        calls[0] =
            Execution(address(USDC), 0, abi.encodeCall(IERC20.approve, (address(cv), AMOUNT_IN)));
        calls[1] = Execution(address(cv), 0, abi.encodeCall(cv.deposit, (AMOUNT_IN, buyer)));
        _redeem(ctx, abi.encode(calls));
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Filled));
        assertApproxEqAbs(cv.convertToAssets(cv.balanceOf(buyer)), AMOUNT_IN, 3);
        vm.warp(block.timestamp + 30 days);
        assertGt(cv.convertToAssets(cv.balanceOf(buyer)), AMOUNT_IN, "earning Compound's rate");
    }

    function test_fork_realBalanceCaveatRejectsOverspend() public {
        // The order allows 100 USDC, but the buyer's own ERC20BalanceChange caveat caps the USDC
        // leaving their account at 50: the framework's enforcer stops the execution.
        (bytes32 orderId, bytes memory ctx) = _order(_caveats(50e6, MIN_OUT));
        vm.expectRevert();
        _redeem(ctx, _swapCalls(AMOUNT_IN));
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Open));
    }

    function test_fork_delegationIsSingleUse() public {
        (, bytes memory ctx) = _order(_caveats(AMOUNT_IN, MIN_OUT));
        _redeem(ctx, _swapCalls(AMOUNT_IN));
        vm.expectRevert();
        _redeem(ctx, _swapCalls(AMOUNT_IN));
    }

    function test_fork_killSwitchUnregisterStopsTheExecution() public {
        (, bytes memory ctx) = _order(_caveats(AMOUNT_IN, MIN_OUT));
        // The buyer revokes the executor's ENS subname with the role the seller granted.
        vm.prank(buyer);
        executorRegistry.unregister(executorTokenId);
        vm.expectRevert();
        _redeem(ctx, _swapCalls(AMOUNT_IN));
    }

    /// @dev One delegation, redeemed three times through the real DelegationManager (no
    ///      LimitedCalls caveat): deposit, rebalance to a better vault, partial withdraw. The
    ///      real ERC20BalanceChange caveat caps each run's USDC outflow; the streamed fee then
    ///      buys the agent token.
    function test_fork_mandateManagesThePositionOverTime() public {
        vm.prank(seller);
        mandates.listMandates(2.4e6); // 2.40 USDC a day
        Caveat[] memory c = new Caveat[](4);
        c[0] = Caveat(address(enforcer), hex"01", "");
        c[1] = Caveat(
            JobHookSepolia.ERC20_BALANCE_CHANGE_ENFORCER,
            abi.encodePacked(true, address(USDC), buyer, uint256(AMOUNT_IN)),
            ""
        );
        c[2] = Caveat(
            JobHookSepolia.TIMESTAMP_ENFORCER,
            abi.encodePacked(uint128(0), uint128(block.timestamp + 1 days)),
            ""
        );
        c[3] = Caveat(JobHookSepolia.REDEEMER_ENFORCER, abi.encodePacked(executor), "");
        (bytes memory ctx, bytes32 h) = _sign(c);
        vm.startPrank(buyer);
        USDC.approve(address(mandates), 2.4e6);
        bytes32 id = mandates.createMandate(
            JobMandates.CreateMandateParams({
                agentId: agentId,
                executor: executor,
                executorTokenId: executorTokenId,
                asset: address(USDC),
                cap: AMOUNT_IN,
                maxLoss: 0.01e6,
                ends: uint64(block.timestamp + 1 days),
                minInterval: 60,
                delegationHash: h,
                maxFee: 2.4e6
            })
        );
        vm.stopPrank();

        _redeem(ctx, _depositCalls(vault, AMOUNT_IN));
        vm.warp(block.timestamp + 60);
        uint256 shares = vault.balanceOf(buyer);
        uint256 assets = vault.previewRedeem(shares);
        Execution[] memory r = new Execution[](3);
        r[0] = Execution(address(vault), 0, abi.encodeCall(IERC4626.redeem, (shares, buyer, buyer)));
        r[1] =
            Execution(address(USDC), 0, abi.encodeCall(IERC20.approve, (address(vaultB), assets)));
        r[2] = Execution(address(vaultB), 0, abi.encodeCall(IERC4626.deposit, (assets, buyer)));
        _redeem(ctx, abi.encode(r));
        vm.warp(block.timestamp + 60);
        Execution[] memory w = new Execution[](1);
        w[0] =
            Execution(address(vaultB), 0, abi.encodeCall(IERC4626.withdraw, (10e6, buyer, buyer)));
        _redeem(ctx, abi.encode(w));

        JobMandates.Mandate memory m = mandates.getMandate(id);
        assertEq(m.runs, 3);
        assertEq(vault.balanceOf(buyer), 0);
        assertApproxEqAbs(vaultB.convertToAssets(vaultB.balanceOf(buyer)), AMOUNT_IN - 10e6, 2);

        // A run over the per-run cap is stopped by the framework's own balance caveat.
        vm.warp(block.timestamp + 60);
        vm.expectRevert();
        _redeem(ctx, _depositCalls(vault, AMOUNT_IN + 1));

        vm.warp(block.timestamp + 6 hours);
        mandates.collect(id);
        (uint128 revenueUsdc,,, uint64 revenueSwaps,) = hook.stats(agentId);
        assertGt(revenueUsdc, 0);
        assertEq(revenueSwaps, 1);
    }

    // ---------------------------------------------------------------------------------------
    // Setup
    // ---------------------------------------------------------------------------------------

    function _deployJobHook() internal {
        records = new JobHookRecords(owner);
        verifier = new SellerVerifier(
            IIdentityRegistry(JobHookSepolia.IDENTITY_REGISTRY),
            IPermissionedRegistry(EnsSepolia.ETH_REGISTRY),
            IVerifiableFactory(EnsSepolia.VERIFIABLE_FACTORY),
            EnsSepolia.PERMISSIONED_RESOLVER_IMPL,
            EnsSepolia.USER_REGISTRY_IMPL,
            address(records)
        );
        market = new JobMarket(
            owner,
            JobMarket.Deps({bondToken: USDC, verifier: verifier, records: records}),
            JobMarket.Config({
                minBond: 10e6,
                disputeBond: 5e6,
                maxFee: 100e6,
                minStake: MIN_STAKE,
                slashStakeBps: 5_000,
                settleGrace: 1 hours,
                windowNew: 1 minutes,
                windowTrusted: 1 minutes,
                trustedAfter: 10,
                disputeTimeout: 1 days,
                exitDelay: 1 days
            })
        );
        agentTokens = new AgentTokens(POOL_MANAGER, USDC, address(market), -391_400);
        address hookAddress = address(
            uint160(
                Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
                    | Hooks.AFTER_SWAP_RETURNS_DELTA_FLAG
            ) | (uint160(0x4a0b) << 144)
        );
        deployCodeTo(
            "JobHook.sol:JobHook",
            abi.encode(
                POOL_MANAGER,
                address(agentTokens),
                owner,
                JobHook.Params({
                    baseFee: 10_000,
                    revenueFee: 3_000,
                    surgeFee: 100_000,
                    maxDeviationBps: 300,
                    burnBps: 3_000,
                    protocolBps: 500,
                    treasury: owner
                })
            ),
            hookAddress
        );
        hook = JobHook(hookAddress);
        agentTokens.setHook(IHooks(hookAddress));
        enforcer = new JobMarketEnforcer(
            owner,
            IJobMarket(address(market)),
            address(DM),
            IPermissionedRegistry(EnsSepolia.ETH_REGISTRY)
        );
        adapter = new JobSwapAdapter(POOL_MANAGER);
        vault = new DemoVault(USDC, "Demo Vault", "dv", 500, owner);
        vaultB = new DemoVault(USDC, "Demo Vault B", "dvB", 900, owner);
        mandates = new JobMandates(market, IAgentTokens(address(agentTokens)), address(enforcer));
        agentTokens.setMandates(address(mandates));

        vm.startPrank(owner);
        market.setEnforcer(address(enforcer));
        market.setAgentTokens(address(agentTokens));
        records.setMarket(address(market));
        enforcer.setMandates(IJobMandates(address(mandates)));
        vm.stopPrank();
    }

    /// @dev What `pnpm seller:onboard` does, with JobHookRecords holding the text role.
    function _onboardSeller() internal {
        cfg = _loadConfig();
        label = string.concat("jh-fork-seller-", vm.toString(block.number));
        cfg.parentLabel = label;
        cfg.parentName = string.concat(label, ".eth");
        vm.deal(seller, 1 ether);

        vm.startPrank(seller);
        agentId = IIdentityRegister(JobHookSepolia.IDENTITY_REGISTRY)
            .register("data:,jobhook-fork-seller");

        bytes32 secret = keccak256("jobhook fork seller");
        cfg.ethRegistrar.commit(_commitment(cfg, seller, secret));
        vm.warp(block.timestamp + cfg.ethRegistrar.MIN_COMMITMENT_AGE() + 1);
        _registerParent(cfg, seller, secret);

        executorRegistry = _deployUserRegistry(
            cfg,
            seller,
            RegistryRolesLib.ROLE_REGISTRAR | RegistryRolesLib.ROLE_UNREGISTER
                | RegistryRolesLib.ROLE_UNREGISTER_ADMIN | RegistryRolesLib.ROLE_SET_PARENT
                | RegistryRolesLib.ROLE_RENEW
        );
        _wireUserRegistry(cfg, executorRegistry);

        mainResolver = _deployMainResolver();
        cfg.ethRegistry.setResolver(uint256(EnsNameLib.labelhash(label)), address(mainResolver));

        deal(address(USDC), seller, 100e6);
        USDC.approve(address(market), 10e6);
        market.registerSeller(agentId, label, address(mainResolver), address(executorRegistry));
        agentToken = IERC20(agentTokens.launch(agentId, "Fork Agent", "FORK"));
        agentToken.approve(address(market), MIN_STAKE);
        market.addStake(MIN_STAKE);
        market.listService(FEE);
        vm.stopPrank();
        console2.log("seller:", cfg.parentName, "agentId:", agentId);
    }

    /// @dev Main resolver with the role split from docs/design.md 5.1: the seller gets address
    ///      setters only, JobHookRecords gets the text role and its admin, and the ENSIP-25 record
    ///      is written during initialize.
    function _deployMainResolver() internal returns (IPermissionedResolver) {
        Grant[] memory grants = new Grant[](2);
        grants[0] = Grant({
            account: seller,
            roleBitmap: ResolverRolesLib.ROLE_SET_ADDRESS
                | (ResolverRolesLib.ROLE_SET_ADDRESS << 128)
        });
        grants[1] = Grant({
            account: address(records),
            roleBitmap: ResolverRolesLib.ROLE_SET_TEXT | ResolverRolesLib.ROLE_SET_TEXT_ADMIN
        });
        bytes[] memory calls = new bytes[](1);
        calls[0] = abi.encodeCall(
            IPermissionedResolver.setText,
            (
                EnsNameLib.dnsEncode(cfg.parentName),
                AgentRegistrationLib.key(block.chainid, JobHookSepolia.IDENTITY_REGISTRY, agentId),
                "1"
            )
        );
        return IPermissionedResolver(
            cfg.verifiableFactory
                .deployProxy(
                    EnsSepolia.PERMISSIONED_RESOLVER_IMPL,
                    uint256(keccak256(abi.encode("JobHook main resolver", label))),
                    abi.encodeCall(IPermissionedResolver.initialize, (grants, calls))
                )
        );
    }

    /// @dev Buyer: a real MetaMask Hybrid smart account (ERC1967 proxy to the deployed
    ///      HybridDeleGator). Executor: the address the seller registers `buyer1.<seller>.eth` to,
    ///      with the buyer's revoke right granted.
    function _createBuyerAndExecutor() internal {
        (buyerSigner, buyerSignerKey) = makeAddrAndKey("jobhook-fork-buyer-signer");
        buyer = address(
            new ERC1967Proxy(
                EnsSepolia.HYBRID_DELEGATOR_IMPL,
                abi.encodeWithSignature(
                    "initialize(address,string[],uint256[],uint256[])",
                    buyerSigner,
                    new string[](0),
                    new uint256[](0),
                    new uint256[](0)
                )
            )
        );
        deal(address(USDC), buyer, 1_000e6);

        vm.startPrank(seller);
        uint256 tokenId = executorRegistry.register(
            "buyer1",
            executor,
            IRegistry(address(0)),
            address(0),
            0,
            uint64(block.timestamp + 365 days)
        );
        executorRegistry.grantRoles(tokenId, RegistryRolesLib.ROLE_UNREGISTER, buyer);
        vm.stopPrank();
        // Granting regenerates the token id: pin the current one.
        executorTokenId = executorRegistry.getTokenId(uint256(EnsNameLib.labelhash("buyer1")));
        assertEq(executorRegistry.ownerOf(executorTokenId), executor);
    }

    /// @dev An ordinary hookless USDC/WETH pool at 3,000 USDC per ETH (an unused fee tier, so it
    ///      is fresh on the fork), seeded with liquidity: one venue among many.
    function _createVenue() internal {
        venue = PoolKey({
            currency0: Currency.wrap(address(USDC)), // 0x1c7D… < 0xfFf9…
            currency1: Currency.wrap(address(WETH)),
            fee: 3001,
            tickSpacing: 60,
            hooks: IHooks(address(0))
        });
        // price = WETH wei per USDC unit = 1e18 / (3000 * 1e6)
        uint160 sqrtPrice = uint160(Math.sqrt(FullMath.mulDiv(1e12, 1 << 192, 3000)));
        POOL_MANAGER.initialize(venue, sqrtPrice);
        int24 tick = TickMath.getTickAtSqrtPrice(sqrtPrice);
        int24 lower = ((tick - 6000) / 60) * 60;
        int24 upper = ((tick + 6000) / 60) * 60;

        PoolModifyLiquidityTest lp = new PoolModifyLiquidityTest(POOL_MANAGER);
        deal(address(USDC), address(this), 1_000_000e6);
        vm.deal(address(this), 1_000 ether);
        IWETH(address(WETH)).deposit{value: 1_000 ether}();
        USDC.approve(address(lp), type(uint256).max);
        WETH.approve(address(lp), type(uint256).max);
        lp.modifyLiquidity(
            venue,
            IPoolManager.ModifyLiquidityParams({
                tickLower: lower, tickUpper: upper, liquidityDelta: 1e15, salt: 0
            }),
            ""
        );
    }

    // ---------------------------------------------------------------------------------------
    // Orders and delegations
    // ---------------------------------------------------------------------------------------

    /// @dev The hire delegation's caveats (docs/design-v2.md), enforced by the real framework
    ///      enforcers plus JobMarketEnforcer: USDC out of the buyer's account at most `maxSpend`,
    ///      WETH in at least `minGain` (skipped when 0), before the deadline, once, by the executor.
    function _caveats(uint256 maxSpend, uint256 minGain) internal view returns (Caveat[] memory c) {
        c = new Caveat[](minGain == 0 ? 5 : 6);
        c[0] = Caveat(address(enforcer), "", "");
        c[1] = Caveat(
            JobHookSepolia.ERC20_BALANCE_CHANGE_ENFORCER,
            abi.encodePacked(true, address(USDC), buyer, maxSpend),
            ""
        );
        c[2] = Caveat(
            JobHookSepolia.TIMESTAMP_ENFORCER,
            abi.encodePacked(uint128(0), uint128(block.timestamp + 1 days)),
            ""
        );
        c[3] = Caveat(JobHookSepolia.LIMITED_CALLS_ENFORCER, abi.encodePacked(uint256(1)), "");
        c[4] = Caveat(JobHookSepolia.REDEEMER_ENFORCER, abi.encodePacked(executor), "");
        if (minGain != 0) {
            c[5] = Caveat(
                JobHookSepolia.ERC20_BALANCE_CHANGE_ENFORCER,
                abi.encodePacked(false, address(WETH), buyer, minGain),
                ""
            );
        }
    }

    function _order(Caveat[] memory caveats) internal returns (bytes32, bytes memory) {
        return _order(caveats, IJobMarket.Outcome.Balance, MIN_OUT);
    }

    /// @dev Signs a root delegation buyer → executor and creates the order recording it (the
    ///      buyer's account escrows the fee).
    function _order(Caveat[] memory caveats, IJobMarket.Outcome outcome, uint128 minOut)
        internal
        returns (bytes32 orderId, bytes memory ctx)
    {
        bytes32 h;
        (ctx, h) = _sign(caveats);

        JobMarket.CreateOrderParams memory p = JobMarket.CreateOrderParams({
            agentId: agentId,
            executor: executor,
            executorTokenId: executorTokenId,
            outcome: outcome,
            tokenIn: address(USDC),
            tokenOut: outcome == IJobMarket.Outcome.Balance ? address(WETH) : address(USDC),
            amountIn: AMOUNT_IN,
            minAmountOut: minOut,
            deadline: uint64(block.timestamp + 1 days),
            delegationHash: h,
            maxFee: FEE
        });
        vm.startPrank(buyer);
        USDC.approve(address(market), FEE);
        orderId = market.createOrder(p);
        vm.stopPrank();
    }

    /// @dev Signs a root delegation buyer → executor with `caveats`.
    function _sign(Caveat[] memory caveats) internal returns (bytes memory ctx, bytes32 h) {
        Delegation memory d = Delegation({
            delegate: executor,
            delegator: buyer,
            authority: DM.ROOT_AUTHORITY(),
            caveats: caveats,
            salt: ++salt,
            signature: ""
        });
        h = DM.getDelegationHash(d);
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DM.getDomainHash(), h));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(buyerSignerKey, digest);
        d.signature = abi.encodePacked(r, s, v);
        Delegation[] memory chain = new Delegation[](1);
        chain[0] = d;
        ctx = abi.encode(chain);
    }

    function _depositCalls(IERC4626 v, uint256 amount) internal view returns (bytes memory) {
        Execution[] memory calls = new Execution[](2);
        calls[0] = Execution(address(USDC), 0, abi.encodeCall(IERC20.approve, (address(v), amount)));
        calls[1] = Execution(address(v), 0, abi.encodeCall(IERC4626.deposit, (amount, buyer)));
        return abi.encode(calls);
    }

    function _swapCalls(uint128 amountIn) internal view returns (bytes memory) {
        Execution[] memory calls = new Execution[](2);
        calls[0] = Execution(
            address(USDC), 0, abi.encodeCall(IERC20.approve, (address(adapter), amountIn))
        );
        calls[1] = Execution(
            address(adapter),
            0,
            abi.encodeCall(JobSwapAdapter.swapExactIn, (venue, true, amountIn, 0, ""))
        );
        return abi.encode(calls);
    }

    function _redeem(bytes memory ctx, bytes memory executionData) internal {
        bytes[] memory contexts = new bytes[](1);
        contexts[0] = ctx;
        bytes32[] memory modes = new bytes32[](1);
        modes[0] = BATCH;
        bytes[] memory executions = new bytes[](1);
        executions[0] = executionData;
        vm.prank(executor);
        DM.redeemDelegations(contexts, modes, executions);
    }
}
