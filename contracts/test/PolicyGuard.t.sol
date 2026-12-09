// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {
    Execution,
    IERC7579Execution,
    IERC7579Module,
    IERC7579Hook,
    MODULE_TYPE_VALIDATOR,
    MODULE_TYPE_EXECUTOR,
    MODULE_TYPE_HOOK
} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {ERC7579Utils, CallType, ExecType} from "@openzeppelin/contracts/account/utils/draft-ERC7579Utils.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";

import {BaseTest} from "./utils/BaseTest.sol";
import {PolicyGuard} from "../src/modules/PolicyGuard.sol";
import {HybridPQValidator} from "../src/modules/HybridPQValidator.sol";
import {RecoveryEscapeHatch} from "../src/modules/RecoveryEscapeHatch.sol";
import {VerifiedRegistry} from "../src/registry/VerifiedRegistry.sol";
import {SafeSwap} from "../src/swap/SafeSwap.sol";
import {TestAccount} from "./harness/TestAccount.sol";
import {MockERC721, MockERC1155, MockERC20} from "./mocks/MockTokens.sol";
import {RevertingContract} from "./mocks/SignatureCaller.sol";
import {Puller} from "./mocks/Puller.sol";

contract PolicyGuardTest is BaseTest {
    address internal payee = makeAddr("payee");
    address internal stranger = makeAddr("stranger");
    address internal drainer = makeAddr("drainer");
    MockERC721 internal nft;
    MockERC1155 internal multi;
    Puller internal puller;

    function setUp() public override {
        super.setUp();
        nft = new MockERC721();
        multi = new MockERC1155();
        puller = new Puller();
        nft.mint(address(account), 0);
        nft.mint(address(account), 1);
        multi.mint(address(account), 5, 10);
        _addPayee(payee);
    }

    function _guardCall(bytes memory data) internal {
        _direct(address(guard), 0, data);
    }

    function _scheduleModule(bool install, uint256 typeId, address module) internal {
        _guardCall(abi.encodeCall(PolicyGuard.scheduleModuleChange, (install, typeId, module)));
    }

    function test_module_typeAndInstallState() public {
        assertTrue(guard.isModuleType(MODULE_TYPE_HOOK));
        assertFalse(guard.isModuleType(MODULE_TYPE_VALIDATOR));
        assertTrue(guard.isInitialized(address(account)));
        vm.prank(address(account));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.AlreadyInstalled.selector, address(account)));
        guard.onInstall("");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.NotInstalled.selector, stranger));
        guard.scheduleAddressBookEntry(payee);
        vm.expectRevert(PolicyGuard.ZeroAddress.selector);
        new PolicyGuard(registry, address(0), address(escapeHatch));
    }

    function test_entry_unknownAndMalformedEntriesRefused() public {
        vm.startPrank(address(account));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.UnsupportedEntry.selector, bytes4(0)));
        guard.preCheck(address(entryPoint), 0, hex"01");
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.UnsupportedEntry.selector, bytes4(0xdeadbeef)));
        guard.preCheck(address(entryPoint), 0, hex"deadbeef");
        vm.expectRevert(PolicyGuard.MalformedCall.selector);
        guard.preCheck(
            address(entryPoint), 0, abi.encodePacked(IERC7579Execution.execute.selector, bytes8(0))
        );
        vm.expectRevert(PolicyGuard.MalformedCall.selector);
        guard.preCheck(
            address(entryPoint),
            0,
            abi.encodePacked(IERC7579Execution.execute.selector, bytes32(0), uint256(1 << 64))
        );
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.NotInstalled.selector, stranger));
        guard.preCheck(address(entryPoint), 0, abi.encodePacked(IERC7579Execution.execute.selector));
    }

    function test_entry_onlyEscapeHatchMayUseExecutorPath() public {
        bytes memory data = abi.encodeCall(IERC7579Execution.executeFromExecutor, (_batchMode(), ""));
        vm.startPrank(address(account));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.ExecutorNotAllowed.selector, stranger));
        guard.preCheck(stranger, 0, data);
        assertEq(guard.preCheck(address(escapeHatch), 0, data).length, 0);
        vm.stopPrank();
    }

    function test_entry_receiverCallbacksAllowedWithoutValue() public {
        bytes memory data = abi.encodeCall(IERC721Receiver.onERC721Received, (stranger, stranger, 1, ""));
        vm.startPrank(address(account));
        assertEq(guard.preCheck(address(nft), 0, data).length, 0);
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.UnsupportedEntry.selector, IERC721Receiver.onERC721Received.selector
            )
        );
        guard.preCheck(address(nft), 1, data);
        vm.stopPrank();
    }

    function test_mode_delegatecallRefused() public {
        bytes32 mode = _mode(ERC7579Utils.CALLTYPE_DELEGATECALL, ERC7579Utils.EXECTYPE_DEFAULT);
        vm.prank(address(entryPoint));
        vm.expectRevert(PolicyGuard.DelegateCallRefused.selector);
        account.execute(mode, abi.encodePacked(drainer, hex"12345678"));
    }

    function test_mode_unknownModesRefused() public {
        bytes32[3] memory modes = [
            _mode(CallType.wrap(0xFE), ERC7579Utils.EXECTYPE_DEFAULT),
            _mode(ERC7579Utils.CALLTYPE_SINGLE, ExecType.wrap(0x02)),
            _singleMode() | bytes32(uint256(0xAABBCCDD) << 176)
        ];
        for (uint256 i = 0; i < modes.length; ++i) {
            vm.prank(address(entryPoint));
            vm.expectRevert(abi.encodeWithSelector(PolicyGuard.UnsupportedMode.selector, modes[i]));
            account.execute(modes[i], abi.encodePacked(payee, uint256(0)));
        }
    }

    function test_mode_tryModeIsPoliced() public {
        bytes32 mode = _mode(ERC7579Utils.CALLTYPE_SINGLE, ERC7579Utils.EXECTYPE_TRY);
        vm.prank(address(entryPoint));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, stranger));
        account.execute(mode, abi.encodePacked(stranger, uint256(1 ether)));
        vm.prank(address(entryPoint));
        account.execute(mode, abi.encodePacked(payee, uint256(1 ether)));
        assertEq(payee.balance, 1 ether);
    }

    function test_selfCall_onlyScheduledModuleChanges() public {
        RecoveryEscapeHatch second = new RecoveryEscapeHatch();
        bytes memory install = abi.encodeCall(
            TestAccount.installModule, (MODULE_TYPE_EXECUTOR, address(second), abi.encode(recovery))
        );
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector, true, MODULE_TYPE_EXECUTOR, address(second)
            )
        );
        _direct(address(account), 0, install);
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector, true, MODULE_TYPE_EXECUTOR, address(second)
            )
        );
        _direct(address(0), 0, install);

        _scheduleModule(true, MODULE_TYPE_EXECUTOR, address(second));
        vm.warp(block.timestamp + guard.MODULE_DELAY());
        _direct(address(account), 0, install);
        assertTrue(account.isModuleInstalled(MODULE_TYPE_EXECUTOR, address(second), ""));

        vm.expectRevert(PolicyGuard.SelfCallRefused.selector);
        _direct(address(account), 1, install);
        vm.expectRevert(PolicyGuard.SelfCallRefused.selector);
        _direct(address(account), 0, abi.encodeCall(TestAccount.execute, (_singleMode(), "")));
        vm.expectRevert(PolicyGuard.SelfCallRefused.selector);
        _direct(address(account), 0, hex"0102");

        bytes memory uninstall =
            abi.encodeCall(TestAccount.uninstallModule, (MODULE_TYPE_EXECUTOR, address(second), ""));
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector, false, MODULE_TYPE_EXECUTOR, address(second)
            )
        );
        _direct(address(account), 0, uninstall);
    }

    function test_moduleChange_timelockWindowAndCancel() public {
        RecoveryEscapeHatch second = new RecoveryEscapeHatch();
        vm.prank(address(entryPoint));
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector, true, MODULE_TYPE_EXECUTOR, address(second)
            )
        );
        account.installModule(MODULE_TYPE_EXECUTOR, address(second), abi.encode(recovery));

        _scheduleModule(true, MODULE_TYPE_EXECUTOR, address(second));
        assertEq(
            guard.moduleChangeActiveAt(address(account), true, MODULE_TYPE_EXECUTOR, address(second)),
            block.timestamp + 48 hours
        );
        vm.expectRevert(PolicyGuard.ModuleChangeAlreadyScheduled.selector);
        _scheduleModule(true, MODULE_TYPE_EXECUTOR, address(second));

        vm.warp(block.timestamp + guard.MODULE_DELAY() - 1);
        vm.prank(address(entryPoint));
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector, true, MODULE_TYPE_EXECUTOR, address(second)
            )
        );
        account.installModule(MODULE_TYPE_EXECUTOR, address(second), abi.encode(recovery));

        vm.warp(block.timestamp + 1 + guard.MODULE_WINDOW() + 1);
        vm.prank(address(entryPoint));
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector, true, MODULE_TYPE_EXECUTOR, address(second)
            )
        );
        account.installModule(MODULE_TYPE_EXECUTOR, address(second), abi.encode(recovery));

        _scheduleModule(true, MODULE_TYPE_EXECUTOR, address(second));
        _guardCall(
            abi.encodeCall(PolicyGuard.cancelModuleChange, (true, MODULE_TYPE_EXECUTOR, address(second)))
        );
        vm.warp(block.timestamp + guard.MODULE_DELAY());
        vm.prank(address(entryPoint));
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector, true, MODULE_TYPE_EXECUTOR, address(second)
            )
        );
        account.installModule(MODULE_TYPE_EXECUTOR, address(second), abi.encode(recovery));
    }

    function test_moduleChange_uninstallGuardNeedsSchedule() public {
        vm.prank(address(account));
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector, false, MODULE_TYPE_HOOK, address(guard)
            )
        );
        guard.onUninstall("");

        _scheduleModule(false, MODULE_TYPE_HOOK, address(guard));
        vm.warp(block.timestamp + guard.MODULE_DELAY());
        vm.prank(address(entryPoint));
        account.uninstallModule(MODULE_TYPE_HOOK, address(guard), "");
        assertFalse(guard.isInitialized(address(account)));
        assertEq(account.hook(), address(0));
    }

    function test_moduleCalls_allowedWithoutValueOnly() public {
        _direct(address(registry), 0, abi.encodeCall(VerifiedRegistry.optOut, ()));
        _direct(address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.recoveryOf, (address(account))));
        _direct(address(validator), 0, abi.encodeCall(HybridPQValidator.getConfig, (address(account))));
    }

    function test_moduleCalls_valueAndInternalsRefused() public {
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.ValueToModuleRefused.selector, address(validator)));
        _direct(address(validator), 1, "");
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleInternalCallRefused.selector,
                address(validator),
                IERC7579Module.onUninstall.selector
            )
        );
        _direct(address(validator), 0, abi.encodeCall(IERC7579Module.onUninstall, ("")));
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleInternalCallRefused.selector,
                address(guard),
                IERC7579Hook.postCheck.selector
            )
        );
        _direct(address(guard), 0, abi.encodeCall(IERC7579Hook.postCheck, ("")));
        vm.expectRevert(
            abi.encodeWithSelector(
                PolicyGuard.ModuleInternalCallRefused.selector,
                address(escapeHatch),
                IERC7579Module.onInstall.selector
            )
        );
        _direct(address(escapeHatch), 0, abi.encodeCall(IERC7579Module.onInstall, ("")));
    }

    function test_approve_rules() public {
        vm.expectRevert(PolicyGuard.UnlimitedApproval.selector);
        _direct(address(token), 0, abi.encodeCall(IERC20.approve, (address(safeSwap), type(uint256).max)));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.SpenderNotAllowed.selector, drainer));
        _direct(address(token), 0, abi.encodeCall(IERC20.approve, (drainer, 1)));

        _direct(address(token), 0, abi.encodeCall(IERC20.approve, (address(safeSwap), 5 ether)));
        assertEq(token.allowance(address(account), address(safeSwap)), 5 ether);
        _direct(address(token), 0, abi.encodeCall(IERC20.approve, (drainer, 0)));
    }

    function test_approve_trustedContractsAfterTimelock() public {
        address router = makeAddr("router");
        _verifyInRegistry(VerifiedRegistry.Kind.CONTRACT, router);
        _direct(address(token), 0, abi.encodeCall(IERC20.approve, (router, 1 ether)));

        address mine = makeAddr("my-contract");
        _guardCall(abi.encodeCall(PolicyGuard.scheduleContract, (mine)));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.SpenderNotAllowed.selector, mine));
        _direct(address(token), 0, abi.encodeCall(IERC20.approve, (mine, 1 ether)));
        vm.warp(block.timestamp + guard.LIST_DELAY());
        _direct(address(token), 0, abi.encodeCall(IERC20.approve, (mine, 1 ether)));
        assertTrue(guard.isTrustedContract(address(account), mine));

        _guardCall(abi.encodeCall(PolicyGuard.removeContract, (mine)));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.SpenderNotAllowed.selector, mine));
        _direct(address(token), 0, abi.encodeCall(IERC20.approve, (mine, 1 ether)));
    }

    function test_approve_nftTokenIdZeroIsNotARevoke() public {
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.SpenderNotAllowed.selector, drainer));
        _direct(address(nft), 0, abi.encodeCall(IERC721.approve, (drainer, 0)));
        _direct(address(nft), 0, abi.encodeCall(IERC721.approve, (address(0), 0)));
    }

    function test_increaseDecreaseAllowance() public {
        bytes4 inc = bytes4(keccak256("increaseAllowance(address,uint256)"));
        bytes4 dec = bytes4(keccak256("decreaseAllowance(address,uint256)"));
        address router = makeAddr("router");
        _addContract(router);
        vm.mockCall(address(token), abi.encodeWithSelector(inc), abi.encode(true));
        vm.mockCall(address(token), abi.encodeWithSelector(dec), abi.encode(true));

        vm.expectRevert(PolicyGuard.UnlimitedApproval.selector);
        _direct(address(token), 0, abi.encodeWithSelector(inc, router, type(uint256).max));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.SpenderNotAllowed.selector, drainer));
        _direct(address(token), 0, abi.encodeWithSelector(inc, drainer, 1));
        _direct(address(token), 0, abi.encodeWithSelector(inc, drainer, 0));
        _direct(address(token), 0, abi.encodeWithSelector(inc, router, 1));
        _direct(address(token), 0, abi.encodeWithSelector(dec, drainer, 1));
    }

    function test_allowanceContractApprove() public {
        bytes4 sel = bytes4(keccak256("approve(address,address,uint160,uint48)"));
        address permitContract = makeAddr("permit-contract");
        vm.etch(permitContract, hex"00");
        _verifyInRegistry(VerifiedRegistry.Kind.CONTRACT, permitContract);

        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.SpenderNotAllowed.selector, drainer));
        _direct(
            permitContract, 0, abi.encodeWithSelector(sel, address(token), drainer, uint160(1), uint48(0))
        );
        vm.expectRevert(PolicyGuard.UnlimitedApproval.selector);
        _direct(
            permitContract,
            0,
            abi.encodeWithSelector(sel, address(token), address(safeSwap), type(uint160).max, uint48(0))
        );
        _direct(
            permitContract, 0, abi.encodeWithSelector(sel, address(token), drainer, uint160(0), uint48(0))
        );
        _direct(
            permitContract,
            0,
            abi.encodeWithSelector(sel, address(token), address(safeSwap), uint160(1), uint48(0))
        );
    }

    function test_setApprovalForAll_rules() public {
        address operator = makeAddr("operator");
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.OperatorNotAllowed.selector, operator));
        _direct(address(nft), 0, abi.encodeCall(IERC721.setApprovalForAll, (operator, true)));

        _guardCall(abi.encodeCall(PolicyGuard.scheduleOperator, (operator)));
        vm.warp(block.timestamp + guard.LIST_DELAY());
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.OperatorNotAllowed.selector, operator));
        _direct(address(nft), 0, abi.encodeCall(IERC721.setApprovalForAll, (operator, true)));

        _verifyInRegistry(VerifiedRegistry.Kind.OPERATOR, operator);
        _direct(address(nft), 0, abi.encodeCall(IERC721.setApprovalForAll, (operator, true)));
        assertTrue(nft.isApprovedForAll(address(account), operator));
        _direct(address(nft), 0, abi.encodeCall(IERC721.setApprovalForAll, (drainer, false)));

        _guardCall(abi.encodeCall(PolicyGuard.removeOperator, (operator)));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.OperatorNotAllowed.selector, operator));
        _direct(address(nft), 0, abi.encodeCall(IERC721.setApprovalForAll, (operator, true)));
    }

    function test_setApprovalForAll_registryOnlyIsNotEnough() public {
        address operator = makeAddr("operator");
        _verifyInRegistry(VerifiedRegistry.Kind.OPERATOR, operator);
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.OperatorNotAllowed.selector, operator));
        _direct(address(nft), 0, abi.encodeCall(IERC721.setApprovalForAll, (operator, true)));
    }

    function test_setApprovalForAll_optedOutUsesPrivateList() public {
        address operator = makeAddr("operator");
        _direct(address(registry), 0, abi.encodeCall(VerifiedRegistry.optOut, ()));
        _guardCall(abi.encodeCall(PolicyGuard.scheduleOperator, (operator)));
        vm.warp(block.timestamp + guard.LIST_DELAY());
        _direct(address(nft), 0, abi.encodeCall(IERC721.setApprovalForAll, (operator, true)));
    }

    function test_setApprovalForAll_refusedWhenRegistryIsGone() public {
        address operator = makeAddr("operator");
        _verifyInRegistry(VerifiedRegistry.Kind.OPERATOR, operator);
        _guardCall(abi.encodeCall(PolicyGuard.scheduleOperator, (operator)));
        vm.warp(block.timestamp + guard.LIST_DELAY());
        vm.etch(address(registry), address(new RevertingContract()).code);
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.OperatorNotAllowed.selector, operator));
        _direct(address(nft), 0, abi.encodeCall(IERC721.setApprovalForAll, (operator, true)));
    }

    function test_transfer_addressBookRules() public {
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (payee, 1 ether)));
        assertEq(token.balanceOf(payee), 1 ether);
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, stranger));
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (stranger, 1)));
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (stranger, 0)));

        address fresh = makeAddr("fresh-payee");
        _guardCall(abi.encodeCall(PolicyGuard.scheduleAddressBookEntry, (fresh)));
        vm.warp(block.timestamp + guard.LIST_DELAY() - 1);
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, fresh));
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (fresh, 1)));
        vm.warp(block.timestamp + 1);
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (fresh, 1)));

        _guardCall(abi.encodeCall(PolicyGuard.removeAddressBookEntry, (fresh)));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, fresh));
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (fresh, 1)));
    }

    function test_native_addressBookRules() public {
        _direct(payee, 1 ether, "");
        assertEq(payee.balance, 1 ether);
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, stranger));
        _direct(stranger, 1, "");
        _direct(stranger, 0, "");
        vm.expectRevert(
            abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, address(token))
        );
        _direct(address(token), 1, abi.encodeCall(IERC20.transfer, (payee, 0)));
    }

    function test_normalMode_dailyBudgetForNewRecipients() public {
        _guardCall(abi.encodeCall(PolicyGuard.setNewRecipientLimit, (address(token), 2 ether)));
        vm.warp(block.timestamp + guard.LIST_DELAY());
        _guardCall(abi.encodeCall(PolicyGuard.requestNormalMode, ()));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, stranger));
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (stranger, 1 ether)));

        vm.warp(block.timestamp + guard.LIST_DELAY());
        assertTrue(guard.isNormalMode(address(account)));
        vm.expectRevert(PolicyGuard.AlreadyNormalMode.selector);
        _guardCall(abi.encodeCall(PolicyGuard.requestNormalMode, ()));

        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (stranger, 1.5 ether)));
        vm.expectRevert(
            abi.encodeWithSelector(PolicyGuard.NewRecipientLimitExceeded.selector, address(token))
        );
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (drainer, 1 ether)));
        (uint256 limit, uint256 spent) = guard.newRecipientLimitOf(address(account), address(token));
        assertEq(limit, 2 ether);
        assertEq(spent, 1.5 ether);

        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.NewRecipientLimitExceeded.selector, address(0)));
        _direct(stranger, 1, "");

        vm.warp(block.timestamp + 1 days);
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (drainer, 2 ether)));

        _guardCall(abi.encodeCall(PolicyGuard.setNewRecipientLimit, (address(token), 1 ether)));
        (limit,) = guard.newRecipientLimitOf(address(account), address(token));
        assertEq(limit, 1 ether, "lowering is immediate");

        _guardCall(abi.encodeCall(PolicyGuard.useStrictMode, ()));
        assertFalse(guard.isNormalMode(address(account)));
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, stranger));
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (stranger, 1)));
    }

    function test_transferFrom_ownTokensRefused() public {
        vm.expectRevert(PolicyGuard.OwnTokensTransferFrom.selector);
        _direct(address(token), 0, abi.encodeCall(IERC20.transferFrom, (address(account), payee, 1)));
        vm.expectRevert(PolicyGuard.OwnTokensTransferFrom.selector);
        _direct(address(nft), 0, abi.encodeCall(IERC721.transferFrom, (address(account), payee, 0)));

        token.mint(stranger, 5 ether);
        vm.prank(stranger);
        token.approve(address(account), 5 ether);
        _direct(address(token), 0, abi.encodeCall(IERC20.transferFrom, (stranger, drainer, 5 ether)));
        assertEq(token.balanceOf(drainer), 5 ether);
    }

    function test_nftTransfers_needAddressBook() public {
        bytes4 safe3 = bytes4(keccak256("safeTransferFrom(address,address,uint256)"));
        bytes4 safe4 = bytes4(keccak256("safeTransferFrom(address,address,uint256,bytes)"));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, stranger));
        _direct(address(nft), 0, abi.encodeWithSelector(safe3, address(account), stranger, 0));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, stranger));
        _direct(address(nft), 0, abi.encodeWithSelector(safe4, address(account), stranger, 0, ""));
        _direct(address(nft), 0, abi.encodeWithSelector(safe3, address(account), payee, 0));
        _direct(address(nft), 0, abi.encodeWithSelector(safe4, address(account), payee, 1, ""));
        assertEq(nft.ownerOf(1), payee);
    }

    function test_multiTokenTransfers_needAddressBook() public {
        uint256[] memory ids = new uint256[](1);
        uint256[] memory amounts = new uint256[](1);
        ids[0] = 5;
        amounts[0] = 1;
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, stranger));
        _direct(
            address(multi), 0, abi.encodeCall(multi.safeTransferFrom, (address(account), stranger, 5, 1, ""))
        );
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, stranger));
        _direct(
            address(multi),
            0,
            abi.encodeCall(multi.safeBatchTransferFrom, (address(account), stranger, ids, amounts, ""))
        );
        _direct(
            address(multi), 0, abi.encodeCall(multi.safeTransferFrom, (address(account), stranger, 5, 0, ""))
        );
        _direct(
            address(multi), 0, abi.encodeCall(multi.safeTransferFrom, (address(account), payee, 5, 2, ""))
        );
        _direct(
            address(multi),
            0,
            abi.encodeCall(multi.safeBatchTransferFrom, (address(account), payee, ids, amounts, ""))
        );
        assertEq(multi.balanceOf(payee, 5), 3);
    }

    function test_operatorTransfersOfOthersAssetsAllowed() public {
        nft.mint(stranger, 9);
        vm.prank(stranger);
        nft.setApprovalForAll(address(account), true);
        bytes4 safe3 = bytes4(keccak256("safeTransferFrom(address,address,uint256)"));
        _direct(address(nft), 0, abi.encodeWithSelector(safe3, stranger, drainer, 9));
        assertEq(nft.ownerOf(9), drainer);
    }

    function test_unknownSelectors_needTrustedTarget() public {
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.ContractNotAllowed.selector, address(puller)));
        _direct(address(puller), 0, abi.encodeCall(Puller.ping, ()));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.ContractNotAllowed.selector, address(puller)));
        _direct(address(puller), 0, hex"01");

        _verifyInRegistry(VerifiedRegistry.Kind.CONTRACT, address(puller));
        _direct(address(puller), 0, abi.encodeCall(Puller.ping, ()));

        vm.expectRevert(
            abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, address(puller))
        );
        _direct(address(puller), 1, abi.encodeCall(Puller.ping, ()));

        _direct(address(registry), 0, abi.encodeCall(VerifiedRegistry.optOut, ()));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.ContractNotAllowed.selector, address(puller)));
        _direct(address(puller), 0, abi.encodeCall(Puller.ping, ()));

        _addContract(address(puller));
        _direct(address(puller), 0, abi.encodeCall(Puller.ping, ()));
    }

    function test_userContractsSurviveRegistryOutage() public {
        _addContract(address(puller));
        vm.etch(address(registry), address(new RevertingContract()).code);
        _direct(address(puller), 0, abi.encodeCall(Puller.ping, ()));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.ContractNotAllowed.selector, address(weth)));
        _direct(address(weth), 0, abi.encodeWithSignature("deposit()"));
    }

    function test_safeSwap_onlySwapCallsReachIt() public {
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.ContractNotAllowed.selector, address(safeSwap)));
        _direct(address(safeSwap), 1 ether, "");
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.ContractNotAllowed.selector, address(safeSwap)));
        _direct(address(safeSwap), 0, abi.encodeCall(SafeSwap.revokeSigner, ()));
        assertEq(address(safeSwap).balance, 0);
    }

    function test_cap_nativeDailyCap() public {
        _guardCall(abi.encodeCall(PolicyGuard.setDailyCap, (address(0), true, 1 ether)));
        _direct(payee, 0.6 ether, "");
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.DailyCapExceeded.selector, address(0)));
        _direct(payee, 0.6 ether, "");
        (bool enabled, uint256 limit, uint256 spent) = guard.dailyCapOf(address(account), address(0));
        assertTrue(enabled);
        assertEq(limit, 1 ether);
        assertEq(spent, 0.6 ether);
        vm.warp(block.timestamp + 1 days);
        _direct(payee, 0.6 ether, "");
    }

    function test_cap_countsWholeBatchAndIndirectPulls() public {
        _guardCall(abi.encodeCall(PolicyGuard.setDailyCap, (address(token), true, 10 ether)));
        Execution[] memory batch = new Execution[](2);
        batch[0] = Execution(address(token), 0, abi.encodeCall(IERC20.transfer, (payee, 6 ether)));
        batch[1] = Execution(address(token), 0, abi.encodeCall(IERC20.transfer, (payee, 6 ether)));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.DailyCapExceeded.selector, address(token)));
        _directBatch(batch);

        _addContract(address(puller));
        batch[0] = Execution(address(token), 0, abi.encodeCall(IERC20.approve, (address(puller), 50 ether)));
        batch[1] = Execution(
            address(puller),
            0,
            abi.encodeCall(Puller.pull, (IERC20(address(token)), address(account), 50 ether))
        );
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.DailyCapExceeded.selector, address(token)));
        _directBatch(batch);
    }

    function test_cap_tightenNowLoosenLater() public {
        _guardCall(abi.encodeCall(PolicyGuard.setDailyCap, (address(token), true, 10 ether)));
        _guardCall(abi.encodeCall(PolicyGuard.setDailyCap, (address(token), true, 20 ether)));
        (, uint256 limit,) = guard.dailyCapOf(address(account), address(token));
        assertEq(limit, 10 ether, "raise waits");
        vm.warp(block.timestamp + guard.LIST_DELAY());
        (, limit,) = guard.dailyCapOf(address(account), address(token));
        assertEq(limit, 20 ether);

        _guardCall(abi.encodeCall(PolicyGuard.setDailyCap, (address(token), true, 5 ether)));
        (, limit,) = guard.dailyCapOf(address(account), address(token));
        assertEq(limit, 5 ether, "lowering is immediate");

        _guardCall(abi.encodeCall(PolicyGuard.setDailyCap, (address(token), false, 0)));
        bool enabled;
        (enabled,,) = guard.dailyCapOf(address(account), address(token));
        assertTrue(enabled, "removal waits");
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.CapStillActive.selector, address(token)));
        _guardCall(abi.encodeCall(PolicyGuard.pruneCappedAsset, (address(token))));
        vm.warp(block.timestamp + guard.LIST_DELAY());
        (enabled,,) = guard.dailyCapOf(address(account), address(token));
        assertFalse(enabled);
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (payee, 100 ether)));
        _guardCall(abi.encodeCall(PolicyGuard.pruneCappedAsset, (address(token))));
        assertEq(guard.cappedAssets(address(account)).length, 0);
    }

    function test_cap_assetLimit() public {
        for (uint256 i = 0; i < guard.MAX_CAPPED_ASSETS(); ++i) {
            _guardCall(abi.encodeCall(PolicyGuard.setDailyCap, (address(uint160(0x1000 + i)), true, 1)));
        }
        vm.expectRevert(PolicyGuard.TooManyCappedAssets.selector);
        _guardCall(abi.encodeCall(PolicyGuard.setDailyCap, (address(token), true, 1)));
        _guardCall(abi.encodeCall(PolicyGuard.setDailyCap, (address(uint160(0x1000)), true, 0)));
    }

    function test_cap_brokenTokenBalanceCountsAsZero() public {
        RevertingContract broken = new RevertingContract();
        _guardCall(abi.encodeCall(PolicyGuard.setDailyCap, (address(broken), true, 1)));
        _direct(payee, 1 ether, "");
    }

    function test_lists_validation() public {
        vm.expectRevert(PolicyGuard.ZeroAddress.selector);
        _guardCall(abi.encodeCall(PolicyGuard.scheduleAddressBookEntry, (address(0))));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.AlreadyListed.selector, payee));
        _guardCall(abi.encodeCall(PolicyGuard.scheduleAddressBookEntry, (payee)));
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.NotListed.selector, stranger));
        _guardCall(abi.encodeCall(PolicyGuard.removeAddressBookEntry, (stranger)));
        assertTrue(guard.isPayee(address(account), payee));
        assertFalse(guard.isPayee(address(account), stranger));
        assertEq(guard.contractActiveAt(address(account), stranger), 0);
        assertEq(guard.operatorActiveAt(address(account), stranger), 0);
    }

    function testFuzz_strictModeRefusesNewRecipients(address to, uint96 amount) public {
        vm.assume(to != payee && to != address(safeSwap) && to != address(0) && to != address(account));
        vm.assume(amount > 0);
        vm.expectRevert(abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, to));
        _direct(address(token), 0, abi.encodeCall(IERC20.transfer, (to, amount)));
    }

    function testFuzz_approvalsNeverUnlimitedOrUntrusted(address spender, uint256 amount) public {
        vm.assume(spender != address(0) && spender != address(safeSwap) && amount != 0);
        vm.expectRevert();
        _direct(address(token), 0, abi.encodeCall(IERC20.approve, (spender, amount)));
        assertEq(token.allowance(address(account), spender), 0);
    }

    function test_malformedTokenCallsRefused() public {
        vm.expectRevert(PolicyGuard.MalformedCall.selector);
        _direct(
            address(token), 0, abi.encodePacked(IERC20.approve.selector, uint256(uint160(address(safeSwap))))
        );
        vm.expectRevert(PolicyGuard.MalformedCall.selector);
        _direct(address(token), 0, abi.encodePacked(IERC20.approve.selector, uint256(1) << 170, uint256(1)));
        vm.expectRevert();
        _direct(address(guard), 0, "");
    }
}
