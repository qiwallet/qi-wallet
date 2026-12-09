// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Execution} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseTest} from "../utils/BaseTest.sol";
import {PolicyGuard} from "../../src/modules/PolicyGuard.sol";
import {TestAccount} from "../harness/TestAccount.sol";
import {MockERC20} from "../mocks/MockTokens.sol";

/// @notice Drives the account as the EntryPoint would after validation, so every step goes through
/// the policy hook. Reverts are expected and swallowed; the invariants check what got through.
contract StrictModeHandler is Test {
    TestAccount internal immutable account;
    PolicyGuard internal immutable guard;
    MockERC20 internal immutable token;
    address internal immutable entryPoint;
    bytes32 internal immutable singleMode;
    bytes32 internal immutable batchMode;

    address[] public strangers;
    address public payee;
    mapping(address stranger => bool) public wasPayee;
    mapping(address stranger => bool) public scheduled;

    constructor(
        TestAccount account_,
        PolicyGuard guard_,
        MockERC20 token_,
        address entryPoint_,
        address payee_,
        bytes32 singleMode_,
        bytes32 batchMode_
    ) {
        account = account_;
        guard = guard_;
        token = token_;
        entryPoint = entryPoint_;
        payee = payee_;
        singleMode = singleMode_;
        batchMode = batchMode_;
        for (uint256 i = 0; i < 4; ++i) {
            strangers.push(makeAddr(string.concat("stranger-", vm.toString(i))));
        }
    }

    function strangerCount() external view returns (uint256) {
        return strangers.length;
    }

    function _recipient(uint256 seed) internal view returns (address) {
        return seed % 5 == 0 ? payee : strangers[seed % strangers.length];
    }

    function _refreshGhosts() internal {
        for (uint256 i = 0; i < strangers.length; ++i) {
            if (guard.isPayee(address(account), strangers[i])) wasPayee[strangers[i]] = true;
        }
    }

    function _exec(address target, uint256 value, bytes memory data) internal {
        _refreshGhosts();
        vm.prank(entryPoint);
        try account.execute(singleMode, abi.encodePacked(target, value, data)) {} catch {}
    }

    function transferToken(uint256 seed, uint256 amount) external {
        amount = bound(amount, 0, 50 ether);
        _exec(address(token), 0, abi.encodeCall(IERC20.transfer, (_recipient(seed), amount)));
    }

    function sendNative(uint256 seed, uint256 amount) external {
        amount = bound(amount, 0, 1 ether);
        _exec(_recipient(seed), amount, "");
    }

    function approve(uint256 seed, uint256 amount) external {
        _exec(address(token), 0, abi.encodeCall(IERC20.approve, (_recipient(seed), amount)));
    }

    function transferFromAccount(uint256 seed, uint256 amount) external {
        amount = bound(amount, 0, 50 ether);
        _exec(
            address(token),
            0,
            abi.encodeCall(IERC20.transferFrom, (address(account), _recipient(seed), amount))
        );
    }

    function batch(uint256 seedA, uint256 seedB, uint256 amount) external {
        amount = bound(amount, 0, 10 ether);
        Execution[] memory executions = new Execution[](2);
        executions[0] =
            Execution(address(token), 0, abi.encodeCall(IERC20.transfer, (_recipient(seedA), amount)));
        executions[1] = Execution(_recipient(seedB), amount / 100, "");
        _refreshGhosts();
        vm.prank(entryPoint);
        try account.execute(batchMode, abi.encode(executions)) {} catch {}
    }

    function strangerPulls(uint256 seed, uint256 amount) external {
        address stranger = strangers[seed % strangers.length];
        amount = bound(amount, 1, 50 ether);
        _refreshGhosts();
        vm.prank(stranger);
        try token.transferFrom(address(account), stranger, amount) {} catch {}
    }

    function scheduleThenMaybeRemove(uint256 seed, bool remove) external {
        address stranger = strangers[seed % strangers.length];
        if (!scheduled[stranger]) {
            _exec(address(guard), 0, abi.encodeCall(PolicyGuard.scheduleAddressBookEntry, (stranger)));
            scheduled[stranger] = true;
        } else if (remove) {
            _exec(address(guard), 0, abi.encodeCall(PolicyGuard.removeAddressBookEntry, (stranger)));
            scheduled[stranger] = false;
        }
    }

    function warp(uint256 secondsForward) external {
        _refreshGhosts();
        vm.warp(block.timestamp + bound(secondsForward, 1, 30 hours));
        _refreshGhosts();
    }
}

/// @notice In strict mode, value only ever reaches address-book entries that matured, and no
/// untrusted address ever holds an allowance from the account.
contract StrictModeInvariantTest is BaseTest {
    StrictModeHandler internal handler;
    address internal payee = makeAddr("payee");
    uint256 internal supply;

    function setUp() public override {
        super.setUp();
        _addPayee(payee);
        supply = token.totalSupply();
        handler = new StrictModeHandler(
            account, guard, token, address(entryPoint), payee, _singleMode(), _batchMode()
        );
        targetContract(address(handler));
    }

    function invariant_strangersOnlyFundedAfterMaturedEntry() public view {
        for (uint256 i = 0; i < handler.strangerCount(); ++i) {
            address stranger = handler.strangers(i);
            if (!handler.wasPayee(stranger)) {
                assertEq(token.balanceOf(stranger), 0, "token reached a non-address-book recipient");
                assertEq(stranger.balance, 0, "native value reached a non-address-book recipient");
            }
        }
    }

    function invariant_noAllowanceToUntrustedAddresses() public view {
        for (uint256 i = 0; i < handler.strangerCount(); ++i) {
            assertEq(token.allowance(address(account), handler.strangers(i)), 0);
        }
        assertEq(token.allowance(address(account), payee), 0);
    }

    function invariant_tokensAreConserved() public view {
        uint256 held = token.balanceOf(address(account)) + token.balanceOf(payee);
        for (uint256 i = 0; i < handler.strangerCount(); ++i) {
            held += token.balanceOf(handler.strangers(i));
        }
        assertEq(held, supply);
    }
}
