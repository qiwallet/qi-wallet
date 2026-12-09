// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";

import {QuantumVault} from "../src/quantum/QuantumVault.sol";

/// @notice Deploys QuantumVault with the beta cap and the classical exit delay read from the
/// environment: `MAX_VAULT_BALANCE` in wei (default 0.05 ether) and `EXIT_DELAY` in seconds
/// (default 7 days). Chain 4663 also needs `ALLOW_MAINNET=true`, because a mainnet deployment
/// requires an external audit and the owner's explicit approval first.
contract DeployQuantumVault is Script {
    uint256 internal constant MAINNET = 4663;

    function run() external returns (QuantumVault vault) {
        uint256 maxVaultBalance = vm.envOr("MAX_VAULT_BALANCE", uint256(0.05 ether));
        uint256 exitDelay = vm.envOr("EXIT_DELAY", uint256(7 days));
        require(
            block.chainid != MAINNET || vm.envOr("ALLOW_MAINNET", false), "mainnet needs ALLOW_MAINNET=true"
        );

        vm.startBroadcast();
        vault = new QuantumVault(maxVaultBalance, exitDelay);
        vm.stopBroadcast();

        console2.log("QuantumVault", address(vault));
        console2.log("chain id", block.chainid);
        console2.log("max vault balance (wei)", maxVaultBalance);
        console2.log("exit delay (s)", exitDelay);
    }
}
