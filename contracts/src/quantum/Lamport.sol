// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

/// @title Lamport one-time signatures over keccak256
/// @notice Textbook Lamport scheme for a 256-bit digest.
/// - Secret key: 256 pairs of 32-byte values `sk[i][b]` (i = 0..255, b = 0..1).
/// - Public key: `pk[i][b] = keccak256(sk[i][b])`.
/// - Commitment: `keccak256(pk[0][0] ++ pk[0][1] ++ pk[1][0] ++ ... ++ pk[255][1])`, 16,384 bytes.
/// - Signature over digest `m`: for each bit `i`, most significant first
///   (`bit_i = (uint256(m) >> (255 - i)) & 1`), `revealed[i] = sk[i][bit_i]` and
///   `others[i] = pk[i][1 - bit_i]`. The verifier hashes every revealed secret, rebuilds the 512
///   public hashes and compares their hash with the commitment.
/// @dev Security rests only on the preimage resistance of keccak256. A quantum search (Grover)
/// lowers a 256-bit preimage to about 2^128 work, which is still out of reach. Each key must sign
/// exactly one digest: a second digest reveals the other secret for every bit where the two
/// differ, which lets anyone holding both signatures sign some third digests.
library Lamport {
    uint256 internal constant BITS = 256;

    function verify(
        bytes32 commitment,
        bytes32 digest,
        bytes32[256] calldata revealed,
        bytes32[256] calldata others
    ) internal pure returns (bool) {
        bytes32[512] memory publicKey;
        uint256 bits = uint256(digest);
        // i < 256 keeps every index below 512, so the arithmetic cannot overflow.
        unchecked {
            for (uint256 i; i < BITS; ++i) {
                uint256 shownAt = 2 * i + ((bits >> (255 - i)) & 1);
                publicKey[shownAt] = keccak256(abi.encode(revealed[i]));
                publicKey[shownAt ^ 1] = others[i];
            }
        }
        return keccak256(abi.encodePacked(publicKey)) == commitment;
    }
}
