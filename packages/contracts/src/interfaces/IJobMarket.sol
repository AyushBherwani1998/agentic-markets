// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Currency} from "v4-core/types/Currency.sol";

/// @notice The part of JobMarket that JobHook and JobRouter depend on.
///
/// JobMarket stores sellers, orders and escrow. The hook reads one
/// `FillTerms` per swap to check the fill, and reports the result through `onFill`.
/// See docs/design.md, sections 5.1, 5.3 and 5.6.
interface IJobMarket {
    /// @dev Values are append-only: the hook and off-chain readers decode them by position.
    enum OrderStatus {
        None,
        Open,
        Filled,
        Settled,
        Refunded,
        Cancelled,
        /// Filled, then challenged by the buyer inside the challenge window.
        Disputed,
        /// Past its deadline without a fill, and closed with `expireOrder`.
        Expired
    }

    /// @notice Everything the hook needs to check one fill, read in a single call.
    /// @dev The ENS fields are pinned when the seller registers (resolver, executor registry)
    ///      and when the order is created (executor tokenId, read from the registry after the
    ///      buyer's revoke right was granted, since granting it regenerates the tokenId).
    struct FillTerms {
        OrderStatus status;
        /// The per-buyer executor smart account allowed to fill this order.
        address executor;
        /// Receives the output tokens.
        address buyer;
        Currency tokenIn;
        Currency tokenOut;
        /// Exact input the executor must swap (the order notional, fee excluded).
        uint128 amountIn;
        /// Limit: the fill must return at least this much `tokenOut`.
        uint128 minAmountOut;
        /// Job fee in `tokenIn`, escrowed by JobRouter (reported in `HookFee`).
        uint128 fee;
        /// Unix seconds; fills after this revert.
        uint64 deadline;
        /// The seller is registered, bonded and not delisted or slashed.
        bool sellerActive;
        /// The seller's ENS account, which must still own `<sellerLabel>.eth`.
        address sellerAccount;
        /// The seller's `.eth` label, e.g. "trader-agent".
        string sellerLabel;
        /// The seller's main resolver as registered (holds the `jobhook.*` records).
        address sellerResolver;
        /// The seller's executor subname registry as registered.
        address executorRegistry;
        /// ERC-1155 token id of `<label>.<seller>.eth` in `executorRegistry`.
        uint256 executorTokenId;
    }

    function fillTerms(bytes32 orderId) external view returns (FillTerms memory);

    /// @notice Called by JobHook after a fill passed every check. Marks the order filled and
    ///         starts the challenge window. Must revert unless called by the hook.
    function onFill(bytes32 orderId, uint256 amountIn, uint256 amountOut) external;
}

/// @notice The part of JobMarket that JobRouter depends on.
interface IJobMarketRouter is IJobMarket {
    /// @notice The hook every job pool must use. JobRouter refuses pools with any other hook.
    function hook() external view returns (address);

    /// @notice EIP-712 hash of the buyer's root delegation recorded at `createOrder`.
    function orderDelegationHash(bytes32 orderId) external view returns (bytes32);

    /// @notice Pulls the order's fee (in `tokenIn`) from JobRouter into escrow. Router only,
    ///         once per order, while the order is open.
    function depositFee(bytes32 orderId) external;
}
