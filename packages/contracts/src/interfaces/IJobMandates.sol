// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IJobMarket} from "./IJobMarket.sol";

/// @notice The part of JobMandates that JobMarketEnforcer depends on.
///
/// A mandate lets a seller manage a buyer's position over time: the buyer's delegation can be
/// redeemed many times, until the mandate ends or is cancelled. The delegation's
/// JobMarketEnforcer caveat carries the terms `0x01` (mandate) instead of empty terms (one-off
/// order). A run may call any contract; it may move at most `cap` of the asset out of the
/// buyer's idle balance, and the buyer's total value (idle asset + value in the vaults the run
/// calls) may only drop within the mandate's loss budget. See docs/design-v2.md.
interface IJobMandates {
    /// @notice The mandate `delegator` recorded for its delegation `delegationHash`, in the
    ///         shared ExecutionTerms shape (zero orderId if none):
    ///         `orderId` = mandateId; `status` = Open while active (Cancelled or Expired after);
    ///         `outcome` = VaultValue; `tokenIn` = `tokenOut` = the managed asset;
    ///         `amountIn` = the most of the asset a run may move out of the buyer's idle balance; `minAmountOut` = 0; `deadline` = the end.
    function executionTerms(address delegator, bytes32 delegationHash)
        external
        view
        returns (IJobMarket.ExecutionTerms memory);

    /// @notice Called by JobMarketEnforcer after a run passed every check, with the buyer's total
    ///         value in the asset before and after. Charges any loss to the mandate's budget and
    ///         enforces the minimum interval between runs. Must revert unless called by the
    ///         enforcer.
    function onManaged(
        address delegator,
        bytes32 delegationHash,
        uint256 valueBefore,
        uint256 valueAfter
    ) external;
}
