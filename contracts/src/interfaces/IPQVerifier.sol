// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

/// @title Post-quantum signature verifier
/// @notice One deployment per algorithm (for example ML-DSA-65), listed in the algorithm registry.
/// No audited on-chain ML-DSA or SLH-DSA verifier exists yet, so none ships with these contracts.
interface IPQVerifier {
    /// @notice Verifies `signature` over `message` under `publicKey`.
    /// @dev Returns this function's selector on success. Any other return value, or a revert, means
    /// the signature is not valid. The magic value stops a contract with a permissive fallback from
    /// passing as a verifier. Implementations must be stateless so they can run during ERC-4337
    /// validation.
    function verify(bytes calldata publicKey, bytes calldata message, bytes calldata signature)
        external
        view
        returns (bytes4 magicValue);
}
