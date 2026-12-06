// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";

/// @title AgentToken
/// @notice A seller agent's own token. Fixed supply, minted once to AgentTokens at launch; no
///         owner, no mint, no transfer restrictions. JobHook burns part of every revenue buy.
contract AgentToken is ERC20, ERC20Burnable {
    /// @notice The agent's ERC-8004 agentId.
    uint256 public immutable AGENT_ID;

    constructor(
        string memory name_,
        string memory symbol_,
        uint256 agentId,
        uint256 supply,
        address to
    ) ERC20(name_, symbol_) {
        AGENT_ID = agentId;
        _mint(to, supply);
    }
}
