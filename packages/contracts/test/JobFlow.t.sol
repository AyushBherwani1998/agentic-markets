// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {LPFeeLibrary} from "v4-core/libraries/LPFeeLibrary.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {AgentTokens} from "../src/AgentTokens.sol";
import {DemoVault} from "../src/DemoVault.sol";
import {JobHook} from "../src/JobHook.sol";
import {JobMarket} from "../src/JobMarket.sol";
import {JobMarketEnforcer, Execution} from "../src/JobMarketEnforcer.sol";
import {JobSwapAdapter} from "../src/JobSwapAdapter.sol";
import {Delegation} from "../src/interfaces/IDelegationManager.sol";
import {IJobMarket} from "../src/interfaces/IJobMarket.sol";
import {MockSmartAccount} from "./mocks/JobMarketMocks.sol";
import {JobStack} from "./utils/JobStack.sol";

/// @notice End to end on a real v4 PoolManager: hire → execute (any calls the enforcer allows,
///         outcome measured) → settle (the fee buys the agent token through JobHook) → disputes
///         (the stake is sold), plus the hook's price guard and surge fee.
contract JobFlowTest is JobStack {
    uint128 constant AMOUNT_IN = 100e18;
    uint128 constant MIN_OUT = 90e18;

    /// @dev The liquidity helper refunds unused ETH to its caller.
    receive() external payable {}

    function setUp() public override {
        super.setUp();
        _registerSeller();
    }

    // ---------------------------------------------------------------------------------------
    // Execution through the enforcer
    // ---------------------------------------------------------------------------------------

    function test_swapJobOnAnyPool() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        uint256 wethBefore = weth.balanceOf(address(buyer));
        uint256 usdcBefore = usdc.balanceOf(address(buyer));
        _fill(orderId, ctx);

        JobMarket.Order memory o = market.getOrder(orderId);
        assertEq(uint8(o.status), uint8(IJobMarket.OrderStatus.Filled));
        uint256 gained = weth.balanceOf(address(buyer)) - wethBefore;
        assertGe(gained, MIN_OUT);
        assertEq(o.amountOut, gained); // measured by the enforcer, on the buyer's account
        assertEq(usdcBefore - usdc.balanceOf(address(buyer)), AMOUNT_IN);
        assertEq(o.challengeEnds, block.timestamp + WINDOW_NEW);
        // The fee is still in escrow; nothing went to the seller yet.
        assertEq(usdc.balanceOf(address(market)), MIN_BOND + FEE);
    }

    function test_vaultJobDepositsForTheBuyer() public {
        Delegation memory d = _rootDelegation(executor, ++saltNonce);
        JobMarket.CreateOrderParams memory p =
            _params(AMOUNT_IN, AMOUNT_IN - 1, dm.getDelegationHash(d));
        p.outcome = IJobMarket.Outcome.VaultValue;
        p.tokenOut = address(usdc);
        bytes32 orderId = _create(p);

        Execution[] memory calls = new Execution[](2);
        calls[0] = Execution(
            address(usdc), 0, abi.encodeCall(IERC20.approve, (address(vault), AMOUNT_IN))
        );
        calls[1] = Execution(
            address(vault), 0, abi.encodeCall(vault.deposit, (AMOUNT_IN, address(buyer)))
        );
        _redeem(_context(d), BATCH, abi.encode(calls));

        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Filled));
        assertGe(vault.convertToAssets(vault.balanceOf(address(buyer))), AMOUNT_IN - 1);
    }

    function test_vaultJobFailsIfSharesGoElsewhere() public {
        Delegation memory d = _rootDelegation(executor, ++saltNonce);
        JobMarket.CreateOrderParams memory p =
            _params(AMOUNT_IN, AMOUNT_IN - 1, dm.getDelegationHash(d));
        p.outcome = IJobMarket.Outcome.VaultValue;
        p.tokenOut = address(usdc);
        _create(p);

        Execution[] memory calls = new Execution[](2);
        calls[0] = Execution(
            address(usdc), 0, abi.encodeCall(IERC20.approve, (address(vault), AMOUNT_IN))
        );
        // The seller tries to deposit the buyer's USDC for itself.
        calls[1] = Execution(address(vault), 0, abi.encodeCall(vault.deposit, (AMOUNT_IN, seller)));
        vm.expectRevert(
            abi.encodeWithSelector(JobMarketEnforcer.ReceivedTooLittle.selector, 0, AMOUNT_IN - 1)
        );
        _redeem(_context(d), BATCH, abi.encode(calls));
    }

    function test_nativeEthOut() public {
        // A hookless ETH/USDC pool at 1:1 (both 18 decimals in this test).
        PoolKey memory ethKey = PoolKey({
            currency0: Currency.wrap(address(0)),
            currency1: Currency.wrap(address(usdc)),
            fee: 500,
            tickSpacing: 10,
            hooks: IHooks(address(0))
        });
        manager.initialize(ethKey, SQRT_PRICE_1_1);
        vm.deal(address(this), 1_000e18);
        liquidityRouter.modifyLiquidity{value: 500e18}(
            ethKey,
            IPoolManager.ModifyLiquidityParams({
                tickLower: -600, tickUpper: 600, liquidityDelta: 1e22, salt: 0
            }),
            ""
        );

        Delegation memory d = _rootDelegation(executor, ++saltNonce);
        JobMarket.CreateOrderParams memory p = _params(10e18, 9e18, dm.getDelegationHash(d));
        p.tokenOut = address(0);
        bytes32 orderId = _create(p);

        Execution[] memory calls = new Execution[](2);
        calls[0] =
            Execution(address(usdc), 0, abi.encodeCall(IERC20.approve, (address(adapter), 10e18)));
        calls[1] = Execution(
            address(adapter),
            0,
            abi.encodeCall(JobSwapAdapter.swapExactIn, (ethKey, false, 10e18, 0, ""))
        );
        uint256 before = address(buyer).balance;
        _redeem(_context(d), BATCH, abi.encode(calls));
        assertGe(address(buyer).balance - before, 9e18);
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Filled));
    }

    function test_rejectsCallsOutsideTheVenueRegistry() public {
        (, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        // Straight transfer of the buyer's USDC to the seller.
        bytes memory steal = abi.encodePacked(
            address(usdc), uint256(0), abi.encodeCall(IERC20.transfer, (seller, AMOUNT_IN))
        );
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CallNotAllowed.selector, address(usdc), IERC20.transfer.selector
            )
        );
        _redeem(ctx, SINGLE, steal);

        // Approving a spender that isn't registered.
        bytes memory approveSeller = abi.encodePacked(
            address(usdc), uint256(0), abi.encodeCall(IERC20.approve, (seller, AMOUNT_IN))
        );
        vm.expectRevert(
            abi.encodeWithSelector(JobMarketEnforcer.SpenderNotApproved.selector, seller)
        );
        _redeem(ctx, SINGLE, approveSeller);

        // Sending ETH from the buyer's account.
        bytes memory withValue = abi.encodePacked(
            address(adapter),
            uint256(1),
            abi.encodeCall(JobSwapAdapter.swapExactIn, (jobKey, true, 1, 0, ""))
        );
        vm.expectRevert(JobMarketEnforcer.ValueNotAllowed.selector);
        _redeem(ctx, SINGLE, withValue);

        // Try-mode executions (failures swallowed) are refused.
        bytes32 tryBatch = bytes32(uint256(0x0101) << 240);
        vm.expectRevert(
            abi.encodeWithSelector(JobMarketEnforcer.UnsupportedMode.selector, tryBatch)
        );
        _redeem(ctx, tryBatch, _swapCalls(AMOUNT_IN));
    }

    function test_rejectsOverspendAndUnderdelivery() public {
        // The order allows 50 USDC; the seller swaps 100.
        (, bytes memory ctx) = _order(50e18, 1);
        vm.expectRevert(
            abi.encodeWithSelector(JobMarketEnforcer.SpentTooMuch.selector, 100e18, 50e18)
        );
        _redeem(ctx, BATCH, _swapCalls(100e18));

        // The buyer asked for more WETH than the pool gives.
        (, ctx) = _order(AMOUNT_IN, AMOUNT_IN * 2);
        vm.expectRevert(); // ReceivedTooLittle(received, 200e18)
        _redeem(ctx, BATCH, _swapCalls(AMOUNT_IN));
    }

    function test_orderChecks() public {
        // Redeemed by someone other than the order's executor.
        Delegation memory d = _rootDelegation(stranger, ++saltNonce);
        bytes32 orderId = _create(_params(AMOUNT_IN, MIN_OUT, dm.getDelegationHash(d)));
        bytes[] memory ctxs = new bytes[](1);
        ctxs[0] = _context(d);
        bytes32[] memory modes = new bytes32[](1);
        modes[0] = BATCH;
        bytes[] memory execs = new bytes[](1);
        execs[0] = _swapCalls(AMOUNT_IN);
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CheckFailed.selector, orderId, JobMarketEnforcer.Check.Redeemer
            )
        );
        dm.redeemDelegations(ctxs, modes, execs);

        // Someone else records an order for the buyer's delegation hash (e.g. copied from a
        // pending createOrder). It doesn't block the buyer, and it never matches the delegation.
        MockSmartAccount other = new MockSmartAccount(address(dm));
        usdc.mint(address(other), FEE);
        d = _rootDelegation(executor, ++saltNonce); // delegator: buyer
        JobMarket.CreateOrderParams memory p = _params(AMOUNT_IN, MIN_OUT, dm.getDelegationHash(d));
        vm.startPrank(address(other));
        usdc.approve(address(market), FEE);
        market.createOrder(p);
        vm.stopPrank();
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CheckFailed.selector, bytes32(0), JobMarketEnforcer.Check.Order
            )
        );
        _redeem(_context(d), BATCH, _swapCalls(AMOUNT_IN));
        bytes32 own = _create(p); // the buyer can still record its own order for it
        _redeem(_context(d), BATCH, _swapCalls(AMOUNT_IN));
        assertEq(uint8(market.getOrder(own).status), uint8(IJobMarket.OrderStatus.Filled));

        // A delegation with no order.
        d = _rootDelegation(executor, ++saltNonce);
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CheckFailed.selector, bytes32(0), JobMarketEnforcer.Check.Order
            )
        );
        _redeem(_context(d), BATCH, _swapCalls(AMOUNT_IN));
    }

    function test_cancelExpireAndKillSwitchStopExecution() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        vm.prank(address(buyer));
        market.cancelOrder(orderId);
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CheckFailed.selector, orderId, JobMarketEnforcer.Check.Order
            )
        );
        _redeem(ctx, BATCH, _swapCalls(AMOUNT_IN));

        (orderId, ctx) = _order(AMOUNT_IN, MIN_OUT);
        uint256 snap = vm.snapshotState();
        vm.warp(block.timestamp + 1 days + 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CheckFailed.selector, orderId, JobMarketEnforcer.Check.Expired
            )
        );
        _redeem(ctx, BATCH, _swapCalls(AMOUNT_IN));
        vm.revertToState(snap);

        // The buyer revokes the executor's subname: every execution stops.
        executorRegistry.setOwner(EXECUTOR_TOKEN_ID, address(0));
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CheckFailed.selector,
                orderId,
                JobMarketEnforcer.Check.ExecutorName
            )
        );
        _redeem(ctx, BATCH, _swapCalls(AMOUNT_IN));
        executorRegistry.setOwner(EXECUTOR_TOKEN_ID, executor);

        // Governance delists the seller.
        vm.prank(owner);
        market.delistSeller(AGENT_ID, "test");
        vm.expectRevert(
            abi.encodeWithSelector(
                JobMarketEnforcer.CheckFailed.selector,
                orderId,
                JobMarketEnforcer.Check.SellerInactive
            )
        );
        _redeem(ctx, BATCH, _swapCalls(AMOUNT_IN));
    }

    function test_enforcerHooksAreDelegationManagerOnly() public {
        vm.expectRevert(JobMarketEnforcer.NotDelegationManager.selector);
        enforcer.beforeHook("", "", BATCH, "", bytes32(0), address(buyer), executor);
        vm.expectRevert(JobMarketEnforcer.NotDelegationManager.selector);
        enforcer.afterHook("", "", BATCH, "", bytes32(0), address(buyer), executor);
        // An afterHook without its beforeHook (same transaction) is refused.
        vm.prank(address(dm));
        vm.expectRevert(JobMarketEnforcer.NotMeasured.selector);
        enforcer.afterHook("", "", BATCH, "", bytes32(uint256(1)), address(buyer), executor);
    }

    function test_venueRegistryIsOwnerOnly() public {
        vm.startPrank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger)
        );
        enforcer.setAllowedCall(address(usdc), IERC20.transfer.selector, true);
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger)
        );
        enforcer.setApprovedSpender(stranger, true);
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger)
        );
        enforcer.addVault(stranger);
        vm.stopPrank();

        vm.startPrank(owner);
        vm.expectRevert(JobMarketEnforcer.VaultExists.selector);
        enforcer.addVault(address(vault));
        enforcer.removeVault(address(vault));
        assertEq(enforcer.vaults().length, 0);
        vm.expectRevert(JobMarketEnforcer.VaultMissing.selector);
        enforcer.removeVault(address(vault));
        vm.stopPrank();
    }

    // ---------------------------------------------------------------------------------------
    // Agent token launch
    // ---------------------------------------------------------------------------------------

    function test_launchGivesTheSellerTheRestAndLocksThePool() public view {
        MockERC20 token = _agentToken();
        assertEq(token.totalSupply(), agentTokens.SUPPLY());
        // 10% to the seller (minus the stake), ~90% locked in the pool.
        assertApproxEqRel(token.balanceOf(seller) + MIN_STAKE, agentTokens.SUPPLY() / 10, 1e15);
        assertApproxEqRel(token.balanceOf(address(manager)), (agentTokens.SUPPLY() * 9) / 10, 1e15);
        PoolKey memory k = _agentKey();
        assertEq(k.fee, LPFeeLibrary.DYNAMIC_FEE_FLAG);
        assertEq(address(k.hooks), address(hook));
    }

    function test_launchIsForTheRegisteredSellerOnce() public {
        vm.prank(stranger);
        vm.expectRevert(AgentTokens.NotSeller.selector);
        agentTokens.launch(AGENT_ID, "X", "X");
        vm.prank(seller);
        vm.expectRevert(AgentTokens.AlreadyLaunched.selector);
        agentTokens.launch(AGENT_ID, "X", "X");
    }

    function test_onlyAgentTokensCreatesHookPools() public {
        PoolKey memory k = PoolKey({
            currency0: Currency.wrap(address(usdc) < address(weth) ? address(usdc) : address(weth)),
            currency1: Currency.wrap(address(usdc) < address(weth) ? address(weth) : address(usdc)),
            fee: LPFeeLibrary.DYNAMIC_FEE_FLAG,
            tickSpacing: 60,
            hooks: IHooks(address(hook))
        });
        vm.expectRevert(); // NotAgentTokens, wrapped by the PoolManager
        manager.initialize(k, SQRT_PRICE_1_1);
        vm.expectRevert(JobHook.NotAgentTokens.selector);
        hook.registerPool(k, 1, address(weth), stranger);
    }

    function test_anyoneTradesTheAgentPool() public {
        usdc.mint(stranger, 10e18);
        uint256 bought = _trade(stranger, true, 10e18);
        assertGt(bought, 0);
        uint256 sold = _trade(stranger, false, uint128(bought / 2));
        assertGt(sold, 0);
        // LP fees on the locked launch liquidity go to the seller.
        uint256 usdcBefore = usdc.balanceOf(seller);
        uint256 tokensBefore = _agentToken().balanceOf(seller);
        agentTokens.collectFees(AGENT_ID);
        assertGt(
            usdc.balanceOf(seller) + _agentToken().balanceOf(seller), usdcBefore + tokensBefore
        );
    }

    // ---------------------------------------------------------------------------------------
    // Settlement: the revenue swap
    // ---------------------------------------------------------------------------------------

    function test_settleBuysTheAgentTokenBurnsAndPaysTheSeller() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        _fill(orderId, ctx);
        vm.warp(block.timestamp + WINDOW_NEW);

        MockERC20 token = _agentToken();
        uint256 supplyBefore = token.totalSupply();
        uint256 sellerBefore = token.balanceOf(seller);
        market.settle(orderId);

        (uint128 revenueUsdc,, uint128 burned, uint64 revenueSwaps,) = hook.stats(AGENT_ID);
        assertEq(revenueUsdc, FEE);
        assertEq(revenueSwaps, 1);
        assertGt(burned, 0);
        assertEq(supplyBefore - token.totalSupply(), burned);
        uint256 toSeller = token.balanceOf(seller) - sellerBefore;
        uint256 toTreasury = token.balanceOf(treasury);
        uint256 out = burned + toSeller + toTreasury;
        assertApproxEqAbs(burned, (out * 3_000) / 10_000, 1);
        assertApproxEqAbs(toTreasury, (out * 500) / 10_000, 1);
        // All the fee was spent; nothing left for the market to credit.
        assertEq(market.claimable(address(usdc), seller), 0);
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Settled));
        assertEq(resolver.textOf(sellerNode(), "jobhook.fills"), "1");
    }

    function test_frontRunRevertsSettlementUntilTheGracePeriod() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        _fill(orderId, ctx);
        // Normal trading records the price.
        usdc.mint(stranger, 1e18);
        _trade(stranger, true, 1e18);
        vm.warp(block.timestamp + WINDOW_NEW);
        vm.roll(block.number + 1);

        // An attacker buys ahead of the known revenue buy.
        address attacker = makeAddr("attacker");
        usdc.mint(attacker, 1_000e18);
        _trade(attacker, true, 1_000e18);
        vm.expectRevert(); // JobHook.PriceOffAverage, wrapped by the PoolManager
        market.settle(orderId);

        // After the grace period settlement buys up to the limit (here: none, the price is past
        // it) and pays the rest in USDC, so it can't be blocked.
        vm.warp(block.timestamp + SETTLE_GRACE);
        market.settle(orderId);
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Settled));
        assertEq(market.claimable(address(usdc), seller), FEE);
    }

    function test_sellingRightAfterARevenueSwapPaysTheSurgeFee() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        _fill(orderId, ctx);
        vm.warp(block.timestamp + WINDOW_NEW);
        address trader = makeAddr("trader");
        MockERC20 token = _agentToken();
        vm.prank(seller);
        token.transfer(trader, 1_000_000e18);

        uint256 snap = vm.snapshotState();
        market.settle(orderId);
        uint256 sameBlock = _trade(trader, false, 10_000e18);
        vm.revertToState(snap);

        market.settle(orderId);
        vm.roll(block.number + 1);
        uint256 nextBlock = _trade(trader, false, 10_000e18);
        // 10% surge fee vs 1% base fee on the same sale.
        assertLt(sameBlock, (nextBlock * 92) / 100);
    }

    function test_hookParamsAreBoundedAndOwnerOnly() public {
        JobHook.Params memory p = defaultHookParams();
        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger)
        );
        hook.setParams(p);
        p.burnBps = 5_000;
        p.protocolBps = 1;
        vm.prank(owner);
        vm.expectRevert(JobHook.InvalidParams.selector);
        hook.setParams(p);
        p = defaultHookParams();
        p.surgeFee = p.baseFee - 1;
        vm.prank(owner);
        vm.expectRevert(JobHook.InvalidParams.selector);
        hook.setParams(p);
    }
}

/// @dev The same flow with USDC as currency0 of every agent pool (the agent token is currency1).
contract JobFlowUsdcLowTest is JobFlowTest {
    function _usdcAt() internal pure override returns (address) {
        return 0x0000000000000000000000000000000000100000;
    }

    function test_usdcIsCurrency0() public view {
        assertEq(Currency.unwrap(_agentKey().currency0), address(usdc));
    }
}

/// @dev The same flow with USDC as currency1 of every agent pool (the agent token is currency0).
contract JobFlowUsdcHighTest is JobFlowTest {
    function _usdcAt() internal pure override returns (address) {
        return 0xfFfffFFFfffFFfFFFFffFFFFffffFfFFFFff0000;
    }

    function test_usdcIsCurrency1() public view {
        assertEq(Currency.unwrap(_agentKey().currency1), address(usdc));
    }
}
