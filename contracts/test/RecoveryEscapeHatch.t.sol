// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {MODULE_TYPE_EXECUTOR, MODULE_TYPE_HOOK} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";

import {BaseTest} from "./utils/BaseTest.sol";
import {RecoveryEscapeHatch} from "../src/modules/RecoveryEscapeHatch.sol";
import {PolicyGuard} from "../src/modules/PolicyGuard.sol";
import {HybridPQValidator} from "../src/modules/HybridPQValidator.sol";
import {MockERC721, MockERC1155, RevertingToken} from "./mocks/MockTokens.sol";
import {RevertingContract} from "./mocks/SignatureCaller.sol";

contract RecoveryEscapeHatchTest is BaseTest {
    MockERC721 internal nft;
    MockERC1155 internal multi;
    RevertingToken internal stuck;
    address internal stranger = makeAddr("stranger");

    function setUp() public override {
        super.setUp();
        nft = new MockERC721();
        multi = new MockERC1155();
        stuck = new RevertingToken();
        nft.mint(address(account), 3);
        multi.mint(address(account), 8, 40);
        stuck.mint(address(account), 5 ether);
    }

    function _assets() internal view returns (RecoveryEscapeHatch.Asset[] memory assets) {
        assets = new RecoveryEscapeHatch.Asset[](5);
        assets[0] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.NATIVE, address(0), 0);
        assets[1] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.ERC20, address(stuck), 0);
        assets[2] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.ERC20, address(token), 0);
        assets[3] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.ERC721, address(nft), 3);
        assets[4] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.ERC1155, address(multi), 8);
    }

    function _request(RecoveryEscapeHatch.Asset[] memory assets) internal {
        _direct(address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.requestEscape, (assets)));
    }

    function _assertEscaped() internal view {
        assertEq(recovery.balance, 100 ether);
        assertEq(address(account).balance, 0);
        assertEq(token.balanceOf(recovery), 1_000 ether);
        assertEq(nft.ownerOf(3), recovery);
        assertEq(multi.balanceOf(recovery, 8), 40);
        assertEq(
            stuck.balanceOf(address(account)), 5 ether, "a failing token stays but does not block the rest"
        );
    }

    function test_module_installState() public {
        assertEq(escapeHatch.recoveryOf(address(account)), recovery);
        assertTrue(escapeHatch.isInitialized(address(account)));
        assertTrue(escapeHatch.isModuleType(MODULE_TYPE_EXECUTOR));
        assertFalse(escapeHatch.isModuleType(MODULE_TYPE_HOOK));

        vm.prank(address(account));
        vm.expectRevert(
            abi.encodeWithSelector(RecoveryEscapeHatch.AlreadyInstalled.selector, address(account))
        );
        escapeHatch.onInstall(abi.encode(recovery));
        vm.prank(stranger);
        vm.expectRevert(RecoveryEscapeHatch.ZeroAddress.selector);
        escapeHatch.onInstall(abi.encode(address(0)));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(RecoveryEscapeHatch.NotInstalled.selector, stranger));
        escapeHatch.requestEscape(_assets());
    }

    function test_escape_fullFlowAfterTimelock() public {
        RecoveryEscapeHatch.Asset[] memory assets = _assets();
        _request(assets);
        RecoveryEscapeHatch.Escape memory e = escapeHatch.escapeOf(address(account));
        assertEq(e.to, recovery);
        assertEq(e.executableAt, block.timestamp + 72 hours);

        vm.warp(block.timestamp + 72 hours - 1);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(RecoveryEscapeHatch.EscapeNotReady.selector, e.executableAt));
        escapeHatch.executeEscape(address(account), assets);

        vm.warp(block.timestamp + 1);
        vm.prank(stranger);
        escapeHatch.executeEscape(address(account), assets);
        _assertEscaped();
        assertEq(escapeHatch.escapeOf(address(account)).executableAt, 0);

        vm.expectRevert(abi.encodeWithSelector(RecoveryEscapeHatch.NoEscape.selector, address(account)));
        escapeHatch.executeEscape(address(account), assets);
    }

    function test_escape_requiresTheRequestedList() public {
        RecoveryEscapeHatch.Asset[] memory assets = _assets();
        _request(assets);
        vm.warp(block.timestamp + 72 hours);
        assets[2].token = address(weth);
        vm.expectRevert(RecoveryEscapeHatch.AssetsMismatch.selector);
        escapeHatch.executeEscape(address(account), assets);
    }

    function test_escape_cancelAndReplace() public {
        RecoveryEscapeHatch.Asset[] memory assets = _assets();
        _request(assets);
        _direct(address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.cancelEscape, ()));
        vm.warp(block.timestamp + 72 hours);
        vm.expectRevert(abi.encodeWithSelector(RecoveryEscapeHatch.NoEscape.selector, address(account)));
        escapeHatch.executeEscape(address(account), assets);
        vm.prank(address(account));
        vm.expectRevert(abi.encodeWithSelector(RecoveryEscapeHatch.NoEscape.selector, address(account)));
        escapeHatch.cancelEscape();

        _request(assets);
        vm.warp(block.timestamp + 48 hours);
        _request(assets);
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert();
        escapeHatch.executeEscape(address(account), assets);
        vm.warp(block.timestamp + 24 hours);
        escapeHatch.executeEscape(address(account), assets);
    }

    function test_escape_assetCountBounds() public {
        vm.prank(address(account));
        vm.expectRevert(abi.encodeWithSelector(RecoveryEscapeHatch.InvalidAssetCount.selector, 0));
        escapeHatch.requestEscape(new RecoveryEscapeHatch.Asset[](0));
        vm.prank(address(account));
        vm.expectRevert(abi.encodeWithSelector(RecoveryEscapeHatch.InvalidAssetCount.selector, 65));
        escapeHatch.requestEscape(new RecoveryEscapeHatch.Asset[](65));
    }

    function test_escape_emptyBalancesAreSkipped() public {
        RecoveryEscapeHatch.Asset[] memory assets = new RecoveryEscapeHatch.Asset[](3);
        assets[0] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.ERC20, address(weth), 0);
        assets[1] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.ERC1155, address(multi), 999);
        assets[2] = RecoveryEscapeHatch.Asset(
            RecoveryEscapeHatch.AssetKind.ERC20, address(new RevertingContract()), 0
        );
        _request(assets);
        vm.warp(block.timestamp + 72 hours);
        vm.expectEmit(address(escapeHatch));
        emit RecoveryEscapeHatch.EscapeExecuted(address(account), recovery, 0);
        escapeHatch.executeEscape(address(account), assets);

        vm.deal(address(account), 0);
        assets = new RecoveryEscapeHatch.Asset[](1);
        _request(assets);
        vm.warp(block.timestamp + 72 hours);
        escapeHatch.executeEscape(address(account), assets);
    }

    function test_escape_destinationFixedAtRequest() public {
        RecoveryEscapeHatch.Asset[] memory assets = _assets();
        _request(assets);
        address newRecovery = makeAddr("new-recovery");
        _direct(
            address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.requestRecoveryChange, (newRecovery))
        );
        vm.warp(block.timestamp + 72 hours);
        escapeHatch.applyRecoveryChange(address(account));
        assertEq(escapeHatch.recoveryOf(address(account)), newRecovery);
        escapeHatch.executeEscape(address(account), assets);
        _assertEscaped();
    }

    function test_escape_ignoresPolicyGuardAndRegistry() public {
        assertFalse(guard.isPayee(address(account), recovery));
        vm.etch(address(registry), address(new RevertingContract()).code);
        RecoveryEscapeHatch.Asset[] memory assets = _assets();
        _request(assets);
        vm.warp(block.timestamp + 72 hours);
        escapeHatch.executeEscape(address(account), assets);
        _assertEscaped();
    }

    function test_escape_worksWithSecondKeyOffline() public {
        uint48 overrideUntil = uint48(block.timestamp + 1 hours);
        bytes memory overrideSig =
            _passkeyAssertion(validator.overrideDigest(address(account), 0, overrideUntil));
        vm.prank(stranger);
        validator.requestSecondKeyOverride(address(account), overrideUntil, overrideSig);
        vm.warp(block.timestamp + validator.OVERRIDE_DELAY() + 1);

        RecoveryEscapeHatch.Asset[] memory assets = _assets();
        PackedUserOperation memory op = _op(
            account,
            _execData(address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.requestEscape, (assets)))
        );
        _signClassical(op, _validUntil(), true, false);
        _submit(op);

        vm.warp(block.timestamp + escapeHatch.ESCAPE_DELAY());
        vm.prank(stranger);
        escapeHatch.executeEscape(address(account), assets);
        _assertEscaped();
    }

    function test_recoveryChange_timelock() public {
        address newRecovery = makeAddr("new-recovery");
        vm.startPrank(address(account));
        vm.expectRevert(RecoveryEscapeHatch.ZeroAddress.selector);
        escapeHatch.requestRecoveryChange(address(0));
        vm.expectRevert(
            abi.encodeWithSelector(RecoveryEscapeHatch.NoRecoveryChange.selector, address(account))
        );
        escapeHatch.cancelRecoveryChange();
        escapeHatch.requestRecoveryChange(newRecovery);
        vm.expectRevert(
            abi.encodeWithSelector(RecoveryEscapeHatch.RecoveryChangePending.selector, address(account))
        );
        escapeHatch.requestRecoveryChange(newRecovery);
        vm.stopPrank();

        RecoveryEscapeHatch.RecoveryChange memory change = escapeHatch.recoveryChangeOf(address(account));
        vm.expectRevert(
            abi.encodeWithSelector(RecoveryEscapeHatch.RecoveryChangeNotReady.selector, change.activeAt)
        );
        escapeHatch.applyRecoveryChange(address(account));

        vm.prank(address(account));
        escapeHatch.cancelRecoveryChange();
        vm.warp(block.timestamp + 72 hours);
        vm.expectRevert(
            abi.encodeWithSelector(RecoveryEscapeHatch.NoRecoveryChange.selector, address(account))
        );
        escapeHatch.applyRecoveryChange(address(account));
        assertEq(escapeHatch.recoveryOf(address(account)), recovery);
    }

    function test_uninstall_blockedWhileEscapePending() public {
        _request(_assets());
        _direct(
            address(guard),
            0,
            abi.encodeCall(
                PolicyGuard.scheduleModuleChange, (false, MODULE_TYPE_EXECUTOR, address(escapeHatch))
            )
        );
        vm.warp(block.timestamp + guard.MODULE_DELAY());
        vm.prank(address(entryPoint));
        vm.expectRevert(abi.encodeWithSelector(RecoveryEscapeHatch.EscapePending.selector, address(account)));
        account.uninstallModule(MODULE_TYPE_EXECUTOR, address(escapeHatch), "");

        _direct(address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.cancelEscape, ()));
        vm.prank(address(entryPoint));
        account.uninstallModule(MODULE_TYPE_EXECUTOR, address(escapeHatch), "");
        assertFalse(escapeHatch.isInitialized(address(account)));
        vm.prank(address(account));
        vm.expectRevert(abi.encodeWithSelector(RecoveryEscapeHatch.NotInstalled.selector, address(account)));
        escapeHatch.onUninstall("");
    }

    function test_reinstall_waitsTheRecoveryChangeDelay() public {
        _direct(
            address(guard),
            0,
            abi.encodeCall(
                PolicyGuard.scheduleModuleChange, (false, MODULE_TYPE_EXECUTOR, address(escapeHatch))
            )
        );
        _direct(
            address(guard),
            0,
            abi.encodeCall(
                PolicyGuard.scheduleModuleChange, (true, MODULE_TYPE_EXECUTOR, address(escapeHatch))
            )
        );
        vm.warp(block.timestamp + guard.MODULE_DELAY());
        vm.prank(address(entryPoint));
        account.uninstallModule(MODULE_TYPE_EXECUTOR, address(escapeHatch), "");

        address attackerRecovery = makeAddr("attacker-recovery");
        vm.prank(address(entryPoint));
        vm.expectRevert(
            abi.encodeWithSelector(
                RecoveryEscapeHatch.ReinstallTooSoon.selector, uint48(block.timestamp + 72 hours)
            )
        );
        account.installModule(MODULE_TYPE_EXECUTOR, address(escapeHatch), abi.encode(attackerRecovery));

        vm.warp(block.timestamp + 72 hours);
        vm.prank(address(entryPoint));
        account.installModule(MODULE_TYPE_EXECUTOR, address(escapeHatch), abi.encode(recovery));
        assertEq(escapeHatch.recoveryOf(address(account)), recovery);
    }
}
