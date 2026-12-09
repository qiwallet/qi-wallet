// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title Signature algorithm registry
/// @notice Lists signature schemes and, for post-quantum schemes, the verifier contract that checks
/// them. Adding, replacing and retiring a scheme all go through the same 48 hour timelock, classical
/// schemes included, so any scheme can be retired if it is found weak.
/// @dev Accounts pin the verifier when they adopt a scheme. A later registry change never alters an
/// account that already uses the scheme; the account must request its own timelocked change.
contract AlgorithmRegistry is Ownable2Step {
    bytes32 public constant P256_PASSKEY = "P256_PASSKEY";
    bytes32 public constant SECP256K1 = "SECP256K1";
    bytes32 public constant ML_DSA_44 = "ML_DSA_44";
    bytes32 public constant ML_DSA_65 = "ML_DSA_65";
    bytes32 public constant SLH_DSA_128S = "SLH_DSA_128S";

    uint256 public constant UPDATE_DELAY = 48 hours;

    struct Entry {
        address verifier;
        bool active;
    }

    struct PendingUpdate {
        address verifier;
        bool active;
        uint64 executeAfter;
    }

    mapping(bytes32 algorithm => Entry) private _entries;
    mapping(bytes32 algorithm => PendingUpdate) private _pending;

    event UpdateScheduled(bytes32 indexed algorithm, address verifier, bool active, uint64 executeAfter);
    event UpdateCancelled(bytes32 indexed algorithm);
    event UpdateApplied(bytes32 indexed algorithm, address verifier, bool active);

    error ZeroAlgorithm();
    error UpdatePending(bytes32 algorithm);
    error NoPendingUpdate(bytes32 algorithm);
    error TimelockActive(bytes32 algorithm, uint64 executeAfter);
    error RenounceDisabled();

    constructor(address initialOwner) Ownable(initialOwner) {}

    /// @notice Schedules a scheme to be listed, replaced or retired.
    /// @param verifier Verifier contract; zero for schemes verified natively by the validator.
    /// @param active False retires the scheme for new adoption.
    function scheduleUpdate(bytes32 algorithm, address verifier, bool active) external onlyOwner {
        if (algorithm == bytes32(0)) revert ZeroAlgorithm();
        if (_pending[algorithm].executeAfter != 0) revert UpdatePending(algorithm);
        uint64 executeAfter = uint64(block.timestamp + UPDATE_DELAY);
        _pending[algorithm] = PendingUpdate({verifier: verifier, active: active, executeAfter: executeAfter});
        emit UpdateScheduled(algorithm, verifier, active, executeAfter);
    }

    function cancelUpdate(bytes32 algorithm) external onlyOwner {
        if (_pending[algorithm].executeAfter == 0) revert NoPendingUpdate(algorithm);
        delete _pending[algorithm];
        emit UpdateCancelled(algorithm);
    }

    /// @notice Applies a matured update. Anyone may call it.
    function applyUpdate(bytes32 algorithm) external {
        PendingUpdate memory update = _pending[algorithm];
        if (update.executeAfter == 0) revert NoPendingUpdate(algorithm);
        if (block.timestamp < update.executeAfter) revert TimelockActive(algorithm, update.executeAfter);
        _entries[algorithm] = Entry({verifier: update.verifier, active: update.active});
        delete _pending[algorithm];
        emit UpdateApplied(algorithm, update.verifier, update.active);
    }

    /// @dev Renouncing would make it impossible to retire a broken scheme.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    /// @notice The verifier for an active scheme, or zero if the scheme is unknown, retired or native.
    function verifierOf(bytes32 algorithm) external view returns (address) {
        Entry memory entry = _entries[algorithm];
        return entry.active ? entry.verifier : address(0);
    }

    function entryOf(bytes32 algorithm) external view returns (Entry memory) {
        return _entries[algorithm];
    }

    function pendingOf(bytes32 algorithm) external view returns (PendingUpdate memory) {
        return _pending[algorithm];
    }
}
