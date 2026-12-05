// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Minimal MetaMask Delegation Framework v1.3.0 interface (what @metamask/smart-accounts-kit 2.0.0
// targets). Checked against @metamask/delegation-abis 2.0.0. The framework is deployed on
// Sepolia at 0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3; we don't vendor it.

/// @dev delegation-framework src/utils/Types.sol
struct Caveat {
    address enforcer;
    bytes terms;
    bytes args;
}

/// @dev delegation-framework src/utils/Types.sol. `authority` is ROOT_AUTHORITY for a root
///      delegation, otherwise the hash of the parent delegation.
struct Delegation {
    address delegate;
    address delegator;
    bytes32 authority;
    Caveat[] caveats;
    uint256 salt;
    bytes signature;
}

interface IDelegationManager {
    /// @notice Redeems delegation chains. Each permission context is `abi.encode(Delegation[])`,
    ///         leaf first; `msg.sender` must be the leaf's delegate. Modes are ERC-7579 mode
    ///         codes; `bytes32(0)` is a single call with the default exec type, whose execution
    ///         data is `abi.encodePacked(target, value, callData)`.
    function redeemDelegations(
        bytes[] calldata permissionContexts,
        bytes32[] calldata modes,
        bytes[] calldata executionCallDatas
    ) external;

    /// @notice EIP-712 struct hash of a delegation (the signature is excluded).
    function getDelegationHash(Delegation calldata delegation) external pure returns (bytes32);

    function getDomainHash() external view returns (bytes32);

    function disabledDelegations(bytes32 delegationHash) external view returns (bool);

    function ROOT_AUTHORITY() external view returns (bytes32);
}
