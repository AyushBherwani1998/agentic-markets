// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IPoolManager} from "v4-core/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/interfaces/callback/IUnlockCallback.sol";
import {TickMath} from "v4-core/libraries/TickMath.sol";
import {BalanceDelta} from "v4-core/types/BalanceDelta.sol";
import {Currency} from "v4-core/types/Currency.sol";
import {PoolKey} from "v4-core/types/PoolKey.sol";

import {IJobMarket, IJobMarketRouter} from "./interfaces/IJobMarket.sol";
import {Delegation, IDelegationManager} from "./interfaces/IDelegationManager.sol";

/// @title JobRouter
/// @notice The executor's entry point for filling a JobHook order, and the only account JobHook
///         lets swap in job pools.
///
/// `fill` runs the whole job in one transaction, and any failed check reverts all of it:
///   1. Only the order's executor may call it, only for an open order, and only through a pool
///      whose hook is the market's JobHook (a pool without the hook would skip every check).
///   2. The delegation chain must end at the buyer's root delegation recorded at `createOrder`
///      (same EIP-712 hash, delegator = the buyer). Its leaf must name this router as delegate;
///      the DelegationManager enforces that and every caveat.
///   3. It redeems the chain for one ERC-20 transfer of exactly `amountIn + fee` of `tokenIn`
///      from the buyer to this router, and checks that exactly that much arrived.
///   4. The fee goes to JobMarket's escrow; `amountIn` is swapped exact-input with the order id as
///      hook data. JobHook checks the swap and reports the fill to JobMarket.
///   5. The output goes from the PoolManager straight to the buyer.
/// The router keeps no balance between calls and holds no privileges beyond being JobHook's
/// only allowed swapper.
contract JobRouter is IUnlockCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @dev ERC-7579 mode: single call, default exec type.
    bytes32 internal constant SINGLE_DEFAULT_MODE = bytes32(0);

    IPoolManager public immutable POOL_MANAGER;
    IJobMarketRouter public immutable MARKET;
    IDelegationManager public immutable DELEGATION_MANAGER;

    struct SwapJob {
        bytes32 orderId;
        PoolKey key;
        bool zeroForOne;
        uint128 amountIn;
        address buyer;
    }

    event JobFilled(
        bytes32 indexed orderId,
        address indexed executor,
        address indexed buyer,
        uint256 amountIn,
        uint256 amountOut,
        uint256 fee
    );

    error ZeroAddress();
    error NotPoolManager();
    error NotExecutor(address caller);
    error OrderNotOpen(IJobMarket.OrderStatus status);
    error WrongHook(address hooks);
    error WrongPool();
    error EmptyDelegationChain();
    error WrongDelegator(address delegator);
    error WrongDelegation(bytes32 delegationHash);
    error PaymentMismatch(uint256 expected, uint256 received);
    error UnexpectedDelta();

    constructor(
        IPoolManager poolManager,
        IJobMarketRouter market,
        IDelegationManager delegationManager
    ) {
        if (
            address(poolManager) == address(0) || address(market) == address(0)
                || address(delegationManager) == address(0)
        ) revert ZeroAddress();
        POOL_MANAGER = poolManager;
        MARKET = market;
        DELEGATION_MANAGER = delegationManager;
    }

    /// @notice Fills `orderId`. Called by the order's executor.
    /// @param key A pool for the order's two tokens that uses the market's JobHook.
    /// @param permissionContext `abi.encode(Delegation[])`, leaf first: either the buyer's root
    ///        delegation to this router, or a chain whose leaf delegates to this router and whose
    ///        root is the buyer's recorded delegation (e.g. buyer → executor → router).
    /// @return amountOut What the buyer received.
    function fill(bytes32 orderId, PoolKey calldata key, bytes calldata permissionContext)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        IJobMarket.FillTerms memory t = MARKET.fillTerms(orderId);
        if (t.status != IJobMarket.OrderStatus.Open) revert OrderNotOpen(t.status);
        if (msg.sender != t.executor) revert NotExecutor(msg.sender);
        if (address(key.hooks) != MARKET.hook()) revert WrongHook(address(key.hooks));
        bool zeroForOne = _direction(key, t);
        _checkDelegation(orderId, t.buyer, permissionContext);

        address tokenIn = Currency.unwrap(t.tokenIn);
        uint256 total = uint256(t.amountIn) + t.fee;
        _collect(tokenIn, total, permissionContext);

        if (t.fee != 0) IERC20(tokenIn).forceApprove(address(MARKET), t.fee);
        MARKET.depositFee(orderId);

        amountOut = abi.decode(
            POOL_MANAGER.unlock(
                abi.encode(
                    SwapJob({
                        orderId: orderId,
                        key: key,
                        zeroForOne: zeroForOne,
                        amountIn: t.amountIn,
                        buyer: t.buyer
                    })
                )
            ),
            (uint256)
        );
        emit JobFilled(orderId, msg.sender, t.buyer, t.amountIn, amountOut, t.fee);
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(POOL_MANAGER)) revert NotPoolManager();
        SwapJob memory job = abi.decode(data, (SwapJob));

        BalanceDelta delta = POOL_MANAGER.swap(
            job.key,
            IPoolManager.SwapParams({
                zeroForOne: job.zeroForOne,
                // amountIn is a uint128, so it always fits in an int256.
                // forge-lint: disable-next-line(unsafe-typecast)
                amountSpecified: -int256(uint256(job.amountIn)),
                // No price limit: the hook enforces the buyer's limit and refuses partial fills.
                sqrtPriceLimitX96: job.zeroForOne
                    ? TickMath.MIN_SQRT_PRICE + 1
                    : TickMath.MAX_SQRT_PRICE - 1
            }),
            abi.encode(job.orderId)
        );

        (Currency currencyIn, Currency currencyOut) = job.zeroForOne
            ? (job.key.currency0, job.key.currency1)
            : (job.key.currency1, job.key.currency0);
        (int128 inDelta, int128 outDelta) =
            job.zeroForOne ? (delta.amount0(), delta.amount1()) : (delta.amount1(), delta.amount0());
        // JobHook already required the full input; re-check it (in int256, so nothing wraps)
        // and the output's sign before casting.
        // forge-lint: disable-next-line(unsafe-typecast)
        if (int256(inDelta) != -int256(uint256(job.amountIn)) || outDelta <= 0) {
            revert UnexpectedDelta();
        }

        POOL_MANAGER.sync(currencyIn);
        IERC20(Currency.unwrap(currencyIn)).safeTransfer(address(POOL_MANAGER), job.amountIn);
        POOL_MANAGER.settle();
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 amountOut = uint256(uint128(outDelta));
        POOL_MANAGER.take(currencyOut, job.buyer, amountOut);
        return abi.encode(amountOut);
    }

    // ---------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------

    /// @dev The order sells `tokenIn` for `tokenOut`; the pool must hold exactly those two.
    function _direction(PoolKey calldata key, IJobMarket.FillTerms memory t)
        internal
        pure
        returns (bool zeroForOne)
    {
        address c0 = Currency.unwrap(key.currency0);
        address c1 = Currency.unwrap(key.currency1);
        address tIn = Currency.unwrap(t.tokenIn);
        address tOut = Currency.unwrap(t.tokenOut);
        if (c0 == tIn && c1 == tOut) return true;
        if (c1 == tIn && c0 == tOut) return false;
        revert WrongPool();
    }

    function _checkDelegation(bytes32 orderId, address buyer, bytes calldata permissionContext)
        internal
        view
    {
        Delegation[] memory chain = abi.decode(permissionContext, (Delegation[]));
        if (chain.length == 0) revert EmptyDelegationChain();
        Delegation memory root = chain[chain.length - 1];
        if (root.delegator != buyer) revert WrongDelegator(root.delegator);
        bytes32 h = DELEGATION_MANAGER.getDelegationHash(root);
        if (h != MARKET.orderDelegationHash(orderId)) revert WrongDelegation(h);
    }

    /// @dev Redeems the chain for `token.transfer(this, total)` from the buyer and checks the
    ///      router received exactly `total` (no fee-on-transfer shortfall, nothing extra).
    function _collect(address token, uint256 total, bytes calldata permissionContext) internal {
        bytes[] memory contexts = new bytes[](1);
        contexts[0] = permissionContext;
        bytes32[] memory modes = new bytes32[](1);
        modes[0] = SINGLE_DEFAULT_MODE;
        bytes[] memory executions = new bytes[](1);
        executions[0] = abi.encodePacked(
            token, uint256(0), abi.encodeCall(IERC20.transfer, (address(this), total))
        );

        uint256 before = IERC20(token).balanceOf(address(this));
        DELEGATION_MANAGER.redeemDelegations(contexts, modes, executions);
        uint256 received = IERC20(token).balanceOf(address(this)) - before;
        if (received != total) revert PaymentMismatch(total, received);
    }
}
