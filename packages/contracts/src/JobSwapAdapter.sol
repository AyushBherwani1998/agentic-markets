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

/// @title JobSwapAdapter
/// @notice A minimal, permissionless Uniswap v4 swap for jobs run from a buyer's account: exact
///         input on any pool (any fee tier or hook), output always to the caller.
///
/// Seller agents batch `approve(adapter, amountIn)` and `swapExactIn(...)` from the buyer's smart
/// account. Because the adapter only pulls from `msg.sender` and only pays `msg.sender`, approving
/// it is safe to allow in JobMarketEnforcer: a seller can't route the output anywhere else, and
/// a leftover allowance can only be used by the buyer's own account.
contract JobSwapAdapter is IUnlockCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IPoolManager public immutable POOL_MANAGER;

    struct Job {
        address payer;
        PoolKey key;
        bool zeroForOne;
        uint128 amountIn;
        uint128 minAmountOut;
        bytes hookData;
    }

    event Swapped(
        address indexed account,
        bytes32 indexed poolId,
        bool zeroForOne,
        uint256 amountIn,
        uint256 amountOut
    );

    error ZeroAddress();
    error NotPoolManager();
    error NativeInputNotSupported();
    error PartialFill(uint256 spent, uint128 amountIn);
    error TooLittleReceived(uint256 amountOut, uint128 minAmountOut);

    constructor(IPoolManager poolManager) {
        if (address(poolManager) == address(0)) revert ZeroAddress();
        POOL_MANAGER = poolManager;
    }

    /// @notice Swaps exactly `amountIn` of the input currency (an ERC-20, pulled from the caller)
    ///         and sends at least `minAmountOut` of the output (ERC-20 or native ETH) to the caller.
    function swapExactIn(
        PoolKey calldata key,
        bool zeroForOne,
        uint128 amountIn,
        uint128 minAmountOut,
        bytes calldata hookData
    ) external nonReentrant returns (uint256 amountOut) {
        Currency cIn = zeroForOne ? key.currency0 : key.currency1;
        if (cIn.isAddressZero()) revert NativeInputNotSupported();
        IERC20(Currency.unwrap(cIn)).safeTransferFrom(msg.sender, address(this), amountIn);
        amountOut = abi.decode(
            POOL_MANAGER.unlock(
                abi.encode(Job(msg.sender, key, zeroForOne, amountIn, minAmountOut, hookData))
            ),
            (uint256)
        );
        emit Swapped(
            msg.sender,
            keccak256(abi.encode(key)),
            zeroForOne,
            amountIn,
            amountOut
        );
    }

    /// @inheritdoc IUnlockCallback
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(POOL_MANAGER)) revert NotPoolManager();
        Job memory job = abi.decode(data, (Job));
        BalanceDelta delta = POOL_MANAGER.swap(
            job.key,
            IPoolManager.SwapParams({
                zeroForOne: job.zeroForOne,
                // forge-lint: disable-next-line(unsafe-typecast)
                amountSpecified: -int256(uint256(job.amountIn)),
                sqrtPriceLimitX96: job.zeroForOne
                    ? TickMath.MIN_SQRT_PRICE + 1
                    : TickMath.MAX_SQRT_PRICE - 1
            }),
            job.hookData
        );
        (Currency cIn, Currency cOut) = job.zeroForOne
            ? (job.key.currency0, job.key.currency1)
            : (job.key.currency1, job.key.currency0);
        (int128 dIn, int128 dOut) =
            job.zeroForOne ? (delta.amount0(), delta.amount1()) : (delta.amount1(), delta.amount0());
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 spent = dIn < 0 ? uint256(uint128(-dIn)) : 0;
        if (spent != job.amountIn) revert PartialFill(spent, job.amountIn);
        // forge-lint: disable-next-line(unsafe-typecast)
        uint256 out = dOut > 0 ? uint256(uint128(dOut)) : 0;
        if (out < job.minAmountOut) revert TooLittleReceived(out, job.minAmountOut);

        POOL_MANAGER.sync(cIn);
        IERC20(Currency.unwrap(cIn)).safeTransfer(address(POOL_MANAGER), spent);
        POOL_MANAGER.settle();
        POOL_MANAGER.take(cOut, job.payer, out);
        return abi.encode(out);
    }
}
