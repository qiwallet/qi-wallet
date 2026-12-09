// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title Verified contracts registry
/// @notice Contracts, NFT operators and swap venue adapters verified for every account. Additions
/// wait 48 hours and every change is an event, so the event log is the public changelog. Removals
/// are immediate. The owner is meant to be a multisig.
/// @dev Each account may opt out, after which `isVerifiedFor` returns false for it and the policy
/// hook falls back to the account's private lists. Opting out is immediate; opting back in waits
/// 48 hours because it widens what the account trusts.
contract VerifiedRegistry is Ownable2Step {
    enum Kind {
        CONTRACT,
        OPERATOR,
        VENUE_ADAPTER
    }

    uint256 public constant ADDITION_DELAY = 48 hours;
    uint256 public constant OPT_IN_DELAY = 48 hours;

    /// @dev Sentinel stored in `_optInAt` while an account is opted out; never reached by a timestamp.
    uint64 private constant OPTED_OUT = type(uint64).max;

    /// @dev Zero means not listed; otherwise the timestamp from which the entry counts.
    mapping(Kind kind => mapping(address target => uint64 activeAt)) private _activeAt;

    /// @dev Zero (the default) means opted in.
    mapping(address account => uint64 optInAt) private _optInAt;

    event AdditionScheduled(Kind indexed kind, address indexed target, uint64 activeAt, string reason);
    event AdditionCancelled(Kind indexed kind, address indexed target);
    event Removed(Kind indexed kind, address indexed target, string reason);
    event OptedOut(address indexed account);
    event OptInRequested(address indexed account, uint64 activeAt);

    error ZeroAddress();
    error AlreadyListed(Kind kind, address target);
    error NotPending(Kind kind, address target);
    error NotListed(Kind kind, address target);
    error NotOptedOut(address account);
    error RenounceDisabled();

    constructor(address initialOwner) Ownable(initialOwner) {}

    /// @notice Schedules `target` to become verified as `kind` after the addition delay.
    /// @param reason Short public note for the changelog, such as an audit reference.
    function scheduleAddition(Kind kind, address target, string calldata reason) external onlyOwner {
        if (target == address(0)) revert ZeroAddress();
        if (_activeAt[kind][target] != 0) revert AlreadyListed(kind, target);
        uint64 activeAt = uint64(block.timestamp + ADDITION_DELAY);
        _activeAt[kind][target] = activeAt;
        emit AdditionScheduled(kind, target, activeAt, reason);
    }

    /// @notice Cancels an addition that has not taken effect yet.
    function cancelAddition(Kind kind, address target) external onlyOwner {
        uint64 activeAt = _activeAt[kind][target];
        if (activeAt == 0 || block.timestamp >= activeAt) revert NotPending(kind, target);
        delete _activeAt[kind][target];
        emit AdditionCancelled(kind, target);
    }

    /// @notice Removes a verified entry at once.
    function remove(Kind kind, address target, string calldata reason) external onlyOwner {
        uint64 activeAt = _activeAt[kind][target];
        if (activeAt == 0 || block.timestamp < activeAt) revert NotListed(kind, target);
        delete _activeAt[kind][target];
        emit Removed(kind, target, reason);
    }

    /// @notice Stops the registry from vouching for anything on behalf of the calling account.
    function optOut() external {
        _optInAt[msg.sender] = OPTED_OUT;
        emit OptedOut(msg.sender);
    }

    /// @notice Starts the delay after which the calling account trusts the registry again.
    function requestOptIn() external {
        if (_optInAt[msg.sender] != OPTED_OUT) revert NotOptedOut(msg.sender);
        uint64 activeAt = uint64(block.timestamp + OPT_IN_DELAY);
        _optInAt[msg.sender] = activeAt;
        emit OptInRequested(msg.sender, activeAt);
    }

    /// @dev Renouncing would freeze the registry and make emergency removals impossible.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    function isVerified(Kind kind, address target) public view returns (bool) {
        uint64 activeAt = _activeAt[kind][target];
        return activeAt != 0 && block.timestamp >= activeAt;
    }

    function isOptedIn(address account) public view returns (bool) {
        return block.timestamp >= _optInAt[account];
    }

    /// @notice Whether `target` is verified as `kind` and `account` currently trusts the registry.
    function isVerifiedFor(address account, Kind kind, address target) external view returns (bool) {
        return isOptedIn(account) && isVerified(kind, target);
    }

    /// @notice Timestamp from which an entry counts, or zero if it is not listed.
    function entryActiveAt(Kind kind, address target) external view returns (uint64) {
        return _activeAt[kind][target];
    }
}
