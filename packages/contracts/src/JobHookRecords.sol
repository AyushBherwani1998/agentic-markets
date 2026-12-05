// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

import {IPermissionedResolver} from "./interfaces/ens/IENSv2.sol";

/// @title JobHookRecords
/// @notice The stable writer of `jobhook.*` score records on seller resolvers.
///
/// Every seller's main resolver grants this contract root `ROLE_SET_TEXT` and
/// `ROLE_SET_TEXT_ADMIN` when it is deployed, and grants the seller no text role at all. Only the
/// current JobMarket can write through it, and only keys under `jobhook.`, so a seller can't
/// plant or edit its own score. Seller resolvers fix this contract's address at deployment;
/// keeping it separate from JobMarket lets the market be redeployed without re-onboarding every
/// seller (see docs/design.md, section 5.1).
///
/// The owner chooses which market may write. It can renounce that power once the market is final.
contract JobHookRecords is Ownable2Step {
    bytes8 internal constant PREFIX = "jobhook.";

    /// @notice The only account allowed to write records.
    address public market;

    event MarketSet(address indexed market);
    event RecordWritten(address indexed resolver, bytes name, string key, string value);

    error NotMarket(address caller);
    error NotJobHookKey(string key);
    error LengthMismatch();

    constructor(address owner_) Ownable(owner_) {}

    /// @notice Points the writer at a (new) JobMarket. Zero disables all writes.
    function setMarket(address market_) external onlyOwner {
        market = market_;
        emit MarketSet(market_);
    }

    /// @notice Writes `jobhook.*` text records for one name on a seller's resolver.
    /// @param resolver The seller's main resolver (a PermissionedResolver proxy).
    /// @param name The DNS-encoded name, e.g. `\x0ctrader-agent\x03eth\x00`.
    function writeRecords(
        address resolver,
        bytes calldata name,
        string[] calldata keys,
        string[] calldata values
    ) external {
        if (msg.sender != market || market == address(0)) {
            revert NotMarket(msg.sender);
        }
        if (keys.length != values.length) revert LengthMismatch();
        for (uint256 i; i < keys.length; ++i) {
            if (!isJobHookKey(keys[i])) revert NotJobHookKey(keys[i]);
            IPermissionedResolver(resolver).setText(name, keys[i], values[i]);
            emit RecordWritten(resolver, name, keys[i], values[i]);
        }
    }

    /// @notice True for keys this contract may write: `jobhook.` followed by at least one byte.
    function isJobHookKey(string calldata key) public pure returns (bool) {
        bytes calldata k = bytes(key);
        return k.length > PREFIX.length && bytes8(k[:8]) == PREFIX;
    }
}
