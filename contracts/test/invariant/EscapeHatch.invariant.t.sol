// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {BaseTest} from "../utils/BaseTest.sol";
import {RecoveryEscapeHatch} from "../../src/modules/RecoveryEscapeHatch.sol";
import {PolicyGuard} from "../../src/modules/PolicyGuard.sol";
import {HybridPQValidator} from "../../src/modules/HybridPQValidator.sol";
import {VerifiedRegistry} from "../../src/registry/VerifiedRegistry.sol";
import {TestAccount} from "../harness/TestAccount.sol";
import {MockERC20} from "../mocks/MockTokens.sol";
import {RevertingContract} from "../mocks/SignatureCaller.sol";

/// @notice Mixes owner actions (request, cancel), attacker actions (early execution, transfers,
/// registry sabotage) and time. The escape hatch must stay executable once matured and must never
/// run early.
contract EscapeHandler is Test {
    TestAccount internal immutable account;
    RecoveryEscapeHatch internal immutable escapeHatch;
    MockERC20 internal immutable token;
    address internal immutable entryPoint;
    address internal immutable registry;
    bytes32 internal immutable singleMode;

    bool public earlyExecutionSucceeded;
    address public attacker = makeAddr("attacker");

    constructor(
        TestAccount account_,
        RecoveryEscapeHatch escapeHatch_,
        MockERC20 token_,
        address entryPoint_,
        address registry_,
        bytes32 singleMode_
    ) {
        account = account_;
        escapeHatch = escapeHatch_;
        token = token_;
        entryPoint = entryPoint_;
        registry = registry_;
        singleMode = singleMode_;
    }

    function assets() public view returns (RecoveryEscapeHatch.Asset[] memory list) {
        list = new RecoveryEscapeHatch.Asset[](2);
        list[0] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.NATIVE, address(0), 0);
        list[1] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.ERC20, address(token), 0);
    }

    function _exec(address target, uint256 value, bytes memory data) internal {
        vm.prank(entryPoint);
        try account.execute(singleMode, abi.encodePacked(target, value, data)) {} catch {}
    }

    function ownerRequests() external {
        _exec(address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.requestEscape, (assets())));
    }

    function ownerCancels() external {
        _exec(address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.cancelEscape, ()));
    }

    function attackerExecutesEarly() external {
        RecoveryEscapeHatch.Escape memory e = escapeHatch.escapeOf(address(account));
        if (e.executableAt == 0 || block.timestamp >= e.executableAt) return;
        vm.prank(attacker);
        try escapeHatch.executeEscape(address(account), assets()) {
            earlyExecutionSucceeded = true;
        } catch {}
    }

    function attackerDrains(uint256 amount) external {
        amount = bound(amount, 1, 10 ether);
        _exec(address(token), 0, abi.encodeCall(IERC20.transfer, (attacker, amount)));
        _exec(attacker, amount, "");
    }

    function attackerChangesRecovery() external {
        _exec(address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.requestRecoveryChange, (attacker)));
    }

    function registryGoesAway() external {
        vm.etch(registry, address(new RevertingContract()).code);
    }

    function deposit(uint256 amount) external {
        amount = bound(amount, 1, 5 ether);
        vm.deal(address(account), address(account).balance + amount);
        token.mint(address(account), amount);
    }

    function warp(uint256 secondsForward) external {
        vm.warp(block.timestamp + bound(secondsForward, 1, 40 hours));
    }
}

contract EscapeHatchInvariantTest is BaseTest {
    EscapeHandler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new EscapeHandler(
            account, escapeHatch, token, address(entryPoint), address(registry), _singleMode()
        );
        targetContract(address(handler));
    }

    function invariant_maturedEscapeAlwaysExecutes() public {
        RecoveryEscapeHatch.Escape memory e = escapeHatch.escapeOf(address(account));
        if (e.executableAt == 0 || block.timestamp < e.executableAt) return;
        uint256 nativeBefore = address(account).balance;
        uint256 tokenBefore = token.balanceOf(address(account));
        uint256 recipientNative = e.to.balance;
        uint256 recipientToken = token.balanceOf(e.to);

        uint256 snapshot = vm.snapshotState();
        escapeHatch.executeEscape(address(account), handler.assets());
        assertEq(address(account).balance, 0);
        assertEq(token.balanceOf(address(account)), 0);
        assertEq(e.to.balance, recipientNative + nativeBefore);
        assertEq(token.balanceOf(e.to), recipientToken + tokenBefore);
        vm.revertToState(snapshot);
    }

    function invariant_neverExecutesEarly() public view {
        assertFalse(handler.earlyExecutionSucceeded());
    }

    function invariant_attackerNeverPaid() public view {
        address attacker = handler.attacker();
        assertEq(token.balanceOf(attacker), 0);
        assertEq(attacker.balance, 0);
    }
}
