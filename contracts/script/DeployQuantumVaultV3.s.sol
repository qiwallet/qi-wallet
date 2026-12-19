// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Script, console2} from "forge-std/Script.sol";

import {QuantumVaultV3} from "../src/quantum/QuantumVaultV3.sol";
import {LeanSphincs} from "../src/quantum/leansphincs/LeanSphincs.sol";

/// @notice Deploys the leanSPHINCS reference verifier (once per chain, at the same address on every
/// chain, through the standard CREATE2 deployer) and then QuantumVaultV3. Reads
/// `MAX_VAULT_BALANCE` in wei (default 0.05 ether) and `EXIT_DELAY` in seconds (default 7 days) from
/// the environment. Chain 4663 also needs `ALLOW_MAINNET=true`.
contract DeployQuantumVaultV3 is Script {
    uint256 internal constant MAINNET = 4663;
    uint256 internal constant TESTNET = 46630;

    function run() external returns (address verifier, QuantumVaultV3 vault) {
        require(block.chainid == MAINNET || block.chainid == TESTNET, "unexpected chain");
        require(
            block.chainid != MAINNET || vm.envOr("ALLOW_MAINNET", false), "mainnet needs ALLOW_MAINNET=true"
        );
        uint256 maxVaultBalance = vm.envOr("MAX_VAULT_BALANCE", uint256(0.05 ether));
        uint256 exitDelay = vm.envOr("EXIT_DELAY", uint256(7 days));

        bytes memory initcode = vm.parseBytes(vm.readFile("verifier/leansphincs_initcode.hex"));
        verifier = vm.computeCreate2Address(bytes32(0), keccak256(initcode), CREATE2_FACTORY);

        vm.startBroadcast();
        if (verifier.code.length == 0) {
            (bool ok,) = CREATE2_FACTORY.call(abi.encodePacked(bytes32(0), initcode));
            require(ok, "verifier deployment failed");
        }
        LeanSphincs.requireValidVerifier(verifier);
        vault = new QuantumVaultV3(verifier, maxVaultBalance, exitDelay);
        vm.stopBroadcast();

        console2.log("leanSPHINCS verifier", verifier);
        console2.log("QuantumVaultV3", address(vault));
        console2.log("chain id", block.chainid);
        console2.log("max vault balance (wei)", maxVaultBalance);
        console2.log("exit delay (s)", exitDelay);
    }
}
