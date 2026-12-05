// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev ERC-8004 IdentityRegistry (erc-8004/erc-8004-contracts v2.0.0): the views JobMarket uses.
///      Sepolia: 0x8004A818BFB912233c491871b3d84c89A494BD9e.
interface IIdentityRegistry {
    function isAuthorizedOrOwner(address spender, uint256 agentId) external view returns (bool);
    function ownerOf(uint256 agentId) external view returns (address);
}
