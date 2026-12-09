// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {stdJson} from "forge-std/StdJson.sol";

import {QuantumVault} from "../src/quantum/QuantumVault.sol";
import {QuantumVaultBase} from "./utils/QuantumVaultBase.sol";
import {LamportSigner} from "./utils/LamportSigner.sol";

/// @dev Checks the vectors that `@qi/pq-crypto` produced (`lamportKey`, `vaultMessageHash`) against
/// the contract: same key derivation, same commitments, same message hash, same signature, and an
/// accepted spend on a vault deployed at the vectors' address on chain 46630.
contract QuantumVaultVectorsTest is QuantumVaultBase {
    using stdJson for string;

    string internal constant FIXTURE = "../packages/pq-crypto/test/fixtures/lamport-vectors.json";

    struct Vector {
        bytes32 seed;
        uint32 keyIndex;
        bytes32 firstCommitment;
        bytes32 commitment;
        address owner;
        uint256 nonce;
        uint8 action;
        address to;
        uint256 amount;
        bytes32 next;
        uint64 expiry;
        bytes32 messageHash;
        bytes32[256] revealed;
        bytes32[256] others;
    }

    string internal json;

    function setUp() public override {
        super.setUp();
        json = vm.readFile(FIXTURE);
        assertEq(json.readUint(".vectors[0].message.chainId"), 46630);
        vm.chainId(46630);
        address deployed = json.readAddress(".vectors[0].message.vault");
        vm.etch(deployed, address(vault).code);
        vault = QuantumVault(deployed);
    }

    function test_vectors_tagMatches() public view {
        assertEq(json.readBytes32(".tag"), vault.MESSAGE_TAG());
    }

    function test_vectors_derivationHashAndSignatureMatch() public view {
        for (uint256 n; n < 3; ++n) {
            Vector memory v = _vector(n);
            assertEq(LamportSigner.commitment(v.seed, 0), v.firstCommitment, "first commitment");
            assertEq(LamportSigner.commitment(v.seed, v.keyIndex), v.commitment, "commitment");
            assertEq(LamportSigner.commitment(v.seed, v.keyIndex + 1), v.next, "next commitment");
            assertEq(
                vault.messageHash(v.owner, v.nonce, v.action, v.to, v.amount, v.next, v.expiry),
                v.messageHash,
                "message hash"
            );
            (bytes32[256] memory revealed, bytes32[256] memory others) =
                LamportSigner.sign(v.seed, v.keyIndex, v.messageHash);
            for (uint256 i; i < 256; ++i) {
                assertEq(revealed[i], v.revealed[i], "revealed");
                assertEq(others[i], v.others[i], "others");
            }
            assertTrue(lamport.verify(v.commitment, v.messageHash, v.revealed, v.others), "verify");
        }
    }

    function test_vectors_withdrawWithKey0() public {
        Vector memory v = _vector(0);
        _openAt(v, 0.05 ether);
        uint256 before = v.to.balance;
        _submitVector(v);
        assertEq(v.to.balance - before, v.amount);
        assertEq(vault.vaultOf(v.owner).nonce, 1);
        assertEq(vault.vaultOf(v.owner).commitment, v.next);
    }

    function test_vectors_transferToVaultWithKey1() public {
        Vector memory v = _vector(1);
        vm.prank(v.to);
        vault.open(keccak256("receiver vault"));
        _openAt(v, 0.05 ether);
        _submitVector(v);
        assertEq(vault.vaultOf(v.to).balance, v.amount);
        assertEq(vault.vaultOf(v.owner).balance, 0.05 ether - 0.001 ether - v.amount);
    }

    function test_vectors_cancelExitWithKey2() public {
        Vector memory v = _vector(2);
        _openAt(v, 0.05 ether);
        vm.prank(v.owner);
        vault.requestClassicalExit(payee);
        _submitVector(v);
        assertEq(vault.vaultOf(v.owner).exitTo, address(0));
        assertEq(vault.vaultOf(v.owner).nonce, 3);
    }

    /// @dev Opens the owner's vault with key 0 and spends with Solidity-signed keys until the
    /// vault's nonce reaches the vector's key index.
    function _openAt(Vector memory v, uint256 amount) internal {
        vm.deal(v.owner, amount);
        vm.prank(v.owner);
        vault.open{value: amount}(v.firstCommitment);
        while (vault.vaultOf(v.owner).nonce < v.keyIndex) {
            _spend(v.owner, v.seed, vault.WITHDRAW(), payee, 0.001 ether);
        }
        assertEq(vault.vaultOf(v.owner).commitment, v.commitment);
        assertEq(vault.vaultOf(v.owner).nonce, v.nonce);
    }

    function _submitVector(Vector memory v) internal {
        vm.prank(v.owner);
        vault.quantumSend(v.action, v.to, v.amount, v.next, v.expiry, v.revealed, v.others);
    }

    function _vector(uint256 n) internal view returns (Vector memory v) {
        string memory p = string.concat(".vectors[", vm.toString(n), "]");
        v.seed = json.readBytes32(string.concat(p, ".seed"));
        v.keyIndex = uint32(json.readUint(string.concat(p, ".keyIndex")));
        v.firstCommitment = json.readBytes32(string.concat(p, ".firstCommitment"));
        v.commitment = json.readBytes32(string.concat(p, ".commitment"));
        v.owner = json.readAddress(string.concat(p, ".message.owner"));
        v.nonce = vm.parseUint(json.readString(string.concat(p, ".message.nonce")));
        v.action = uint8(json.readUint(string.concat(p, ".message.action")));
        v.to = json.readAddress(string.concat(p, ".message.to"));
        v.amount = vm.parseUint(json.readString(string.concat(p, ".message.amount")));
        v.next = json.readBytes32(string.concat(p, ".message.nextCommitment"));
        v.expiry = uint64(vm.parseUint(json.readString(string.concat(p, ".message.expiry"))));
        v.messageHash = json.readBytes32(string.concat(p, ".messageHash"));
        bytes32[] memory revealed = json.readBytes32Array(string.concat(p, ".revealed"));
        bytes32[] memory others = json.readBytes32Array(string.concat(p, ".others"));
        assertEq(revealed.length, 256);
        assertEq(others.length, 256);
        for (uint256 i; i < 256; ++i) {
            v.revealed[i] = revealed[i];
            v.others[i] = others[i];
        }
    }
}
