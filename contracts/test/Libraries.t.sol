// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";

import {CalldataReader} from "../src/libraries/CalldataReader.sol";
import {TypedDataClassifier} from "../src/libraries/TypedDataClassifier.sol";

contract LibraryHarness {
    function word(bytes calldata data, uint256 index) external pure returns (bool, bytes32) {
        return CalldataReader.word(data, index);
    }

    function bytesAt(bytes calldata data, uint256 index) external pure returns (bool, bytes memory) {
        return CalldataReader.bytesAt(data, index);
    }

    function addressAt(bytes calldata data, uint256 index) external pure returns (bool, address) {
        return CalldataReader.addressAt(data, index);
    }

    function classify(bytes calldata preimage, address caller) external pure returns (bool, bool, address) {
        return TypedDataClassifier.classify(preimage, caller);
    }
}

contract LibrariesTest is Test {
    LibraryHarness internal harness;

    function setUp() public {
        harness = new LibraryHarness();
    }

    function test_reader_readsWellFormedPayload() public view {
        bytes memory payload = abi.encode(uint256(7), bytes("hello"), address(0xBEEF));
        (bool ok, bytes32 w) = harness.word(payload, 0);
        assertTrue(ok);
        assertEq(uint256(w), 7);
        bytes memory value;
        (ok, value) = harness.bytesAt(payload, 1);
        assertTrue(ok);
        assertEq(value, bytes("hello"));
        address a;
        (ok, a) = harness.addressAt(payload, 2);
        assertTrue(ok);
        assertEq(a, address(0xBEEF));
    }

    function test_reader_rejectsMalformedPayloads() public view {
        bool ok;
        (ok,) = harness.word(new bytes(31), 0);
        assertFalse(ok);
        (ok,) = harness.bytesAt(new bytes(40), 1);
        assertFalse(ok, "head word missing");
        (ok,) = harness.bytesAt(abi.encode(uint256(1 << 200)), 0);
        assertFalse(ok, "offset beyond the buffer");
        (ok,) = harness.bytesAt(abi.encode(uint256(32), uint256(1000)), 0);
        assertFalse(ok, "length beyond the buffer");
        (ok,) = harness.addressAt(abi.encode(uint256(1) << 170), 0);
        assertFalse(ok, "dirty upper bits");
        (ok,) = harness.addressAt(new bytes(10), 0);
        assertFalse(ok);
    }

    function test_classifier_reportsUnknownAndMalformed() public view {
        (bool malformed, bool isPermit,) = harness.classify(abi.encode(keccak256("Other()")), address(1));
        assertFalse(malformed);
        assertFalse(isPermit);
        (malformed,,) = harness.classify(hex"01", address(1));
        assertTrue(malformed);
        (malformed,,) =
            harness.classify(abi.encode(TypedDataClassifier.NFT_PERMIT_TYPEHASH, address(2)), address(1));
        assertTrue(malformed);
    }

    function test_classifier_findsSpenderPerType() public view {
        address spender = address(0xCAFE);
        (, bool isPermit, address found) = harness.classify(
            abi.encode(TypedDataClassifier.NFT_PERMIT_TYPEHASH, spender, uint256(1), uint256(0), uint256(9)),
            address(1)
        );
        assertTrue(isPermit);
        assertEq(found, spender);
        (, isPermit, found) = harness.classify(
            abi.encode(TypedDataClassifier.ALLOWANCE_PERMIT_SINGLE_TYPEHASH, bytes32(0), spender, uint256(9)),
            address(1)
        );
        assertTrue(isPermit);
        assertEq(found, spender);
    }

    function testFuzz_reader_neverReverts(bytes calldata data, uint8 index) public view {
        harness.word(data, index);
        harness.bytesAt(data, index);
        harness.addressAt(data, index);
    }

    function testFuzz_classifier_neverReverts(bytes calldata data, address caller) public view {
        harness.classify(data, caller);
    }
}
