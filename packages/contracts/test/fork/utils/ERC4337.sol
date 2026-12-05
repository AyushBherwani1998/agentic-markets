// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev eth-infinitism account-abstraction v0.7 (EntryPoint 0x0000000071727De22E5E9d8BAf0edAc6f37da032)
struct PackedUserOperation {
    address sender;
    uint256 nonce;
    bytes initCode;
    bytes callData;
    bytes32 accountGasLimits;
    uint256 preVerificationGas;
    bytes32 gasFees;
    bytes paymasterAndData;
    bytes signature;
}

interface IEntryPoint {
    event UserOperationEvent(
        bytes32 indexed userOpHash,
        address indexed sender,
        address indexed paymaster,
        uint256 nonce,
        bool success,
        uint256 actualGasCost,
        uint256 actualGasUsed
    );

    event UserOperationRevertReason(
        bytes32 indexed userOpHash, address indexed sender, uint256 nonce, bytes revertReason
    );

    function handleOps(PackedUserOperation[] calldata ops, address payable beneficiary) external;
    function getNonce(address sender, uint192 key) external view returns (uint256 nonce);
}

/// @dev MetaMask delegation-framework v1.3.0 HybridDeleGator (subset)
interface IHybridDeleGator {
    function owner() external view returns (address);
    function getPackedUserOperationTypedDataHash(PackedUserOperation calldata userOp)
        external
        view
        returns (bytes32);
}
