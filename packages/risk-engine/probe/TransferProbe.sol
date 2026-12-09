// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Never deployed. The risk engine places this runtime code, through an eth_call state
/// override, at a real token holder and at a fresh receiver, then measures balance deltas.
contract TransferProbe {
    bytes4 private constant TRANSFER = 0xa9059cbb;
    bytes4 private constant BALANCE_OF = 0x70a08231;

    /// @return sentOk the holder could transfer to the receiver
    /// @return returnOk the receiver could transfer the received amount back to the holder
    /// @return received balance delta at the receiver
    /// @return returned balance delta at the holder after the transfer back
    function probe(address token, address receiver, uint256 amount)
        external
        returns (bool sentOk, bool returnOk, uint256 received, uint256 returned)
    {
        uint256 receiverBefore = _balanceOf(token, receiver);
        sentOk = _transfer(token, receiver, amount);
        if (!sentOk) return (false, false, 0, 0);

        uint256 receiverAfter = _balanceOf(token, receiver);
        received = receiverAfter > receiverBefore ? receiverAfter - receiverBefore : 0;
        if (received == 0) return (true, false, 0, 0);

        uint256 holderBefore = _balanceOf(token, address(this));
        (bool ok, bytes memory ret) =
            receiver.call(abi.encodeWithSelector(this.sendBack.selector, token, address(this), received));
        returnOk = ok && ret.length >= 32 && abi.decode(ret, (uint256)) != 0;

        uint256 holderAfter = _balanceOf(token, address(this));
        returned = holderAfter > holderBefore ? holderAfter - holderBefore : 0;
    }

    function sendBack(address token, address to, uint256 amount) external returns (bool) {
        return _transfer(token, to, amount);
    }

    // Low-level call so that tokens returning no value, or reverting, are measured instead of
    // aborting the whole probe.
    function _transfer(address token, address to, uint256 amount) private returns (bool) {
        (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(TRANSFER, to, amount));
        if (!ok) return false;
        if (ret.length == 0) return true;
        return ret.length >= 32 && abi.decode(ret, (uint256)) != 0;
    }

    function _balanceOf(address token, address who) private view returns (uint256) {
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSelector(BALANCE_OF, who));
        if (!ok || ret.length < 32) return 0;
        return abi.decode(ret, (uint256));
    }
}
