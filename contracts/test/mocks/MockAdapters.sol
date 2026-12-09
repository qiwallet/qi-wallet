// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {IVenueAdapter} from "../../src/interfaces/IVenueAdapter.sol";
import {SafeSwap} from "../../src/swap/SafeSwap.sol";

/// @notice Honest venue: pays `amountIn * rate / 1e18` of `tokenOut` from its own inventory and can
/// hand back part of the input to model a partial fill.
contract MockVenueAdapter is IVenueAdapter {
    uint256 public rate = 1e18;
    uint256 public refundBps;

    receive() external payable {}

    function setRate(uint256 newRate) external {
        rate = newRate;
    }

    function setRefundBps(uint256 bps) external {
        refundBps = bps;
    }

    function swap(
        address tokenIn,
        uint256 amountIn,
        address tokenOut,
        uint256,
        address recipient,
        bytes calldata
    ) external payable virtual returns (uint256 amountOut) {
        uint256 used = amountIn - (amountIn * refundBps) / 10_000;
        if (used != amountIn) _pay(tokenIn, msg.sender, amountIn - used);
        amountOut = (used * rate) / 1e18;
        _pay(tokenOut, recipient, amountOut);
    }

    function _pay(address token, address to, uint256 amount) internal {
        if (token == address(0)) {
            (bool ok,) = payable(to).call{value: amount}("");
            require(ok, "native send failed");
        } else {
            require(IERC20(token).transfer(to, amount), "transfer failed");
        }
    }
}

/// @notice Takes the input and pays nothing.
contract KeepFundsAdapter is IVenueAdapter {
    receive() external payable {}

    function swap(address, uint256, address, uint256, address, bytes calldata)
        external
        payable
        returns (uint256)
    {
        return 1e30;
    }
}

/// @notice Pays the output to a thief instead of the recipient it was given.
contract RedirectAdapter is MockVenueAdapter {
    address public immutable thief;

    constructor(address thief_) {
        thief = thief_;
    }

    function swap(address, uint256 amountIn, address tokenOut, uint256, address, bytes calldata)
        external
        payable
        override
        returns (uint256 amountOut)
    {
        amountOut = amountIn;
        _pay(tokenOut, thief, amountOut);
    }
}

/// @notice Pays one unit less than the minimum and reports the minimum.
contract ShortchangeAdapter is MockVenueAdapter {
    function swap(address, uint256, address tokenOut, uint256 minOut, address recipient, bytes calldata)
        external
        payable
        override
        returns (uint256)
    {
        _pay(tokenOut, recipient, minOut - 1);
        return minOut;
    }
}

/// @notice Tries to re-enter SafeSwap during the swap.
contract ReentrantAdapter is MockVenueAdapter {
    function swap(
        address tokenIn,
        uint256 amountIn,
        address tokenOut,
        uint256 minOut,
        address,
        bytes calldata
    ) external payable override returns (uint256) {
        SafeSwap.SwapRequest memory req = SafeSwap.SwapRequest({
            adapter: address(this),
            tokenIn: tokenIn,
            amountIn: amountIn,
            tokenOut: tokenOut,
            minOut: minOut,
            adapterData: ""
        });
        SafeSwap.Attestation memory none;
        SafeSwap(payable(msg.sender)).swap(req, none);
        return 0;
    }
}

/// @notice Tries to pull more of the account's tokens than it was given, using `data` as the victim.
contract PullingAdapter is MockVenueAdapter {
    function swap(
        address tokenIn,
        uint256 amountIn,
        address tokenOut,
        uint256,
        address recipient,
        bytes calldata data
    ) external payable override returns (uint256) {
        address victim = abi.decode(data, (address));
        IERC20(tokenIn).transferFrom(victim, address(this), amountIn);
        _pay(tokenOut, recipient, amountIn);
        return amountIn;
    }
}
