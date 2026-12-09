// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

/// @title Bounds-checked reader for ABI-encoded calldata
/// @notice Reads head words and dynamic `bytes` members of an `abi.encode(...)` payload without
/// copying to memory and without reverting on malformed input, so signature checks can report
/// failure instead of reverting.
library CalldataReader {
    /// @notice Reads the 32-byte head word at position `index`.
    function word(bytes calldata data, uint256 index) internal pure returns (bool ok, bytes32 value) {
        uint256 start = index * 32;
        if (data.length < start + 32) return (false, bytes32(0));
        return (true, bytes32(data[start:start + 32]));
    }

    /// @notice Reads the `bytes` member whose offset sits in head word `index`.
    function bytesAt(bytes calldata data, uint256 index)
        internal
        pure
        returns (bool ok, bytes calldata value)
    {
        (bool found, bytes32 rawOffset) = word(data, index);
        if (!found) return (false, data[0:0]);
        uint256 offset = uint256(rawOffset);
        if (offset > data.length || data.length - offset < 32) return (false, data[0:0]);
        uint256 length = uint256(bytes32(data[offset:offset + 32]));
        if (length > data.length - offset - 32) return (false, data[0:0]);
        return (true, data[offset + 32:offset + 32 + length]);
    }

    /// @notice Reads head word `index` as an address, failing if the upper 96 bits are not zero.
    function addressAt(bytes calldata data, uint256 index) internal pure returns (bool ok, address value) {
        (bool found, bytes32 raw) = word(data, index);
        if (!found || uint256(raw) >> 160 != 0) return (false, address(0));
        return (true, address(uint160(uint256(raw))));
    }
}
