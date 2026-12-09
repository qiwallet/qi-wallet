// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {IAccount, PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {ERC4337Utils} from "@openzeppelin/contracts/account/utils/ERC4337Utils.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";

/// @notice Stand-in for the ERC-4337 EntryPoint in tests: key-based nonces, the v0.7 user operation
/// hash (bound to this contract and the chain id), the `validationData` signature and time-range
/// checks, then execution. It does no gas accounting, and unlike the real contract it bubbles
/// execution reverts so tests can assert the exact policy error.
contract TestEntryPoint {
    mapping(address sender => mapping(uint192 key => uint256 sequence)) public nonceSequenceNumber;

    error FailedOp(uint256 opIndex, string reason);

    function getNonce(address sender, uint192 key) external view returns (uint256) {
        return nonceSequenceNumber[sender][key] | (uint256(key) << 64);
    }

    function getUserOpHash(PackedUserOperation calldata op) public view returns (bytes32) {
        bytes32 packed = keccak256(
            abi.encode(
                op.sender,
                op.nonce,
                keccak256(op.initCode),
                keccak256(op.callData),
                op.accountGasLimits,
                op.preVerificationGas,
                op.gasFees,
                keccak256(op.paymasterAndData)
            )
        );
        return keccak256(abi.encode(packed, address(this), block.chainid));
    }

    function handleOps(PackedUserOperation[] calldata ops, address payable) external {
        for (uint256 i = 0; i < ops.length; ++i) {
            _validate(i, ops[i]);
        }
        for (uint256 i = 0; i < ops.length; ++i) {
            Address.functionCall(ops[i].sender, ops[i].callData);
        }
    }

    function _validate(uint256 index, PackedUserOperation calldata op) private {
        uint192 key = uint192(op.nonce >> 64);
        uint64 sequence = uint64(op.nonce);
        if (nonceSequenceNumber[op.sender][key]++ != sequence) {
            revert FailedOp(index, "AA25 invalid account nonce");
        }

        uint256 validationData;
        try IAccount(op.sender).validateUserOp(op, getUserOpHash(op), 0) returns (uint256 result) {
            validationData = result;
        } catch {
            revert FailedOp(index, "AA23 reverted");
        }
        (address aggregator, bool outOfTimeRange) = ERC4337Utils.getValidationData(validationData);
        if (aggregator != address(0)) revert FailedOp(index, "AA24 signature error");
        if (outOfTimeRange) revert FailedOp(index, "AA22 expired or not due");
    }
}
