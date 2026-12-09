// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Lamport} from "../../src/quantum/Lamport.sol";

/// @dev Test-side key derivation and signing, the same as `lamportKey` in `@qi/pq-crypto`:
/// sk[i][b] = keccak256(abi.encodePacked(bytes32 seed, uint32 keyIndex, uint16 i, uint8 b)).
library LamportSigner {
    function secret(bytes32 seed, uint32 keyIndex, uint256 i, uint256 b) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(seed, keyIndex, uint16(i), uint8(b)));
    }

    function publicHash(bytes32 seed, uint32 keyIndex, uint256 i, uint256 b) internal pure returns (bytes32) {
        return keccak256(abi.encode(secret(seed, keyIndex, i, b)));
    }

    function commitment(bytes32 seed, uint32 keyIndex) internal pure returns (bytes32) {
        bytes32[512] memory publicKey;
        for (uint256 i; i < 256; ++i) {
            publicKey[2 * i] = publicHash(seed, keyIndex, i, 0);
            publicKey[2 * i + 1] = publicHash(seed, keyIndex, i, 1);
        }
        return keccak256(abi.encodePacked(publicKey));
    }

    function bitAt(bytes32 digest, uint256 i) internal pure returns (uint256) {
        return (uint256(digest) >> (255 - i)) & 1;
    }

    function sign(bytes32 seed, uint32 keyIndex, bytes32 digest)
        internal
        pure
        returns (bytes32[256] memory revealed, bytes32[256] memory others)
    {
        for (uint256 i; i < 256; ++i) {
            uint256 bit = bitAt(digest, i);
            revealed[i] = secret(seed, keyIndex, i, bit);
            others[i] = publicHash(seed, keyIndex, i, 1 - bit);
        }
    }
}

/// @dev Exposes the library to tests, which can only pass memory arrays.
contract LamportHarness {
    function verify(
        bytes32 commitment,
        bytes32 digest,
        bytes32[256] calldata revealed,
        bytes32[256] calldata others
    ) external pure returns (bool) {
        return Lamport.verify(commitment, digest, revealed, others);
    }
}
