// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Helpers for dotted ENS names: DNS wire encoding (ENSIP-10), namehash (ENSIP-1)
///         and labelhash. Inputs must already be normalized (ENSIP-15).
library EnsNameLib {
    error EmptyLabel(string name);
    error LabelTooLong(string name);

    function labelhash(string memory label) internal pure returns (bytes32) {
        return keccak256(bytes(label));
    }

    /// @dev "alice.jobhook.eth" -> 0x05alice07jobhook03eth00
    function dnsEncode(string memory name) internal pure returns (bytes memory out) {
        bytes memory b = bytes(name);
        if (b.length == 0) return hex"00";
        out = new bytes(b.length + 2);
        uint256 start;
        uint256 o;
        for (uint256 i; i <= b.length; ++i) {
            if (i == b.length || b[i] == ".") {
                uint256 len = i - start;
                if (len == 0) revert EmptyLabel(name);
                if (len > 255) revert LabelTooLong(name);
                // forge-lint: disable-next-line(unsafe-typecast)
                out[o++] = bytes1(uint8(len));
                for (uint256 j = start; j < i; ++j) {
                    out[o++] = b[j];
                }
                start = i + 1;
            }
        }
        out[o] = 0x00;
    }

    function namehash(string memory name) internal pure returns (bytes32 node) {
        bytes memory b = bytes(name);
        if (b.length == 0) return bytes32(0);
        uint256 end = b.length;
        for (uint256 i = b.length; i > 0; --i) {
            if (b[i - 1] == ".") {
                node = keccak256(abi.encodePacked(node, _hashSlice(b, i, end)));
                end = i - 1;
            }
        }
        node = keccak256(abi.encodePacked(node, _hashSlice(b, 0, end)));
    }

    function _hashSlice(bytes memory b, uint256 start, uint256 end)
        private
        pure
        returns (bytes32 h)
    {
        if (end <= start) revert EmptyLabel(string(b));
        assembly ("memory-safe") {
            h := keccak256(add(add(b, 0x20), start), sub(end, start))
        }
    }
}
