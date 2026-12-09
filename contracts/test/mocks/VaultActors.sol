// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";

import {QuantumVault} from "../../src/quantum/QuantumVault.sol";

/// @dev A contract that owns a vault and, when it receives ETH, makes one prepared call back into
/// the vault.
contract ReentrantVaultOwner {
    QuantumVault public immutable VAULT;
    bytes public reentry;

    constructor(QuantumVault vault) {
        VAULT = vault;
    }

    function execute(bytes calldata data) external payable {
        Address.functionCallWithValue(address(VAULT), data, msg.value);
    }

    function setReentry(bytes calldata data) external {
        reentry = data;
    }

    receive() external payable {
        bytes memory data = reentry;
        if (data.length != 0) {
            delete reentry;
            Address.functionCall(address(VAULT), data);
        }
    }
}

/// @dev Records the sender's vault as seen while the ETH arrives.
contract StateRecorder {
    QuantumVault public immutable VAULT;
    address public immutable OWNER;
    QuantumVault.VaultInfo public seen;

    constructor(QuantumVault vault, address owner) {
        VAULT = vault;
        OWNER = owner;
    }

    receive() external payable {
        seen = VAULT.vaultOf(OWNER);
    }
}

/// @dev Funds a vault from inside the withdrawal that pays it.
contract RedepositingReceiver {
    QuantumVault public immutable VAULT;
    address public immutable OWNER;

    constructor(QuantumVault vault, address owner) {
        VAULT = vault;
        OWNER = owner;
    }

    receive() external payable {
        VAULT.depositTo{value: msg.value}(OWNER);
    }
}

/// @dev Has no receive or fallback function, so plain ETH transfers to it fail.
contract NoReceive {}
