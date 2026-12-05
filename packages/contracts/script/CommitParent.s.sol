// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console2} from "forge-std/Script.sol";

import {EnsSepolia} from "./base/EnsSepolia.sol";
import {JobHookEnsSetup} from "./base/JobHookEnsSetup.sol";

/// @notice Step 1 of 2: commit to registering `<ENS_PARENT_LABEL>.eth` on the ENSv2 ETHRegistrar.
///
///   forge script script/CommitParent.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast
///
/// Writes the secret to deployments/sepolia/<parent>.json; RegisterParent reads it back.
/// Wait at least MIN_COMMITMENT_AGE (60 s on Sepolia) and at most 24 h before step 2.
contract CommitParent is Script, JobHookEnsSetup {
    function run() external {
        require(block.chainid == EnsSepolia.CHAIN_ID, "not Sepolia");
        EnsConfig memory cfg = _loadConfig();
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(pk);

        require(cfg.ethRegistrar.isAvailable(cfg.parentLabel), "parent name is not available");
        require(cfg.duration >= cfg.ethRegistrar.MIN_REGISTER_DURATION(), "duration too short");

        bytes32 secret = vm.envOr("ENS_COMMIT_SECRET", bytes32(0));
        if (secret == bytes32(0)) secret = keccak256(abi.encode(vm.randomUint(), deployer));
        bytes32 commitment = _commitment(cfg, deployer, secret);

        vm.startBroadcast(pk);
        cfg.ethRegistrar.commit(commitment);
        vm.stopBroadcast();

        string memory key = "commit";
        vm.serializeString(key, "parentName", cfg.parentName);
        vm.serializeAddress(key, "owner", deployer);
        vm.serializeBytes32(key, "secret", secret);
        vm.serializeBytes32(key, "commitment", commitment);
        vm.serializeUint(key, "duration", cfg.duration);
        string memory json = vm.serializeUint(key, "committedAt", block.timestamp);
        string memory path = _deploymentsPath(cfg);
        vm.writeJson(json, path);

        console2.log("Committed to", cfg.parentName);
        console2.log("  owner     ", deployer);
        console2.log("  commitment", vm.toString(commitment));
        console2.log("  saved to  ", path);
        console2.log("Wait >= 60s (and < 24h), then run script/RegisterParent.s.sol");
    }

    function _deploymentsPath(EnsConfig memory cfg) internal view returns (string memory) {
        return string.concat(vm.projectRoot(), "/deployments/sepolia/", cfg.parentName, ".json");
    }
}
