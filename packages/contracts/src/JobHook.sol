// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IHooks} from "v4-core/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/libraries/Hooks.sol";
import {BalanceDelta} from "v4-core/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "v4-core/types/BeforeSwapDelta.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "v4-core/types/PoolId.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";

import {IJobMarket} from "./interfaces/IJobMarket.sol";
import {IPermissionedRegistry} from "./interfaces/ens/IENSv2.sol";

/// @title JobHook
/// @notice Uniswap v4 hook that turns a pool into a settlement venue for hired agents.
///
/// Every swap in a job pool fills one JobMarket order, sent by JobRouter with the order id in
/// `hookData`. The hook checks the fill against the buyer's terms and against the seller's and
/// executor's ENSv2 names, and reverts the whole swap if anything fails, so no buyer funds move.
///
/// `beforeSwap`: only JobRouter may swap; the order is open and not past its deadline; the pool
/// and direction match the order's tokens; the swap is exact-input for the order amount; the
/// seller is active, still owns its `.eth` name, and has not repointed its resolver or executor
/// registry; and the executor's subname token is still the one pinned at order creation, owned
/// by the executor and unexpired. That last check is the buyer's kill switch: revoking the
/// subname, letting it expire, or re-registering the label all make the next fill revert.
///
/// `afterSwap`: reads the real amounts from the swap delta, requires the full input to have
/// been swapped and at least `minAmountOut` received (the limit price), reports the fill to
/// JobMarket, and emits `HookSwap`, `HookFee` and `JobFill`.
///
/// The hook holds no funds and never changes swap amounts. See docs/design.md, sections 4, 5.3
/// and 5.6.
contract JobHook is IHooks {
    using PoolIdLibrary for PoolKey;

    IPoolManager public immutable POOL_MANAGER;
    IJobMarket public immutable MARKET;
    /// @notice The only account allowed to swap in pools that use this hook.
    address public immutable ROUTER;
    /// @notice ENSv2 `.eth` registry, where sellers' names live.
    IPermissionedRegistry public immutable ETH_REGISTRY;

    /// @notice Uniswap hook data standard: one per swap through the hook. The hook takes no LP
    ///         fee, so the fee fields are zero. Amounts are the swapper's delta.
    event HookSwap(
        bytes32 indexed id,
        address indexed sender,
        int128 amount0,
        int128 amount1,
        uint128 hookLPfeeAmount0,
        uint128 hookLPfeeAmount1
    );

    /// @notice Uniswap hook data standard: the job fee charged on this swap. JobRouter takes it
    ///         from the buyer alongside the notional and escrows it in JobMarket.
    event HookFee(
        bytes32 indexed id, address indexed sender, uint128 feeAmount0, uint128 feeAmount1
    );

    /// @notice Receipt for one checked fill, tagged with the executor's ENS subname token.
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

    /// @notice Which ENS check failed in `beforeSwap`.
    enum EnsCheck {
        SellerOwner,
        SellerResolver,
        ExecutorRegistry,
        ExecutorName
    }

    error NotPoolManager();
    error NotRouter(address sender);
    error HookNotImplemented();
    error InvalidHookData();
    error OrderNotOpen(bytes32 orderId, IJobMarket.OrderStatus status);
    error OrderExpired(bytes32 orderId, uint64 deadline);
    error WrongPool(bytes32 orderId);
    error WrongAmount(bytes32 orderId, int256 amountSpecified, uint128 amountIn);
    error SellerInactive(bytes32 orderId);
    error EnsCheckFailed(bytes32 orderId, EnsCheck check);
    error PartialFill(bytes32 orderId, uint256 paid, uint128 amountIn);
    error LimitPriceBreached(bytes32 orderId, uint256 amountOut, uint128 minAmountOut);

    constructor(
        IPoolManager poolManager,
        IJobMarket market,
        address router,
        IPermissionedRegistry ethRegistry
    ) {
        POOL_MANAGER = poolManager;
        MARKET = market;
        ROUTER = router;
        ETH_REGISTRY = ethRegistry;
        // The deployed address must carry exactly these permission bits (mined with CREATE2).
        Hooks.validateHookPermissions(IHooks(address(this)), getHookPermissions());
    }

    modifier onlyPoolManager() {
        _onlyPoolManager();
        _;
    }

    function _onlyPoolManager() internal view {
        if (msg.sender != address(POOL_MANAGER)) revert NotPoolManager();
    }

    function getHookPermissions() public pure returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: false,
            afterInitialize: false,
            beforeAddLiquidity: false,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: false,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: true,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    // ---------------------------------------------------------------------------------------
    // Swap hooks
    // ---------------------------------------------------------------------------------------

    function beforeSwap(
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        bytes calldata hookData
    ) external view onlyPoolManager returns (bytes4, BeforeSwapDelta, uint24) {
        if (sender != ROUTER) revert NotRouter(sender);
        bytes32 orderId = _orderId(hookData);
        IJobMarket.FillTerms memory t = MARKET.fillTerms(orderId);

        if (t.status != IJobMarket.OrderStatus.Open) revert OrderNotOpen(orderId, t.status);
        if (block.timestamp > t.deadline) revert OrderExpired(orderId, t.deadline);
        _checkPool(orderId, key, params, t);
        if (!t.sellerActive) revert SellerInactive(orderId);
        _checkEns(orderId, t);

        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    function afterSwap(
        address sender,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        BalanceDelta delta,
        bytes calldata hookData
    ) external onlyPoolManager returns (bytes4, int128) {
        bytes32 orderId = _orderId(hookData);
        IJobMarket.FillTerms memory t = MARKET.fillTerms(orderId);

        // The delta is the swapper's: negative = paid into the pool, positive = received.
        (int128 inDelta, int128 outDelta) = params.zeroForOne
            ? (delta.amount0(), delta.amount1())
            : (delta.amount1(), delta.amount0());
        // Signs are checked first, so the int128 -> uint128 casts can't wrap.
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 paid = inDelta < 0 ? uint256(uint128(-inDelta)) : 0;
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 received = outDelta > 0 ? uint256(uint128(outDelta)) : 0;

        // A price limit can stop an exact-input swap early; refuse partial fills.
        if (paid != t.amountIn) revert PartialFill(orderId, paid, t.amountIn);
        if (received < t.minAmountOut) {
            revert LimitPriceBreached(orderId, received, t.minAmountOut);
        }

        MARKET.onFill(orderId, paid, received);
        _emitFill(orderId, sender, key, params.zeroForOne, delta, t, paid, received);

        return (IHooks.afterSwap.selector, 0);
    }

    // ---------------------------------------------------------------------------------------
    // Checks
    // ---------------------------------------------------------------------------------------

    function _orderId(bytes calldata hookData) internal pure returns (bytes32) {
        if (hookData.length != 32) revert InvalidHookData();
        // Length is checked above, so nothing is truncated.
        // forge-lint: disable-next-line(unsafe-typecast)
        return bytes32(hookData);
    }

    /// @dev The order's input token is the side being sold, and the swap is exact-input for
    ///      exactly the order amount (v4: negative `amountSpecified` = exact input).
    function _checkPool(
        bytes32 orderId,
        PoolKey calldata key,
        IPoolManager.SwapParams calldata params,
        IJobMarket.FillTerms memory t
    ) internal pure {
        (Currency sold, Currency bought) = params.zeroForOne
            ? (key.currency0, key.currency1)
            : (key.currency1, key.currency0);
        if (
            Currency.unwrap(sold) != Currency.unwrap(t.tokenIn)
                || Currency.unwrap(bought) != Currency.unwrap(t.tokenOut)
        ) revert WrongPool(orderId);
        // amountIn is a uint128, so it always fits in an int256.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (params.amountSpecified != -int256(uint256(t.amountIn))) {
            revert WrongAmount(orderId, params.amountSpecified, t.amountIn);
        }
    }

    /// @dev Seller: still owns `<label>.eth` (unexpired) and still points it at the resolver and
    ///      executor registry it registered with. Executor: the pinned subname token is still the
    ///      current one, unexpired and owned by the executor. ENSv2's `ownerOf` returns zero for
    ///      an expired name or a stale token id (unregistered, re-registered or regenerated).
    function _checkEns(bytes32 orderId, IJobMarket.FillTerms memory t) internal view {
        uint256 labelId = uint256(keccak256(bytes(t.sellerLabel)));
        if (t.sellerAccount == address(0) || ETH_REGISTRY.getOwner(labelId) != t.sellerAccount) {
            revert EnsCheckFailed(orderId, EnsCheck.SellerOwner);
        }
        if (ETH_REGISTRY.getResolver(t.sellerLabel) != t.sellerResolver) {
            revert EnsCheckFailed(orderId, EnsCheck.SellerResolver);
        }
        if (
            t.executorRegistry == address(0)
                || address(ETH_REGISTRY.getSubregistry(t.sellerLabel)) != t.executorRegistry
        ) revert EnsCheckFailed(orderId, EnsCheck.ExecutorRegistry);
        if (
            t.executor == address(0)
                || IPermissionedRegistry(t.executorRegistry).ownerOf(t.executorTokenId)
                    != t.executor
        ) revert EnsCheckFailed(orderId, EnsCheck.ExecutorName);
    }

    function _emitFill(
        bytes32 orderId,
        address sender,
        PoolKey calldata key,
        bool zeroForOne,
        BalanceDelta delta,
        IJobMarket.FillTerms memory t,
        uint256 paid,
        uint256 received
    ) internal {
        PoolId poolId = key.toId();
        bytes32 id = PoolId.unwrap(poolId);
        emit HookSwap(id, sender, delta.amount0(), delta.amount1(), 0, 0);
        emit HookFee(id, sender, zeroForOne ? t.fee : 0, zeroForOne ? 0 : t.fee);
        emit JobFill(
            orderId,
            poolId,
            t.executor,
            t.buyer,
            paid,
            received,
            t.fee,
            t.executorRegistry,
            t.executorTokenId
        );
    }

    // ---------------------------------------------------------------------------------------
    // Unused hooks (permission bits not set; the PoolManager never calls them)
    // ---------------------------------------------------------------------------------------

    function beforeInitialize(address, PoolKey calldata, uint160) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterInitialize(address, PoolKey calldata, uint160, int24)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function beforeAddLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        bytes calldata
    ) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        bytes calldata
    ) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        IPoolManager.ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }
}
