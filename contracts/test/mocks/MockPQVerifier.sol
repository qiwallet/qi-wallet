// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

import {IPQVerifier} from "../../src/interfaces/IPQVerifier.sol";

/// @notice Test stand-in for a post-quantum verifier. It is NOT post-quantum: it checks a secp256k1
/// signature hidden inside buffers of ML-DSA-65 size (1,952-byte public key, 3,309-byte signature),
/// so tests exercise real calldata sizes and a real secret key without any PQ code.
contract MockPQVerifier is IPQVerifier {
    uint256 public constant PUBLIC_KEY_LENGTH = 1952;
    uint256 public constant SIGNATURE_LENGTH = 3309;

    function verify(bytes calldata publicKey, bytes calldata message, bytes calldata signature)
        external
        pure
        returns (bytes4)
    {
        if (publicKey.length != PUBLIC_KEY_LENGTH || signature.length != SIGNATURE_LENGTH) {
            return bytes4(0);
        }
        address signer = address(bytes20(publicKey[0:20]));
        (address recovered, ECDSA.RecoverError err,) =
            ECDSA.tryRecoverCalldata(keccak256(message), signature[0:65]);
        return
            err == ECDSA.RecoverError.NoError && recovered == signer ? IPQVerifier.verify.selector : bytes4(0);
    }
}

/// @notice A compromised verifier that accepts everything, used to show pinned verifiers hold.
contract AcceptAllVerifier is IPQVerifier {
    function verify(bytes calldata, bytes calldata, bytes calldata) external pure returns (bytes4) {
        return IPQVerifier.verify.selector;
    }
}

/// @notice Answers `true` instead of the magic value, as a careless verifier might.
contract BoolVerifier {
    function verify(bytes calldata, bytes calldata, bytes calldata) external pure returns (bool) {
        return true;
    }
}
