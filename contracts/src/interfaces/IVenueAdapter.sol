// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

/// @title Swap venue adapter
/// @notice Executes one swap on one venue for SafeSwap. Adapters are listed in the verified registry
/// behind its timelock. SafeSwap never trusts the return value: it measures what it received.
interface IVenueAdapter {
    /// @notice Swaps `amountIn` of `tokenIn`, already sent to the adapter (or attached as value for the
    /// native asset), into `tokenOut` and sends the output to `recipient`.
    /// @param tokenIn Input token, `address(0)` for the native asset.
    /// @param amountIn Amount of `tokenIn` the adapter holds for this swap.
    /// @param tokenOut Output token, `address(0)` for the native asset.
    /// @param minOut Minimum output the caller will accept; SafeSwap enforces it independently.
    /// @param recipient Where the output must go. SafeSwap always passes its own address.
    /// @param data Venue-specific routing data.
    /// @return amountOut Output the adapter reports. Informational only.
    function swap(
        address tokenIn,
        uint256 amountIn,
        address tokenOut,
        uint256 minOut,
        address recipient,
        bytes calldata data
    ) external payable returns (uint256 amountOut);
}
