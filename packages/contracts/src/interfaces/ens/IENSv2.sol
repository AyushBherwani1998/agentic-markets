// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Minimal ENSv2 interfaces, copied from ensdomains/contracts-v2 at tag v1.0.1
// (contracts/src/**). Only the functions JobHook calls are declared; the full
// contracts are already deployed on Sepolia, so we don't compile them here.

/// @dev contracts/src/registry/interfaces/IRegistry.sol
interface IRegistry {
    function getSubregistry(string calldata label) external view returns (IRegistry);
    function getResolver(string calldata label) external view returns (address);
    function getParent() external view returns (IRegistry parent, string memory label);
}

/// @dev contracts/src/access-control/interfaces/IEACGrantInitializable.sol
struct Grant {
    address account;
    uint256 roleBitmap;
}

/// @dev contracts/src/registry/interfaces/IPermissionedRegistry.sol (+ IStandardRegistry,
///      IEnhancedAccessControl and ERC1155 views used by JobHook).
interface IPermissionedRegistry is IRegistry {
    enum Status {
        AVAILABLE,
        RESERVED,
        REGISTERED
    }

    struct State {
        Status status;
        uint64 expiry;
        address latestOwner;
        uint256 tokenId;
        uint256 resource;
    }

    function register(
        string calldata label,
        address owner,
        IRegistry registry,
        address resolver,
        uint256 roleBitmap,
        uint64 expiry
    ) external returns (uint256 tokenId);

    function setSubregistry(uint256 anyId, IRegistry registry) external;
    function setResolver(uint256 anyId, address resolver) external;
    function setParent(IRegistry parent, string calldata label) external;

    function getStatus(uint256 anyId) external view returns (Status);
    function getState(uint256 anyId) external view returns (State memory);
    function getOwner(uint256 anyId) external view returns (address);
    function getTokenId(uint256 anyId) external view returns (uint256);
    function getExpiry(uint256 anyId) external view returns (uint64);
    function ownerOf(uint256 tokenId) external view returns (address);
    function balanceOf(address account, uint256 tokenId) external view returns (uint256);

    function unregister(uint256 anyId) external;
    function grantRoles(uint256 anyId, uint256 roleBitmap, address account) external returns (bool);
    function grantRootRoles(uint256 roleBitmap, address account) external returns (bool);
    function hasRootRoles(uint256 roleBitmap, address account) external view returns (bool);
    function roles(uint256 anyId, address account) external view returns (uint256);
}

/// @dev contracts/src/registry/UserRegistry.sol (IEACGrantInitializable)
interface IUserRegistry is IPermissionedRegistry {
    function initialize(Grant[] calldata grants) external;
}

/// @dev contracts/src/registry/libraries/RegistryRolesLib.sol
library RegistryRolesLib {
    uint256 internal constant ROLE_REGISTRAR = 1 << 0;
    uint256 internal constant ROLE_REGISTRAR_ADMIN = ROLE_REGISTRAR << 128;
    uint256 internal constant ROLE_REGISTER_RESERVED = 1 << 4;
    uint256 internal constant ROLE_REGISTER_RESERVED_ADMIN = ROLE_REGISTER_RESERVED << 128;
    uint256 internal constant ROLE_SET_PARENT = 1 << 8;
    uint256 internal constant ROLE_SET_PARENT_ADMIN = ROLE_SET_PARENT << 128;
    uint256 internal constant ROLE_UNREGISTER = 1 << 12;
    uint256 internal constant ROLE_UNREGISTER_ADMIN = ROLE_UNREGISTER << 128;
    uint256 internal constant ROLE_RENEW = 1 << 16;
    uint256 internal constant ROLE_RENEW_ADMIN = ROLE_RENEW << 128;
    uint256 internal constant ROLE_SET_SUBREGISTRY = 1 << 20;
    uint256 internal constant ROLE_SET_SUBREGISTRY_ADMIN = ROLE_SET_SUBREGISTRY << 128;
    uint256 internal constant ROLE_SET_RESOLVER = 1 << 24;
    uint256 internal constant ROLE_SET_RESOLVER_ADMIN = ROLE_SET_RESOLVER << 128;
    uint256 internal constant ROLE_CAN_TRANSFER = 1 << 28;
    uint256 internal constant ROLE_CAN_TRANSFER_ADMIN = ROLE_CAN_TRANSFER << 128;
    uint256 internal constant ROLE_SET_URI = 1 << 36;
    uint256 internal constant ROLE_SET_URI_ADMIN = ROLE_SET_URI << 128;
    uint256 internal constant ROLE_UPGRADE = 1 << 124;
    uint256 internal constant ROLE_UPGRADE_ADMIN = ROLE_UPGRADE << 128;
}

