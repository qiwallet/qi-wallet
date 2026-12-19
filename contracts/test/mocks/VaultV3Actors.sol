// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";

import {QuantumVaultV3} from "../../src/quantum/QuantumVaultV3.sol";

/// @dev Owns a vault and, when it receives ETH, makes one prepared call back into the vault.
contract ReentrantVaultV3Owner {
    QuantumVaultV3 public immutable VAULT;
    bytes public reentry;

    constructor(QuantumVaultV3 vault) {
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
contract VaultV3Recorder {
    QuantumVaultV3 public immutable VAULT;
    address public immutable OWNER;
    uint256 public balance;
    uint256 public nonce;

    constructor(QuantumVaultV3 vault, address owner) {
        VAULT = vault;
        OWNER = owner;
    }

    receive() external payable {
        QuantumVaultV3.VaultInfo memory info = VAULT.vaultOf(OWNER);
        balance = info.balance;
        nonce = info.nonce;
    }
}

/// @dev Funds a vault from inside the withdrawal that pays it.
contract VaultV3Redepositor {
    QuantumVaultV3 public immutable VAULT;
    address public immutable OWNER;

    constructor(QuantumVaultV3 vault, address owner) {
        VAULT = vault;
        OWNER = owner;
    }

    receive() external payable {
        VAULT.depositTo{value: msg.value}(OWNER);
    }
}

/// @dev A contract wallet that accepts exactly one signature byte string for one hash (ERC-1271).
contract VaultV3ContractOwner {
    QuantumVaultV3 public immutable VAULT;
    bytes32 public expected;

    constructor(QuantumVaultV3 vault) {
        VAULT = vault;
    }

    function open(bytes calldata publicKey) external payable {
        VAULT.open{value: msg.value}(publicKey);
    }

    function expect(bytes32 hash, bytes calldata signature) external {
        expected = keccak256(abi.encode(hash, signature));
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        return keccak256(abi.encode(hash, signature)) == expected ? this.isValidSignature.selector : bytes4(0);
    }

    receive() external payable {}
}
