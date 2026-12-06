// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev The ENSv2 `.eth` registry views JobMarketEnforcer and SellerVerifier read.
contract MockEthRegistry {
    mapping(uint256 => address) public owners;
    mapping(bytes32 => address) public resolvers;
    mapping(bytes32 => address) public subregistries;

    function set(string memory label, address owner, address resolver, address subregistry)
        external
    {
        bytes32 h = keccak256(bytes(label));
        owners[uint256(h)] = owner;
        resolvers[h] = resolver;
        subregistries[h] = subregistry;
    }

    function getOwner(uint256 labelId) external view returns (address) {
        return owners[labelId];
    }

    function getResolver(string calldata label) external view returns (address) {
        return resolvers[keccak256(bytes(label))];
    }

    function getSubregistry(string calldata label) external view returns (address) {
        return subregistries[keccak256(bytes(label))];
    }
}

/// @dev The ENSv2 executor registry view JobHook reads: ownerOf(tokenId), which is zero for an
///      expired name or a stale token id.
contract MockExecutorRegistry {
    mapping(uint256 => address) public owners;

    function setOwner(uint256 tokenId, address owner) external {
        owners[tokenId] = owner;
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        return owners[tokenId];
    }
}
