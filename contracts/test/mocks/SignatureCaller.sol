// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @notice Plays a contract that verifies an account's ERC-1271 signature (a token permit, a permit
/// contract, a marketplace), so the account sees this contract as the sender.
contract SignatureCaller {
    function check(address account, bytes32 hash, bytes calldata signature) external view returns (bool) {
        return SignatureChecker.isValidERC1271SignatureNow(account, hash, signature);
    }
}

/// @notice Reverts on every call, standing in for a registry or verifier that is gone.
contract RevertingContract {
    fallback() external payable {
        revert("gone");
    }
}
