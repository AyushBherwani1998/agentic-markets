// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPermissionedRegistry, IRegistry, RegistryRolesLib} from "./interfaces/ens/IENSv2.sol";

/// @title JobHookSubnameRegistrar
/// @notice Free, first-come-first-served `<label>.<parent>` usernames on ENSv2.
///
/// The registrar holds `ROLE_REGISTRAR` on the parent's ENSv2 `UserRegistry` and mints each
/// subname as that registry's ERC-1155 token directly to `msg.sender` (the buyer's smart
/// account). Every account can claim exactly one name. Names never expire and are not
/// transferable: they identify a JobHook account, and the account keeps the roles to change
/// its resolver and subregistry.
contract JobHookSubnameRegistrar {
    uint256 public constant MIN_LABEL_LENGTH = 3;
    uint256 public constant MAX_LABEL_LENGTH = 32;

    /// @notice Token roles granted to the claimer. Omits `ROLE_CAN_TRANSFER_ADMIN` (soulbound)
    ///         and `ROLE_UNREGISTER` / `ROLE_RENEW` (names are permanent).
    uint256 public constant OWNER_ROLES = RegistryRolesLib.ROLE_SET_RESOLVER
        | RegistryRolesLib.ROLE_SET_RESOLVER_ADMIN | RegistryRolesLib.ROLE_SET_SUBREGISTRY
        | RegistryRolesLib.ROLE_SET_SUBREGISTRY_ADMIN;

    /// @notice The parent's ENSv2 registry (a `UserRegistry` proxy) where subnames are minted.
    IPermissionedRegistry public immutable REGISTRY;

    /// @notice Normalized parent name, e.g. "jobhook.eth".
    string public parentName;

    address public owner;

    mapping(bytes32 labelhash => bool) public isReserved;

    mapping(address account => string) internal _labelOf;

    event NameClaimed(
        address indexed account,
        uint256 indexed tokenId,
        string label,
        string name,
        address resolver
    );
    event ReservedSet(bytes32 indexed labelhash, string label, bool reserved);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error InvalidLabel(string label);
    error LabelUnavailable(string label);
    error AlreadyClaimed(address account, string label);
    error Unauthorized(address caller);
    error ZeroAddress();

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized(msg.sender);
        _;
    }

    constructor(IPermissionedRegistry registry, string memory parentName_, address owner_) {
        if (address(registry) == address(0) || owner_ == address(0)) revert ZeroAddress();
        REGISTRY = registry;
        parentName = parentName_;
        owner = owner_;
        emit OwnershipTransferred(address(0), owner_);
    }

    /// @notice Claim `<label>.<parent>` for `msg.sender`.
    /// @param label Lowercase `[a-z0-9-]`, 3-32 chars, no leading/trailing/double hyphen.
    /// @param resolver Resolver for the new name (usually the caller's own PermissionedResolver).
    /// @return tokenId The ERC-1155 token id minted to `msg.sender` in `REGISTRY`.
    function claim(string calldata label, address resolver) external returns (uint256 tokenId) {
        string storage existing = _labelOf[msg.sender];
        if (bytes(existing).length != 0) revert AlreadyClaimed(msg.sender, existing);
        if (!isValidLabel(label)) revert InvalidLabel(label);
        if (!_isFree(label)) revert LabelUnavailable(label);

        _labelOf[msg.sender] = label;
        // The registry's ERC-1155 mint calls onERC1155Received on msg.sender; state is already
        // written, so re-entering claim() hits AlreadyClaimed.
        tokenId = REGISTRY.register(
            label, msg.sender, IRegistry(address(0)), resolver, OWNER_ROLES, type(uint64).max
        );
        emit NameClaimed(msg.sender, tokenId, label, _fullName(label), resolver);
    }

    /// @notice True when `label` is well formed, not reserved and not registered.
    function available(string calldata label) external view returns (bool) {
        return isValidLabel(label) && _isFree(label);
    }

    /// @notice The label claimed by `account`, or "" if none.
    function labelOf(address account) external view returns (string memory) {
        return _labelOf[account];
    }

    /// @notice The full name claimed by `account` (e.g. "alice.jobhook.eth"), or "" if none.
    function nameOf(address account) external view returns (string memory) {
        string memory label = _labelOf[account];
        return bytes(label).length == 0 ? "" : _fullName(label);
    }

    /// @notice Label rules shared with the web app (`apps/web/src/lib/username.ts`).
    function isValidLabel(string calldata label) public pure returns (bool) {
        bytes calldata b = bytes(label);
        uint256 len = b.length;
        if (len < MIN_LABEL_LENGTH || len > MAX_LABEL_LENGTH) return false;
        if (b[0] == "-" || b[len - 1] == "-") return false;
        for (uint256 i; i < len; ++i) {
            bytes1 c = b[i];
            bool ok = (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "-";
            if (!ok) return false;
            if (c == "-" && b[i - 1] == "-") return false;
        }
        return true;
    }

    function setReserved(string[] calldata labels, bool reserved) external onlyOwner {
        for (uint256 i; i < labels.length; ++i) {
            bytes32 lh = keccak256(bytes(labels[i]));
            isReserved[lh] = reserved;
            emit ReservedSet(lh, labels[i], reserved);
        }
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    function _isFree(string calldata label) internal view returns (bool) {
        bytes32 lh = keccak256(bytes(label));
        return !isReserved[lh]
            && REGISTRY.getStatus(uint256(lh)) == IPermissionedRegistry.Status.AVAILABLE;
    }

    function _fullName(string memory label) internal view returns (string memory) {
        return string.concat(label, ".", parentName);
    }
}
