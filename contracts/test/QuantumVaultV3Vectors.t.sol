// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {console2} from "forge-std/console2.sol";
import {stdJson} from "forge-std/StdJson.sol";

import {QuantumVaultV3} from "../src/quantum/QuantumVaultV3.sol";
import {VerifierFixture} from "./utils/QuantumVaultV3Base.sol";

/// @dev The pinned leanSPHINCS verifier with real signatures from `@qi/pq-crypto`, on a vault at the
/// vectors' address on chain 46630. The owner is the address of private key 1.
contract QuantumVaultV3VectorsTest is VerifierFixture {
    using stdJson for string;

    string internal json;
    QuantumVaultV3 internal vault;
    address internal owner = vm.addr(1);
    address internal payee;

    function setUp() public {
        json = vm.readFile("../packages/pq-crypto/test/fixtures/vault-v3-vectors.json");
        vm.warp(1_800_000_000);
        vm.chainId(json.readUint(".chainId"));
        address deployed = json.readAddress(".vault");
        vm.etch(deployed, address(new QuantumVaultV3(_deployVerifier(), 1 ether, 7 days)).code);
        vault = QuantumVaultV3(deployed);
        assertEq(json.readAddress(".owner"), owner);
        payee = json.readAddress(".steps[0].to");
        vm.deal(owner, 1 ether);
        vm.deal(payee, 1 ether);
        vm.prank(owner);
        vault.open{value: 0.5 ether}(json.readBytes(".publicKey"));
    }

    function test_vectors_messagesMatch() public view {
        for (uint256 i; i < 5; ++i) {
            (QuantumVaultV3.Request memory r,) = _step(i);
            assertEq(vault.messageOf(owner, i, r), json.readBytes(string.concat(_at(i), ".message")));
        }
    }

    function test_vectors_fullLifeWithRealSignatures() public {
        vm.prank(payee);
        vault.open(json.readBytes(".steps[2].newKey"));
        _run(0, "WITHDRAW");
        assertEq(payee.balance, 1.01 ether);
        _run(1, "TRANSFER_TO_VAULT");
        assertEq(vault.vaultOf(payee).balance, 0.02 ether);
        _run(2, "ROTATE");
        assertEq(vault.vaultOf(owner).publicKey, json.readBytes(".steps[2].newKey"));
        vm.prank(owner);
        vault.requestClassicalExit(payee);
        _run(3, "CANCEL_EXIT");
        assertEq(vault.exitState(owner), vault.EXIT_NONE());
        _run(4, "WITHDRAW with the new key");
        assertEq(payee.balance, 1.02 ether);
        assertEq(vault.vaultOf(owner).balance, 0.46 ether);
    }

    function test_vectors_relayedSpend() public {
        (QuantumVaultV3.Request memory r, bytes memory s) = _step(0);
        (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(1, vault.sendTypedDataHash(owner, 0, r));
        vault.quantumSendFor(owner, r, abi.encodePacked(rr, ss, v), s);
        assertEq(payee.balance, 1.01 ether);
    }

    function test_vectors_anyChangeIsRefused() public {
        (QuantumVaultV3.Request memory r, bytes memory s) = _step(0);
        for (uint256 k; k < s.length; k += 41) {
            s[k] ^= bytes1(uint8(1 << (k % 8)));
            _refused(r, s);
            s[k] ^= bytes1(uint8(1 << (k % 8)));
        }
        r.amount += 1;
        _refused(r, s);
        r.amount -= 1;
        r.to = owner;
        _refused(r, s);
        r.to = payee;
        (, bytes memory other) = _step(1);
        _refused(r, other);
        vm.chainId(4663);
        _refused(r, s);
        vm.chainId(46630);
        vm.prank(owner);
        vault.quantumSend(r, s);
        _refused(r, s);
    }

    function _refused(QuantumVaultV3.Request memory r, bytes memory s) internal {
        vm.prank(owner);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        vault.quantumSend(r, s);
    }

    function _run(uint256 i, string memory label) internal {
        (QuantumVaultV3.Request memory r, bytes memory s) = _step(i);
        bytes memory data = abi.encodeCall(QuantumVaultV3.quantumSend, (r, s));
        uint256 tokens;
        for (uint256 j; j < data.length; ++j) {
            tokens += data[j] == 0 ? 1 : 4;
        }
        vm.prank(owner);
        vault.quantumSend(r, s);
        console2.log(label, "calldata floor", 21_000 + 10 * tokens);
        console2.log("  base plus standard calldata plus execution", vm.lastFrameGas().gasTotalUsed);
    }

    function _at(uint256 i) internal pure returns (string memory) {
        return string.concat(".steps[", vm.toString(i), "]");
    }

    function _step(uint256 i) internal view returns (QuantumVaultV3.Request memory r, bytes memory s) {
        string memory path = _at(i);
        r = QuantumVaultV3.Request({
            action: uint8(json.readUint(string.concat(path, ".action"))),
            to: json.readAddress(string.concat(path, ".to")),
            amount: vm.parseUint(json.readString(string.concat(path, ".amount"))),
            newKey: json.readBytes(string.concat(path, ".newKey")),
            expiry: uint64(json.readUint(string.concat(path, ".expiry")))
        });
        s = json.readBytes(string.concat(path, ".signature"));
    }
}
