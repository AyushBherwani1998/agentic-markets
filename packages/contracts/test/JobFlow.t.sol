// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {CustomRevert} from "v4-core/libraries/CustomRevert.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";

import {JobHook} from "../src/JobHook.sol";
import {JobMarket} from "../src/JobMarket.sol";
import {JobRouter} from "../src/JobRouter.sol";
import {Caveat, Delegation} from "../src/interfaces/IDelegationManager.sol";
import {IJobMarket} from "../src/interfaces/IJobMarket.sol";
import {MockDelegationManager} from "./mocks/JobMarketMocks.sol";
import {JobStack} from "./utils/JobStack.sol";

/// @notice End to end on a real v4 PoolManager: order → JobRouter.fill (delegation redeemed,
///         fee escrowed, swap checked by JobHook, output to the buyer) → settle → claim.
contract JobFlowTest is JobStack {
    uint128 constant AMOUNT_IN = 100e18;
    uint128 constant MIN_OUT = 90e18; // 1:1 pool, 0.3% LP fee and some price impact
    uint128 constant FEE = 0.3e18; // 30 bps of 100

    function setUp() public override {
        super.setUp();
        _registerSeller();
    }

    // ---------------------------------------------------------------------------------------
    // Happy path
    // ---------------------------------------------------------------------------------------

    function test_fillSettleClaim() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        uint256 buyerUsdc = usdc.balanceOf(address(buyer));

        vm.expectEmit(true, true, true, false, address(router));
        emit JobRouter.JobFilled(orderId, executor, address(buyer), AMOUNT_IN, 0, FEE);
        uint256 out = _fill(orderId, ctx);

        // The buyer paid exactly amountIn + fee and received the output directly.
        assertEq(usdc.balanceOf(address(buyer)), buyerUsdc - AMOUNT_IN - FEE);
        assertEq(weth.balanceOf(address(buyer)), out);
        assertGe(out, MIN_OUT);
        // The fee sits in escrow; the router keeps nothing.
        assertEq(usdc.balanceOf(address(market)), MIN_BOND + FEE);
        assertEq(usdc.balanceOf(address(router)), 0);
        assertEq(weth.balanceOf(address(router)), 0);

        JobMarket.Order memory o = market.getOrder(orderId);
        assertEq(uint8(o.status), uint8(IJobMarket.OrderStatus.Filled));
        assertEq(o.amountOut, out);
        assertEq(o.challengeEnds, block.timestamp + WINDOW_NEW);

        vm.expectRevert(abi.encodeWithSelector(JobMarket.WindowOpen.selector, o.challengeEnds));
        market.settle(orderId);

        vm.warp(o.challengeEnds);
        vm.prank(stranger); // anyone can settle
        market.settle(orderId);
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Settled));
        assertEq(market.claimable(address(usdc), seller), FEE);
        assertEq(market.getSeller(AGENT_ID).settledJobs, 1);
        assertEq(market.getSeller(AGENT_ID).activeOrders, 0);
        assertEq(resolver.textOf(sellerNode(), "jobhook.fills"), "1");
        assertEq(resolver.textOf(sellerNode(), "jobhook.score"), "100");

        uint256 before = usdc.balanceOf(seller);
        vm.prank(seller);
        market.claim(address(usdc));
        assertEq(usdc.balanceOf(seller), before + FEE);
    }

    function test_twoHopChainBuyerToExecutorToRouter() public {
        // Root: buyer -> executor (recorded at createOrder). Leaf: executor -> router.
        Delegation memory root = _rootDelegation(executor, 77);
        Delegation memory leaf;
        leaf.delegate = address(router);
        leaf.delegator = executor;
        leaf.authority = dm.getDelegationHash(root);
        leaf.caveats = new Caveat[](0);
        Delegation[] memory chain = new Delegation[](2);
        chain[0] = leaf;
        chain[1] = root;

        JobMarket.CreateOrderParams memory p =
            _params(AMOUNT_IN, MIN_OUT, dm.getDelegationHash(root));
        vm.prank(address(buyer));
        bytes32 orderId = market.createOrder(p);
        uint256 out = _fill(orderId, abi.encode(chain));
        assertEq(weth.balanceOf(address(buyer)), out);
    }

    function test_trustedSellerGetsShorterWindow() public {
        for (uint256 i; i < TRUSTED_AFTER; ++i) {
            (bytes32 id, bytes memory c) = _order(1e18, 0.9e18);
            _fill(id, c);
            vm.warp(block.timestamp + WINDOW_NEW);
            market.settle(id);
        }
        (bytes32 orderId, bytes memory ctx) = _order(1e18, 0.9e18);
        _fill(orderId, ctx);
        assertEq(market.getOrder(orderId).challengeEnds, block.timestamp + WINDOW_TRUSTED);
    }

    // ---------------------------------------------------------------------------------------
    // Router guards
    // ---------------------------------------------------------------------------------------

    function test_onlyTheOrdersExecutorCanFill() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(JobRouter.NotExecutor.selector, stranger));
        router.fill(orderId, key, ctx);
    }

    function test_poolWithoutTheHookIsRefused() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        PoolKey memory bare = _poolKey(address(0));
        _initPool(bare);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(JobRouter.WrongHook.selector, address(0)));
        router.fill(orderId, bare, ctx);
    }

    function test_poolForOtherTokensIsRefused() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        PoolKey memory other = key;
        other.currency1 = other.currency0;
        other.currency0 = key.currency0;
        other.currency1 = key.currency0; // both sides the same token: not the order's pair
        vm.prank(executor);
        vm.expectRevert(JobRouter.WrongPool.selector);
        router.fill(orderId, other, ctx);
    }

    function test_delegationMustBeTheRecordedOne() public {
        (bytes32 orderId,) = _order(AMOUNT_IN, MIN_OUT);
        Delegation memory other = _rootDelegation(address(router), 999);
        bytes32 otherHash = dm.getDelegationHash(other);
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(JobRouter.WrongDelegation.selector, otherHash));
        router.fill(orderId, key, _context(other));
    }

    function test_delegationMustComeFromTheBuyer() public {
        (bytes32 orderId,) = _order(AMOUNT_IN, MIN_OUT);
        Delegation memory forged = _rootDelegation(address(router), 1);
        forged.delegator = stranger;
        vm.prank(executor);
        vm.expectRevert(abi.encodeWithSelector(JobRouter.WrongDelegator.selector, stranger));
        router.fill(orderId, key, _context(forged));
    }

    function test_emptyChainIsRefused() public {
        (bytes32 orderId,) = _order(AMOUNT_IN, MIN_OUT);
        vm.prank(executor);
        vm.expectRevert(JobRouter.EmptyDelegationChain.selector);
        router.fill(orderId, key, abi.encode(new Delegation[](0)));
    }

    function test_delegationCapBelowTheOrderReverts() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        Delegation[] memory chain = abi.decode(ctx, (Delegation[]));
        dm.setMaxTransfer(dm.getDelegationHash(chain[0]), AMOUNT_IN); // fee not covered
        vm.prank(executor);
        vm.expectRevert(MockDelegationManager.AmountTooHigh.selector);
        router.fill(orderId, key, ctx);
    }

    function test_disabledDelegationReverts() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        Delegation[] memory chain = abi.decode(ctx, (Delegation[]));
        dm.disable(dm.getDelegationHash(chain[0]));
        vm.prank(executor);
        vm.expectRevert(MockDelegationManager.Disabled.selector);
        router.fill(orderId, key, ctx);
    }

    function test_cannotFillTwice() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        _fill(orderId, ctx);
        vm.prank(executor);
        vm.expectRevert(
            abi.encodeWithSelector(JobRouter.OrderNotOpen.selector, IJobMarket.OrderStatus.Filled)
        );
        router.fill(orderId, key, ctx);
    }

    function test_cancelledOrderCannotFill() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        vm.prank(address(buyer));
        market.cancelOrder(orderId);
        vm.prank(executor);
        vm.expectRevert(
            abi.encodeWithSelector(
                JobRouter.OrderNotOpen.selector, IJobMarket.OrderStatus.Cancelled
            )
        );
        router.fill(orderId, key, ctx);
    }

    function test_routerCannotBeCalledBackByAnyoneButThePoolManager() public {
        vm.expectRevert(JobRouter.NotPoolManager.selector);
        router.unlockCallback("");
    }

    function test_onlyRouterDepositsFeesAndOnlyHookReportsFills() public {
        (bytes32 orderId,) = _order(AMOUNT_IN, MIN_OUT);
        vm.expectRevert(JobMarket.NotRouter.selector);
        market.depositFee(orderId);
        vm.expectRevert(JobMarket.NotHook.selector);
        market.onFill(orderId, AMOUNT_IN, MIN_OUT);
    }

    // ---------------------------------------------------------------------------------------
    // Hook guarantees, through the router: a failed check reverts everything, no funds move
    // ---------------------------------------------------------------------------------------

    function test_limitPriceBreachRevertsAndNoFundsMove() public {
        // Asks for more out than the pool can give.
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, AMOUNT_IN);
        uint256 buyerUsdc = usdc.balanceOf(address(buyer));
        vm.prank(executor);
        vm.expectRevert(); // wrapped by the PoolManager
        router.fill(orderId, key, ctx);
        assertEq(usdc.balanceOf(address(buyer)), buyerUsdc);
        assertEq(uint8(market.getOrder(orderId).status), uint8(IJobMarket.OrderStatus.Open));
        assertFalse(market.getOrder(orderId).feeFunded);
    }

    function test_expiredOrderReverts() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(executor);
        vm.expectRevert();
        router.fill(orderId, key, ctx);
    }

    function test_killSwitchRevokedExecutorNameReverts() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        executorRegistry.setOwner(EXECUTOR_TOKEN_ID, address(0)); // buyer unregistered it
        vm.prank(executor);
        vm.expectRevert(
            _wrapped(
                abi.encodeWithSelector(
                    JobHook.EnsCheckFailed.selector, orderId, JobHook.EnsCheck.ExecutorName
                )
            )
        );
        router.fill(orderId, key, ctx);
    }

    function test_delistedSellerCannotFill() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        vm.prank(owner);
        market.delistSeller(AGENT_ID, "test");
        vm.prank(executor);
        vm.expectRevert(_wrapped(abi.encodeWithSelector(JobHook.SellerInactive.selector, orderId)));
        router.fill(orderId, key, ctx);
    }

    function test_pausedMarketBlocksFills() public {
        (bytes32 orderId, bytes memory ctx) = _order(AMOUNT_IN, MIN_OUT);
        vm.prank(owner);
        market.pause();
        vm.prank(executor);
        vm.expectRevert();
        router.fill(orderId, key, ctx);
    }

    function testFuzz_fillPaysExactlyAmountPlusFee(uint128 amountIn) public {
        amountIn = uint128(bound(amountIn, 1e6, 500e18));
        (bytes32 orderId, bytes memory ctx) = _order(amountIn, 1);
        uint256 fee = market.quoteFee(AGENT_ID, amountIn);
        uint256 before = usdc.balanceOf(address(buyer));
        uint256 out = _fill(orderId, ctx);
        assertEq(before - usdc.balanceOf(address(buyer)), amountIn + fee);
        assertEq(weth.balanceOf(address(buyer)), out);
        assertEq(usdc.balanceOf(address(router)), 0);
    }

    /// @dev PoolManager wraps hook reverts in WrappedError(hook, selector, reason, details).
    function _wrapped(bytes memory reason) internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            CustomRevert.WrappedError.selector,
            address(hook),
            IHooks.beforeSwap.selector,
            reason,
            abi.encodeWithSelector(bytes4(keccak256("HookCallFailed()")))
        );
    }
}