/// @dev contracts/src/access-control/libraries/EACBaseRolesLib.sol
library EACBaseRolesLib {
    uint256 internal constant ALL_ROLES =
        0x1111111111111111111111111111111111111111111111111111111111111111;
}

/// @dev contracts/src/registrar/interfaces/IETHRegistrar.sol
interface IETHRegistrar {
    function commit(bytes32 commitment) external;

    function register(
        string calldata label,
        address owner,
        bytes32 secret,
        IRegistry subregistry,
        address resolver,
        uint64 duration,
        address paymentToken,
        bytes32 referrer
    ) external returns (uint256 tokenId);

    function commitmentAt(bytes32 commitment) external view returns (uint64);

    function getRegisterPrice(string calldata label, uint64 duration, address paymentToken)
        external
        view
        returns (uint256 base, uint256 premium);

    function isAvailable(string calldata label) external view returns (bool);

    function makeCommitment(
        string calldata label,
        address owner,
        bytes32 secret,
        IRegistry subregistry,
        address resolver,
        uint64 duration,
        bytes32 referrer
    ) external pure returns (bytes32);

    function MIN_COMMITMENT_AGE() external view returns (uint64);
    function MAX_COMMITMENT_AGE() external view returns (uint64);
    function MIN_REGISTER_DURATION() external view returns (uint64);
}

/// @dev ensdomains/verifiable-factory src/VerifiableFactory.sol (submodule of contracts-v2 v1.0.1)
interface IVerifiableFactory {
    function deployProxy(address implementation, uint256 salt, bytes calldata data)
        external
        returns (address proxy);
    function predictProxyAddress(address deployer, uint256 salt) external view returns (address);
    function verifyContract(address proxy) external view returns (address implementation);
}

/// @dev contracts/src/resolver/PermissionedResolver.sol (IPermissionedResolverInitializable + setters)
interface IPermissionedResolver {
    function initialize(Grant[] calldata grants, bytes[] calldata calls) external;
    function setAddress(bytes calldata name, uint256 coinType, bytes calldata addressBytes) external;
    function setText(bytes calldata name, string calldata key, string calldata value) external;
    function hasRootRoles(uint256 roleBitmap, address account) external view returns (bool);
    /// @dev ENSIP-10 `resolve`: the only read path. `data` is a resolver call such as
    ///      `text(node, key)`; the PermissionedResolver has no direct `text`/`addr` getters.
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory);
}

/// @dev The record getters a resolver answers through `resolve` (ENSIP-10 calldata).
interface IRecordReads {
    function addr(bytes32 node) external view returns (address payable);
    function addr(bytes32 node, uint256 coinType) external view returns (bytes memory);
    function text(bytes32 node, string calldata key) external view returns (string memory);
}

/// @dev contracts/src/resolver/libraries/PermissionedResolverLib.sol (role bits; each admin role
///      sits 128 bits higher).
library ResolverRolesLib {
    uint256 internal constant ROLE_SET_ADDRESS = 1 << 0;
    uint256 internal constant ROLE_SET_TEXT = 1 << 4;
    uint256 internal constant ROLE_SET_TEXT_ADMIN = ROLE_SET_TEXT << 128;
    uint256 internal constant ROLE_LINK = 1 << 28;
    uint256 internal constant ROLE_LINK_ADMIN = ROLE_LINK << 128;
    uint256 internal constant ROLE_UPGRADE = 1 << 124;
    uint256 internal constant ROLE_UPGRADE_ADMIN = ROLE_UPGRADE << 128;
}

/// @dev ens-contracts UniversalResolver (as implemented by UniversalResolverV2 in contracts-v2 v1.0.1)
interface IUniversalResolver {
    function resolve(bytes calldata name, bytes calldata data)
        external
        view
        returns (bytes memory result, address resolver);

    function reverse(bytes calldata lookupAddress, uint256 coinType)
        external
        view
        returns (string memory primary, address resolver, address reverseResolver);

    function findResolver(bytes calldata name)
        external
        view
        returns (address resolver, bytes32 node, uint256 offset);
}

/// @dev ens-contracts reverseRegistrar/ReverseRegistrar.sol (v1, owns addr.reverse; still the
///      primary-name write path for coinType 60 on ENSv2 Sepolia).
interface IReverseRegistrar {
    function setName(string calldata name) external returns (bytes32 node);
    function node(address addr) external pure returns (bytes32);
    function defaultResolver() external view returns (address);
}

/// @dev contracts-v2 test token (MockUSDC / MockDAI): permissionless mint.
interface IMockERC20 {
    function mint(address to, uint256 amount) external;
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function decimals() external view returns (uint8);
}
