// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/libraries/Hooks.sol";
import {CustomRevert} from "v4-core/libraries/CustomRevert.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {PoolModifyLiquidityTest} from "v4-core/test/PoolModifyLiquidityTest.sol";
import {BalanceDelta} from "v4-core/types/BalanceDelta.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {JobHook} from "../src/JobHook.sol";
import {IJobMarket} from "../src/interfaces/IJobMarket.sol";
import {IPermissionedRegistry} from "../src/interfaces/ens/IENSv2.sol";
import {
    MockEthRegistry,
    MockExecutorRegistry,
    MockJobMarket,
    TestJobRouter
} from "./mocks/JobHookMocks.sol";

/// @notice JobHook against a real v4 PoolManager, with JobMarket and the ENSv2 registries mocked.
contract JobHookTest is Test {
    using PoolIdLibrary for PoolKey;

    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    uint128 constant AMOUNT_IN = 1e18;
    uint128 constant FEE = 1e16;
    string constant SELLER_LABEL = "trader-agent";
    uint256 constant EXECUTOR_TOKEN_ID = 0xabc0001;
    bytes32 constant ORDER_ID = keccak256("order-1");

    IPoolManager manager;
    PoolModifyLiquidityTest liquidityRouter;
    TestJobRouter router;
    TestJobRouter otherRouter;
    MockJobMarket market;
    MockEthRegistry ethRegistry;
    MockExecutorRegistry executorRegistry;
    JobHook hook;
    PoolKey key;
    MockERC20 token0;
    MockERC20 token1;

    address seller = makeAddr("seller");
    address sellerResolver = makeAddr("sellerResolver");
    address executor = makeAddr("executor");
    address buyer = makeAddr("buyer");

    event JobFill(
        bytes32 indexed orderId,
        PoolId indexed poolId,
        address indexed executor,
        address buyer,
        uint256 amountIn,
        uint256 amountOut,
        uint256 fee,
        address executorRegistry,
        uint256 executorTokenId
    );
    event HookFee(
        bytes32 indexed id, address indexed sender, uint128 feeAmount0, uint128 feeAmount1
    );

    function setUp() public {
        manager = IPoolManager(
            deployCode("out/PoolManager.sol/PoolManager.json", abi.encode(address(this)))
        );
        liquidityRouter = new PoolModifyLiquidityTest(manager);
        router = new TestJobRouter(manager);
        otherRouter = new TestJobRouter(manager);
        market = new MockJobMarket();
        ethRegistry = new MockEthRegistry();
        executorRegistry = new MockExecutorRegistry();

        // Deploy the hook at an address whose low bits are exactly beforeSwap | afterSwap.
        address hookAddress = address(
            uint160(Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG) | (uint160(0x4444) << 144)
        );
        deployCodeTo(
            "JobHook.sol:JobHook",
            abi.encode(manager, market, address(router), address(ethRegistry)),
            hookAddress
        );
        hook = JobHook(hookAddress);
        market.setHook(hookAddress);

        MockERC20 a = new MockERC20("USD Coin", "USDC", 18);
        MockERC20 b = new MockERC20("Wrapped Ether", "WETH", 18);
        (token0, token1) = address(a) < address(b) ? (a, b) : (b, a);
        key = PoolKey({
            currency0: Currency.wrap(address(token0)),
            currency1: Currency.wrap(address(token1)),
            fee: 3000,
            tickSpacing: 60,
            hooks: IHooks(hookAddress)
        });
        manager.initialize(key, SQRT_PRICE_1_1);

        token0.mint(address(this), 1e24);
        token1.mint(address(this), 1e24);
        token0.approve(address(liquidityRouter), type(uint256).max);
        token1.approve(address(liquidityRouter), type(uint256).max);
        liquidityRouter.modifyLiquidity(
            key,
            IPoolManager.ModifyLiquidityParams({
                tickLower: -6000, tickUpper: 6000, liquidityDelta: 1e22, salt: 0
            }),
            ""
        );

        token0.mint(address(router), 1e22);
        token1.mint(address(router), 1e22);
        token0.mint(address(otherRouter), 1e22);
        token1.mint(address(otherRouter), 1e22);

        // Seller's ENS name and the executor's subname as registered.
        ethRegistry.set(SELLER_LABEL, seller, sellerResolver, address(executorRegistry));
        executorRegistry.setOwner(EXECUTOR_TOKEN_ID, executor);
        market.setTerms(ORDER_ID, _terms());
    }

    // ---------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------

    /// @dev Buy token1 with exactly AMOUNT_IN of token0; at a 1:1 price with 0.3% LP fee the
    ///      pool returns a bit under 0.997e18.
    function _terms() internal view returns (IJobMarket.FillTerms memory) {
        return IJobMarket.FillTerms({
            status: IJobMarket.OrderStatus.Open,
            executor: executor,
            buyer: buyer,
            tokenIn: key.currency0,
            tokenOut: key.currency1,
            amountIn: AMOUNT_IN,
            minAmountOut: 0.99e18,
            fee: FEE,
            deadline: uint64(block.timestamp + 1 hours),
            sellerActive: true,
            sellerAccount: seller,
            sellerLabel: SELLER_LABEL,
            sellerResolver: sellerResolver,
            executorRegistry: address(executorRegistry),
            executorTokenId: EXECUTOR_TOKEN_ID
        });
    }

    function _params() internal pure returns (IPoolManager.SwapParams memory) {
        return IPoolManager.SwapParams({
            zeroForOne: true,
            amountSpecified: -int256(uint256(AMOUNT_IN)),
            sqrtPriceLimitX96: TickMath.MIN_SQRT_PRICE + 1
        });
    }

    function _fill() internal returns (BalanceDelta) {
        return router.swap(key, _params(), abi.encode(ORDER_ID));
    }

    function _expectHookRevert(bytes4 hookSelector, bytes memory reason) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(hook),
                hookSelector,
                reason,
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
    }

    function _expectBeforeSwapRevert(bytes memory reason) internal {
        _expectHookRevert(IHooks.beforeSwap.selector, reason);
    }

    function _setTerms(IJobMarket.FillTerms memory t) internal {
        market.setTerms(ORDER_ID, t);
    }

    // ---------------------------------------------------------------------------------------
    // Happy path
    // ---------------------------------------------------------------------------------------

    function test_validFillPassesAndIsReported() public {
        vm.expectEmit(true, true, false, true, address(hook));
        emit HookFee(PoolId.unwrap(key.toId()), address(router), FEE, 0);
        vm.expectEmit(true, true, true, false, address(hook));
        emit JobFill(ORDER_ID, key.toId(), executor, buyer, 0, 0, 0, address(0), 0);

        BalanceDelta delta = _fill();

        assertEq(delta.amount0(), -int128(AMOUNT_IN), "paid exactly amountIn");
        assertGt(delta.amount1(), int128(0.99e18), "received above the limit");
        (uint256 amountIn, uint256 amountOut) = market.fills(ORDER_ID);
        assertEq(amountIn, AMOUNT_IN);
        assertEq(amountOut, uint256(uint128(delta.amount1())));
        assertEq(uint8(market.fillTerms(ORDER_ID).status), uint8(IJobMarket.OrderStatus.Filled));
    }

    function test_oneForZeroOrder() public {
        IJobMarket.FillTerms memory t = _terms();
        (t.tokenIn, t.tokenOut) = (key.currency1, key.currency0);
        _setTerms(t);
        IPoolManager.SwapParams memory p = _params();
        p.zeroForOne = false;
        p.sqrtPriceLimitX96 = TickMath.MAX_SQRT_PRICE - 1;
        BalanceDelta delta = router.swap(key, p, abi.encode(ORDER_ID));
        assertEq(delta.amount1(), -int128(AMOUNT_IN));
    }

    function test_secondFillOfSameOrderReverts() public {
        _fill();
        _expectBeforeSwapRevert(
            abi.encodeWithSelector(
                JobHook.OrderNotOpen.selector, ORDER_ID, IJobMarket.OrderStatus.Filled
            )
        );
        _fill();
    }

    // ---------------------------------------------------------------------------------------
    // beforeSwap: access, order state, pool
    // ---------------------------------------------------------------------------------------

    function test_onlyRouterMaySwap() public {
        _expectBeforeSwapRevert(
            abi.encodeWithSelector(JobHook.NotRouter.selector, address(otherRouter))
        );
        otherRouter.swap(key, _params(), abi.encode(ORDER_ID));
    }

    function test_onlyPoolManagerCallsHooks() public {
        vm.expectRevert(JobHook.NotPoolManager.selector);
        hook.beforeSwap(address(router), key, _params(), abi.encode(ORDER_ID));
    }

    function test_hookDataMustBeOneOrderId() public {
        _expectBeforeSwapRevert(abi.encodeWithSelector(JobHook.InvalidHookData.selector));
        router.swap(key, _params(), "");
    }

    function test_unknownOrderReverts() public {
        bytes32 unknown = keccak256("nope");
        _expectBeforeSwapRevert(
            abi.encodeWithSelector(
                JobHook.OrderNotOpen.selector, unknown, IJobMarket.OrderStatus.None
            )
        );
        router.swap(key, _params(), abi.encode(unknown));
    }

    function test_expiredOrderReverts() public {
        uint64 deadline = _terms().deadline;
        vm.warp(deadline + 1);
        _expectBeforeSwapRevert(
            abi.encodeWithSelector(JobHook.OrderExpired.selector, ORDER_ID, deadline)
        );
        _fill();
    }

    function test_wrongDirectionReverts() public {
        IPoolManager.SwapParams memory p = _params();
        p.zeroForOne = false;
        p.sqrtPriceLimitX96 = TickMath.MAX_SQRT_PRICE - 1;
        _expectBeforeSwapRevert(abi.encodeWithSelector(JobHook.WrongPool.selector, ORDER_ID));
        router.swap(key, p, abi.encode(ORDER_ID));
    }

    function test_wrongAmountReverts() public {
        IPoolManager.SwapParams memory p = _params();
        p.amountSpecified = -int256(uint256(AMOUNT_IN)) * 2;
        _expectBeforeSwapRevert(
            abi.encodeWithSelector(
                JobHook.WrongAmount.selector, ORDER_ID, p.amountSpecified, AMOUNT_IN
            )
        );
        router.swap(key, p, abi.encode(ORDER_ID));
    }

    function test_exactOutputSwapReverts() public {
        IPoolManager.SwapParams memory p = _params();
        p.amountSpecified = int256(uint256(AMOUNT_IN));
        _expectBeforeSwapRevert(
            abi.encodeWithSelector(
                JobHook.WrongAmount.selector, ORDER_ID, p.amountSpecified, AMOUNT_IN
            )
        );
        router.swap(key, p, abi.encode(ORDER_ID));
    }

    function test_inactiveSellerReverts() public {
        IJobMarket.FillTerms memory t = _terms();
        t.sellerActive = false;
        _setTerms(t);
        _expectBeforeSwapRevert(abi.encodeWithSelector(JobHook.SellerInactive.selector, ORDER_ID));
        _fill();
    }

    // ---------------------------------------------------------------------------------------
    // beforeSwap: ENS checks (seller name and the executor kill switch)
    // ---------------------------------------------------------------------------------------

    function _expectEnsRevert(JobHook.EnsCheck check) internal {
        _expectBeforeSwapRevert(
            abi.encodeWithSelector(JobHook.EnsCheckFailed.selector, ORDER_ID, check)
        );
    }

    function test_sellerNameExpiredOrTransferredReverts() public {
        // getOwner returns zero once the name expires.
        ethRegistry.set(SELLER_LABEL, address(0), sellerResolver, address(executorRegistry));
        _expectEnsRevert(JobHook.EnsCheck.SellerOwner);
        _fill();

        ethRegistry.set(
            SELLER_LABEL, makeAddr("newOwner"), sellerResolver, address(executorRegistry)
        );
        _expectEnsRevert(JobHook.EnsCheck.SellerOwner);
        _fill();
    }

    function test_sellerRepointedResolverReverts() public {
        ethRegistry.set(SELLER_LABEL, seller, makeAddr("fakeResolver"), address(executorRegistry));
        _expectEnsRevert(JobHook.EnsCheck.SellerResolver);
        _fill();
    }

    function test_sellerSwappedExecutorRegistryReverts() public {
        ethRegistry.set(SELLER_LABEL, seller, sellerResolver, makeAddr("otherRegistry"));
        _expectEnsRevert(JobHook.EnsCheck.ExecutorRegistry);
        _fill();
    }

    /// @notice The buyer's kill switch: once the executor's subname is unregistered (or expires),
    ///         ENSv2's ownerOf(tokenId) is zero and the next fill reverts.
    function test_revokedExecutorSubnameReverts() public {
        executorRegistry.setOwner(EXECUTOR_TOKEN_ID, address(0));
        _expectEnsRevert(JobHook.EnsCheck.ExecutorName);
        _fill();
    }

    /// @notice Re-registering the label after a revoke gives it a new token id; the pinned id
    ///         stays dead, so the seller can't undo the buyer's revoke.
    function test_reRegisteredExecutorLabelStillReverts() public {
        executorRegistry.setOwner(EXECUTOR_TOKEN_ID, address(0));
        executorRegistry.setOwner(EXECUTOR_TOKEN_ID + (1 << 32), executor);
        _expectEnsRevert(JobHook.EnsCheck.ExecutorName);
        _fill();
    }

    function test_executorSubnameOwnedBySomeoneElseReverts() public {
        executorRegistry.setOwner(EXECUTOR_TOKEN_ID, makeAddr("intruder"));
        _expectEnsRevert(JobHook.EnsCheck.ExecutorName);
        _fill();
    }

    // ---------------------------------------------------------------------------------------
    // afterSwap: guarantees from the real swap delta
    // ---------------------------------------------------------------------------------------

    function test_limitPriceBreachReverts() public {
        IJobMarket.FillTerms memory t = _terms();
        t.minAmountOut = 0.999e18; // above what the pool can return after its 0.3% fee
        _setTerms(t);
        vm.expectRevert(); // the exact amount out depends on pool math; checked below
        _fill();

        // Same swap with the selector checked against the actual output.
        t.minAmountOut = 0.99e18;
        _setTerms(t);
        uint256 snapshot = vm.snapshotState();
        BalanceDelta delta = _fill();
        vm.revertToState(snapshot);
        uint256 out = uint256(uint128(delta.amount1()));
        t.minAmountOut = uint128(out + 1);
        _setTerms(t);
        _expectHookRevert(
            IHooks.afterSwap.selector,
            abi.encodeWithSelector(
                JobHook.LimitPriceBreached.selector, ORDER_ID, out, uint128(out + 1)
            )
        );
        _fill();
    }

    function test_partialFillReverts() public {
        // A price limit just below the start price stops the exact-input swap early.
        IPoolManager.SwapParams memory p = _params();
        p.sqrtPriceLimitX96 = SQRT_PRICE_1_1 - 1e20;
        vm.expectRevert();
        router.swap(key, p, abi.encode(ORDER_ID));
        (uint256 amountIn,) = market.fills(ORDER_ID);
        assertEq(amountIn, 0, "no fill recorded");
    }

    // ---------------------------------------------------------------------------------------
    // Deployment
    // ---------------------------------------------------------------------------------------

    function test_constructorRejectsAddressWithoutPermissionBits() public {
        vm.expectRevert();
        new JobHook(manager, market, address(router), IPermissionedRegistry(address(ethRegistry)));
    }

    function test_permissionsAreBeforeAndAfterSwapOnly() public view {
        Hooks.Permissions memory p = hook.getHookPermissions();
        assertTrue(p.beforeSwap && p.afterSwap);
        assertFalse(p.beforeInitialize || p.afterInitialize);
        assertFalse(p.beforeAddLiquidity || p.afterAddLiquidity);
        assertFalse(p.beforeRemoveLiquidity || p.afterRemoveLiquidity);
        assertFalse(p.beforeDonate || p.afterDonate);
        assertFalse(p.beforeSwapReturnDelta || p.afterSwapReturnDelta);
    }
}
