// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CommonBase} from "forge-std/Base.sol";

import {JobHookSubnameRegistrar} from "../../src/JobHookSubnameRegistrar.sol";
import {
    Grant,
    IETHRegistrar,
    IMockERC20,
    IPermissionedRegistry,
    IRegistry,
    IUserRegistry,
    IVerifiableFactory,
    RegistryRolesLib
} from "../../src/interfaces/ens/IENSv2.sol";
import {EnsNameLib} from "../../src/libraries/EnsNameLib.sol";
import {EnsSepolia} from "./EnsSepolia.sol";

/// @notice Parent-name setup shared by the deploy scripts and the Sepolia fork test.
///         Every call here is sent by whoever is broadcasting / pranking (the parent owner).
abstract contract JobHookEnsSetup is CommonBase {
    struct EnsConfig {
        string parentLabel;
        string parentName;
        IETHRegistrar ethRegistrar;
        IPermissionedRegistry ethRegistry;
        IVerifiableFactory verifiableFactory;
        address userRegistryImpl;
        IMockERC20 paymentToken;
        uint64 duration;
        uint256 registryVersion;
    }

    /// @notice Root roles the parent owner keeps on jobhook.eth's UserRegistry. Enough to
    ///         grant/revoke the registrar, set the canonical parent, set the metadata URI and
    ///         upgrade. No unregister/resolver/subregistry root roles, so the owner can't take or
    ///         repoint users' names through the registry's API.
    /// @dev Trust assumption: `ROLE_UPGRADE` lets the owner swap the UserRegistry implementation,
    ///      which could rewrite any name. Kept so registry bugs can be fixed during the hackathon.
    ///      A registry that must be immutable (e.g. a seller's executor registry) should be
    ///      deployed with `_deployUserRegistry(cfg, admin, roles)` and roles that exclude
    ///      `ROLE_UPGRADE` and `ROLE_UPGRADE_ADMIN`.
    uint256 internal constant REGISTRY_ADMIN_ROLES = RegistryRolesLib.ROLE_REGISTRAR_ADMIN
        | RegistryRolesLib.ROLE_SET_PARENT | RegistryRolesLib.ROLE_SET_PARENT_ADMIN
        | RegistryRolesLib.ROLE_SET_URI | RegistryRolesLib.ROLE_SET_URI_ADMIN
        | RegistryRolesLib.ROLE_UPGRADE | RegistryRolesLib.ROLE_UPGRADE_ADMIN;

    function _loadConfig() internal view returns (EnsConfig memory cfg) {
        cfg.parentLabel = vm.envOr("ENS_PARENT_LABEL", string("jobhook"));
        cfg.parentName = string.concat(cfg.parentLabel, ".eth");
        cfg.ethRegistrar = IETHRegistrar(vm.envOr("ENS_ETH_REGISTRAR", EnsSepolia.ETH_REGISTRAR));
        cfg.ethRegistry =
            IPermissionedRegistry(vm.envOr("ENS_ETH_REGISTRY", EnsSepolia.ETH_REGISTRY));
        cfg.verifiableFactory =
            IVerifiableFactory(vm.envOr("ENS_VERIFIABLE_FACTORY", EnsSepolia.VERIFIABLE_FACTORY));
        cfg.userRegistryImpl = vm.envOr("ENS_USER_REGISTRY_IMPL", EnsSepolia.USER_REGISTRY_IMPL);
        cfg.paymentToken = IMockERC20(vm.envOr("ENS_PAYMENT_TOKEN", EnsSepolia.MOCK_USDC));
        cfg.duration = uint64(vm.envOr("ENS_PARENT_DURATION", uint256(365 days)));
        cfg.registryVersion = vm.envOr("ENS_USER_REGISTRY_VERSION", uint256(0));
    }

    function _commitment(EnsConfig memory cfg, address owner, bytes32 secret)
        internal
        pure
        returns (bytes32)
    {
        return cfg.ethRegistrar
            .makeCommitment(
                cfg.parentLabel,
                owner,
                secret,
                IRegistry(address(0)),
                address(0),
                cfg.duration,
                bytes32(0)
            );
    }

    /// @dev Same salt scheme as contracts-v2 `computeUserRegistrySalt` (script/setup.ts).
    function _userRegistrySalt(EnsConfig memory cfg) internal pure returns (uint256) {
        return uint256(
            keccak256(
                abi.encode(
                    keccak256("UserRegistry"),
                    EnsNameLib.namehash(cfg.parentName),
                    cfg.registryVersion
                )
            )
        );
    }

    function _predictUserRegistry(EnsConfig memory cfg, address deployer)
        internal
        view
        returns (address)
    {
        return cfg.verifiableFactory.predictProxyAddress(deployer, _userRegistrySalt(cfg));
    }

    function _parentOwner(EnsConfig memory cfg) internal view returns (address) {
        return cfg.ethRegistry.getOwner(uint256(EnsNameLib.labelhash(cfg.parentLabel)));
    }

    /// @notice Reveal step: pay in the ERC-20 test token and register `<parentLabel>.eth`.
    function _registerParent(EnsConfig memory cfg, address owner, bytes32 secret)
        internal
        returns (uint256 tokenId)
    {
        (uint256 base, uint256 premium) = cfg.ethRegistrar
            .getRegisterPrice(cfg.parentLabel, cfg.duration, address(cfg.paymentToken));
        uint256 price = base + premium;
        if (cfg.paymentToken.balanceOf(owner) < price) {
            cfg.paymentToken.mint(owner, price);
        }
        if (cfg.paymentToken.allowance(owner, address(cfg.ethRegistrar)) < price) {
            cfg.paymentToken.approve(address(cfg.ethRegistrar), price);
        }
        tokenId = cfg.ethRegistrar
            .register(
                cfg.parentLabel,
                owner,
                secret,
                IRegistry(address(0)),
                address(0),
                cfg.duration,
                address(cfg.paymentToken),
                bytes32(0)
            );
    }

    /// @notice Deploy the parent's UserRegistry proxy through VerifiableFactory (idempotent),
    ///         with `REGISTRY_ADMIN_ROLES` for `admin`.
    function _deployUserRegistry(EnsConfig memory cfg, address admin)
        internal
        returns (IUserRegistry registry)
    {
        return _deployUserRegistry(cfg, admin, REGISTRY_ADMIN_ROLES);
    }

    /// @notice Deploy the parent's UserRegistry proxy through VerifiableFactory (idempotent),
    ///         granting `adminRoles` on the registry root to `admin`. Root roles are fixed at
    ///         initialization unless `admin` also holds the matching `*_ADMIN` roles.
    function _deployUserRegistry(EnsConfig memory cfg, address admin, uint256 adminRoles)
        internal
        returns (IUserRegistry registry)
    {
        address predicted = _predictUserRegistry(cfg, admin);
        if (predicted.code.length != 0) return IUserRegistry(predicted);
        Grant[] memory grants = new Grant[](1);
        grants[0] = Grant({account: admin, roleBitmap: adminRoles});
        registry = IUserRegistry(
            cfg.verifiableFactory
                .deployProxy(
                    cfg.userRegistryImpl,
                    _userRegistrySalt(cfg),
                    abi.encodeCall(IUserRegistry.initialize, (grants))
                )
        );
        require(address(registry) == predicted, "UserRegistry address mismatch");
    }

    /// @notice Point `<parent>.eth` at the UserRegistry and set the registry's canonical parent.
    function _wireUserRegistry(EnsConfig memory cfg, IUserRegistry registry) internal {
        if (address(cfg.ethRegistry.getSubregistry(cfg.parentLabel)) != address(registry)) {
            cfg.ethRegistry
                .setSubregistry(
                    uint256(EnsNameLib.labelhash(cfg.parentLabel)), IRegistry(address(registry))
                );
        }
        (IRegistry parent, string memory label) = registry.getParent();
        if (
            address(parent) != address(cfg.ethRegistry)
                || keccak256(bytes(label)) != keccak256(bytes(cfg.parentLabel))
        ) {
            registry.setParent(IRegistry(address(cfg.ethRegistry)), cfg.parentLabel);
        }
    }

    function _deployRegistrar(EnsConfig memory cfg, IUserRegistry registry, address owner)
        internal
        returns (JobHookSubnameRegistrar registrar)
    {
        registrar = new JobHookSubnameRegistrar(registry, cfg.parentName, owner);
        // Reserve first: these are separate transactions when broadcast, and names are permanent
        // and soulbound, so a reserved label claimed in between could never be taken back.
        // Requires the broadcaster to be `owner`.
        registrar.setReserved(_defaultReserved(), true);
        registry.grantRootRoles(RegistryRolesLib.ROLE_REGISTRAR, address(registrar));
    }

    /// @dev Mirrors the brand/system names the web app used to hard-code.
    function _defaultReserved() internal pure returns (string[] memory r) {
        r = new string[](14);
        r[0] = "admin";
        r[1] = "root";
        r[2] = "support";
        r[3] = "jobhook";
        r[4] = "market";
        r[5] = "trader-agent";
        r[6] = "validator";
        r[7] = "keeper";
        r[8] = "ens";
        r[9] = "eth";
        r[10] = "uniswap";
        r[11] = "metamask";
        r[12] = "privy";
        r[13] = "www";
    }
}
