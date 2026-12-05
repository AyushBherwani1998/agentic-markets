// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @notice ENSIP-25 agent-registration record keys: `agent-registration[<registry>][<agentId>]`,
///         where `<registry>` is the ERC-7930 interoperable address of the ERC-8004
///         IdentityRegistry as lowercase 0x-hex, and `<agentId>` is decimal. Matches the seller
///         SDK (`packages/seller-sdk/src/ens.ts`).
library AgentRegistrationLib {
    bytes16 private constant HEX = "0123456789abcdef";

    /// @dev ERC-7930 v1 for an EVM address: version 0x0001, chain type 0x0000 (eip155),
    ///      chain reference length + minimal big-endian chain id, address length 0x14, address.
    function erc7930(uint256 chainId, address account) internal pure returns (bytes memory) {
        uint256 len;
        for (uint256 c = chainId; c != 0; c >>= 8) {
            ++len;
        }
        bytes memory ref = new bytes(len);
        uint256 v = chainId;
        for (uint256 i = len; i > 0; --i) {
            // forge-lint: disable-next-line(unsafe-typecast)
            ref[i - 1] = bytes1(uint8(v));
            v >>= 8;
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        return abi.encodePacked(hex"00010000", uint8(len), ref, uint8(20), account);
    }

    function toHex(bytes memory data) internal pure returns (string memory) {
        bytes memory out = new bytes(2 + data.length * 2);
        out[0] = "0";
        out[1] = "x";
        for (uint256 i; i < data.length; ++i) {
            out[2 + i * 2] = HEX[uint8(data[i]) >> 4];
            out[3 + i * 2] = HEX[uint8(data[i]) & 0x0f];
        }
        return string(out);
    }

    function key(uint256 chainId, address identityRegistry, uint256 agentId)
        internal
        pure
        returns (string memory)
    {
        return string.concat(
            "agent-registration[",
            toHex(erc7930(chainId, identityRegistry)),
            "][",
            Strings.toString(agentId),
            "]"
        );
    }
}
