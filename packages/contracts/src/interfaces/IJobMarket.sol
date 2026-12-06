// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The part of JobMarket that JobMarketEnforcer depends on.
///
/// JobMarket stores sellers, orders and the fee escrow. The buyer's delegation to their executor
/// carries a JobMarketEnforcer caveat. Before the seller's calls run, the enforcer reads the order
/// the delegation was recorded for (`executionTerms`). After they run, it measures what the buyer
/// spent and received and reports it (`onExecuted`). See docs/design-v2.md.
interface IJobMarket {
    /// @dev Append-only: the enforcer and off-chain readers decode them by position.
    enum OrderStatus {
        None,
        Open,
        /// Executed by the seller; the challenge window is running.
        Filled,
        Settled,
        Refunded,
        Cancelled,
        /// Filled, then challenged by the buyer inside the challenge window.
        Disputed,
        /// Past its deadline without an execution, and closed with `expireOrder`.
        Expired
    }

    /// @notice What the order's result is measured in. Append-only.
    enum Outcome {
        /// The buyer's balance of `tokenOut` (address(0) = native ETH) must rise by at least
        /// `minAmountOut`. Swaps on any venue.
        Balance,
        /// The value, in `tokenOut`, of the buyer's shares across the enforcer's approved ERC-4626
        /// vaults must rise by at least `minAmountOut`. Deposits into the best vault.
        VaultValue
    }

    /// @notice Everything the enforcer needs to check one execution, read in a single call.
    /// @dev The ENS fields are pinned when the seller registers (resolver, executor registry)
    ///      and when the order is created (executor tokenId).
    struct ExecutionTerms {
        bytes32 orderId;
        OrderStatus status;
        Outcome outcome;
        /// The buyer's smart account: the delegator, whose balances are measured.
        address buyer;
        /// The per-buyer executor smart account: the only allowed redeemer.
        address executor;
        /// ERC-20 the buyer spends; at most `amountIn` of it may leave the buyer's account.
        address tokenIn;
        /// Balance: the token received (address(0) = native ETH). VaultValue: the vaults' asset.
        address tokenOut;
        uint128 amountIn;
        uint128 minAmountOut;
        /// Unix seconds; executions after this revert.
        uint64 deadline;
        /// The seller is registered, bonded, staked and not delisted or exiting.
        bool sellerActive;
        /// The seller's ENS account, which must still own `<sellerLabel>.eth`.
        address sellerAccount;
        string sellerLabel;
        address sellerResolver;
        address executorRegistry;
        /// ERC-1155 token id of `<label>.<seller>.eth` in `executorRegistry`.
        uint256 executorTokenId;
    }

    /// @notice The order `delegator` recorded for its delegation `delegationHash` (zero orderId if
    ///         none). Keyed by both, so nobody else can claim a buyer's delegation hash first.
    function executionTerms(address delegator, bytes32 delegationHash)
        external
        view
        returns (ExecutionTerms memory);

    /// @notice Called by JobMarketEnforcer after an execution passed every check. Marks the order
    ///         filled and starts the challenge window. Must revert unless called by the enforcer.
    function onExecuted(address delegator, bytes32 delegationHash, uint256 spent, uint256 received)
        external;
}

/// @notice The part of AgentTokens that JobMarket depends on.
interface IAgentTokens {
    /// @notice The agent's token, or address(0) if it hasn't launched one.
    function tokenOf(uint256 agentId) external view returns (address);

    /// @notice Swaps `usdcAmount` (pulled from the caller) into the agent's token through its
    ///         JobHook pool as a revenue swap. Returns the USDC actually spent; the rest is sent
    ///         back. JobMarket or JobMandates only.
    /// @param force Past the settle grace period: buy up to a price limit instead of reverting
    ///        when the pool price is off its recent average.
    function buyback(uint256 agentId, bytes32 orderId, uint256 usdcAmount, bool force)
        external
        returns (uint256 spent);

    /// @notice Sells `tokenAmount` of the agent's token (pulled from the caller) for USDC through
    ///         its pool as a penalty swap, and sends the USDC and any tokens the pool couldn't
    ///         absorb back to the caller. Market only.
    function penaltySell(uint256 agentId, bytes32 orderId, uint256 tokenAmount)
        external
        returns (uint256 usdcOut, uint256 unsold);
}
