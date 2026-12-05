// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";

import {JobHookSubnameRegistrar} from "../src/JobHookSubnameRegistrar.sol";
import {IUserRegistry, RegistryRolesLib} from "../src/interfaces/ens/IENSv2.sol";
import {EnsNameLib} from "../src/libraries/EnsNameLib.sol";
import {EnsSepolia} from "./base/EnsSepolia.sol";
import {JobHookEnsSetup} from "./base/JobHookEnsSetup.sol";

/// @notice Step 2 of 2: register `<parent>.eth` and set up JobHook usernames on ENSv2.
///
///   forge script script/RegisterParent.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast
///
/// 1. mint + approve MockUSDC, ETHRegistrar.register (reveal of CommitParent)
/// 2. deploy the parent's UserRegistry via VerifiableFactory
/// 3. ETHRegistry.setSubregistry(parent -> UserRegistry), UserRegistry.setParent(ETHRegistry, label)
/// 4. deploy JobHookSubnameRegistrar, grant it ROLE_REGISTRAR, reserve system labels
///
/// Re-runnable: finished steps are skipped. Writes deployments/sepolia/<parent>.json.
contract RegisterParent is Script, JobHookEnsSetup {
    struct Commit {
        bytes32 secret;
        bytes32 commitment;
        uint256 committedAt;
    }

    string internal constant KEY = "deployment";

    function run() external {
        require(block.chainid == EnsSepolia.CHAIN_ID, "not Sepolia");
        EnsConfig memory cfg = _loadConfig();
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);
        string memory path =
            string.concat(vm.projectRoot(), "/deployments/sepolia/", cfg.parentName, ".json");
        string memory saved = vm.exists(path) ? vm.readFile(path) : "{}";

        address currentOwner = _parentOwner(cfg);
        bool needsRegister = currentOwner == address(0);
        require(needsRegister || currentOwner == deployer, "parent is owned by another account");

        Commit memory c = _readCommit(saved);
        if (needsRegister) _checkCommit(cfg, deployer, c);

        address savedRegistrar = vm.keyExistsJson(saved, ".subnameRegistrar")
            ? vm.parseJsonAddress(saved, ".subnameRegistrar")
            : address(0);

        vm.startBroadcast(pk);
        if (needsRegister) _registerParent(cfg, deployer, c.secret);
        IUserRegistry registry = _deployUserRegistry(cfg, deployer);
        _wireUserRegistry(cfg, registry);
        JobHookSubnameRegistrar registrar = _reusableRegistrar(savedRegistrar, registry);
        if (address(registrar) == address(0)) {
            registrar = _deployRegistrar(cfg, registry, deployer);
        }
        vm.stopBroadcast();

        _serializeParent(cfg, deployer, c);
        vm.serializeAddress(KEY, "userRegistry", address(registry));
        string memory json = vm.serializeAddress(KEY, "subnameRegistrar", address(registrar));
        vm.writeJson(json, path);
        _logSummary(cfg, deployer, address(registry), address(registrar), path);
    }

    function _readCommit(string memory saved) internal view returns (Commit memory c) {
        if (!vm.keyExistsJson(saved, ".secret")) return c;
        c.secret = vm.parseJsonBytes32(saved, ".secret");
        c.commitment = vm.parseJsonBytes32(saved, ".commitment");
        c.committedAt = vm.parseJsonUint(saved, ".committedAt");
    }

    function _checkCommit(EnsConfig memory cfg, address deployer, Commit memory c) internal view {
        require(c.secret != bytes32(0), "no commitment found: run CommitParent first");
        require(
            _commitment(cfg, deployer, c.secret) == c.commitment,
            "commitment mismatch (config changed since CommitParent?)"
        );
        uint64 at = cfg.ethRegistrar.commitmentAt(c.commitment);
        require(at != 0, "commitment not on chain (expired or never sent)");
        require(
            block.timestamp >= at + cfg.ethRegistrar.MIN_COMMITMENT_AGE(),
            "commitment too new: wait 60s"
        );
        require(
            block.timestamp < at + cfg.ethRegistrar.MAX_COMMITMENT_AGE(),
            "commitment expired: run CommitParent again"
        );
    }

    function _serializeParent(EnsConfig memory cfg, address deployer, Commit memory c) internal {
        uint256 parentId = uint256(EnsNameLib.labelhash(cfg.parentLabel));
        vm.serializeUint(KEY, "chainId", block.chainid);
        vm.serializeString(KEY, "parentName", cfg.parentName);
        vm.serializeAddress(KEY, "owner", deployer);
        vm.serializeBytes32(KEY, "secret", c.secret);
        vm.serializeBytes32(KEY, "commitment", c.commitment);
        vm.serializeUint(KEY, "committedAt", c.committedAt);
        vm.serializeUint(KEY, "duration", cfg.duration);
        vm.serializeUint(KEY, "parentTokenId", cfg.ethRegistry.getTokenId(parentId));
        vm.serializeUint(KEY, "parentExpiry", cfg.ethRegistry.getExpiry(parentId));
        vm.serializeAddress(KEY, "ethRegistry", address(cfg.ethRegistry));
        vm.serializeAddress(KEY, "ethRegistrar", address(cfg.ethRegistrar));
        vm.serializeAddress(KEY, "verifiableFactory", address(cfg.verifiableFactory));
        vm.serializeAddress(KEY, "userRegistryImpl", cfg.userRegistryImpl);
        vm.serializeUint(KEY, "userRegistryVersion", cfg.registryVersion);
        vm.serializeAddress(KEY, "permissionedResolverImpl", EnsSepolia.PERMISSIONED_RESOLVER_IMPL);
        vm.serializeAddress(KEY, "reverseRegistrar", EnsSepolia.REVERSE_REGISTRAR);
        vm.serializeAddress(KEY, "universalResolver", EnsSepolia.UNIVERSAL_RESOLVER);
    }

    function _logSummary(
        EnsConfig memory cfg,
        address deployer,
        address registry,
        address registrar,
        string memory path
    ) internal pure {
        console2.log("Parent           ", cfg.parentName);
        console2.log("Owner            ", deployer);
        console2.log("UserRegistry     ", registry);
        console2.log("SubnameRegistrar ", registrar);
        console2.log("Saved to         ", path);
        console2.log("");
        console2.log("Set these in apps/web/.env.local and Vercel:");
        console2.log(string.concat("  NEXT_PUBLIC_ENS_PARENT_NAME=", cfg.parentName));
        console2.log(string.concat("  NEXT_PUBLIC_ENS_SUBNAME_REGISTRAR=", vm.toString(registrar)));
        console2.log(string.concat("  NEXT_PUBLIC_ENS_USER_REGISTRY=", vm.toString(registry)));
    }

    function _reusableRegistrar(address saved, IUserRegistry registry)
        internal
        view
        returns (JobHookSubnameRegistrar)
    {
        if (saved == address(0) || saved.code.length == 0) {
            return JobHookSubnameRegistrar(address(0));
        }
        JobHookSubnameRegistrar r = JobHookSubnameRegistrar(saved);
        if (
            address(r.REGISTRY()) != address(registry)
                || !registry.hasRootRoles(RegistryRolesLib.ROLE_REGISTRAR, saved)
        ) return JobHookSubnameRegistrar(address(0));
        return r;
    }
}
