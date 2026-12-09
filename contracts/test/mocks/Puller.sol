// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @notice A contract that pulls tokens through an allowance, standing in for a trusted protocol
/// whose call moves more than the user expected.
contract Puller {
    function pull(IERC20 token, address from, uint256 amount) external {
        token.transferFrom(from, address(this), amount);
    }

    function ping() external pure returns (bool) {
        return true;
    }
}
