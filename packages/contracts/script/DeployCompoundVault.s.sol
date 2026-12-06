// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Script, console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {CompoundUSDCVault, IComet} from "../src/CompoundUSDCVault.sol";
import {JobHookSepolia} from "./base/JobHookSepolia.sol";

/// @notice Deploys CompoundUSDCVault over Compound III's Sepolia cUSDCv3 market (Circle USDC) and
///         writes its address to deployments/sepolia/compound-usdc-vault.json.
///
///   forge script script/DeployCompoundVault.s.sol --rpc-url $SEPOLIA_RPC_URL                 # dry run
///   forge script script/DeployCompoundVault.s.sol --rpc-url $SEPOLIA_RPC_URL --broadcast --skip-simulation --slow
///
/// Env: DEPLOYER_PRIVATE_KEY; optional COMPOUND_COMET (default cUSDCv3).
contract DeployCompoundVault is Script {
    function run() external returns (CompoundUSDCVault vault) {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        IComet comet = IComet(vm.envOr("COMPOUND_COMET", JobHookSepolia.COMPOUND_USDC_COMET));
        require(comet.baseToken() == JobHookSepolia.USDC, "market's base token isn't Circle USDC");

        vm.startBroadcast(pk);
        vault = new CompoundUSDCVault(comet, "JobHook Compound USDC (testnet)", "jhcUSDC");
        vm.stopBroadcast();

        console2.log("CompoundUSDCVault:", address(vault));
        console2.log("apyBps now:       ", vault.apyBps());

        string memory k = "compound-usdc-vault";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "comet", address(comet));
        string memory json = vm.serializeAddress(k, "CompoundUSDCVault", address(vault));
        bool broadcast = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast);
        vm.writeJson(
            json,
            string.concat(
                vm.projectRoot(),
                broadcast
                    ? "/deployments/sepolia/compound-usdc-vault.json"
                    : "/deployments/sepolia/compound-usdc-vault.dry-run.json"
            )
        );
    }
}
