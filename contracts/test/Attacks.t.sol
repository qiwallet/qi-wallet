// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {
    Execution,
    MODULE_TYPE_HOOK,
    MODULE_TYPE_EXECUTOR
} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {ERC7579Utils} from "@openzeppelin/contracts/account/utils/draft-ERC7579Utils.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

import {BaseTest} from "./utils/BaseTest.sol";
import {HybridPQValidator} from "../src/modules/HybridPQValidator.sol";
import {PolicyGuard} from "../src/modules/PolicyGuard.sol";
import {RecoveryEscapeHatch} from "../src/modules/RecoveryEscapeHatch.sol";
import {SafeSwap} from "../src/swap/SafeSwap.sol";
import {VerifiedRegistry} from "../src/registry/VerifiedRegistry.sol";
import {TypedDataClassifier} from "../src/libraries/TypedDataClassifier.sol";
import {TestAccount} from "./harness/TestAccount.sol";
import {MockERC721} from "./mocks/MockTokens.sol";
import {MockVenueAdapter, KeepFundsAdapter} from "./mocks/MockAdapters.sol";
import {SignatureCaller} from "./mocks/SignatureCaller.sol";

/// @notice Each test is one attack from the threat model, run through the whole stack: a signed user
/// operation, the EntryPoint, the validator, the policy hook and the target.
contract AttacksTest is BaseTest {
    address internal drainer = makeAddr("drainer");
    address internal payee = makeAddr("payee");
    MockERC721 internal nft;
    SignatureCaller internal permitContract;

    function setUp() public override {
        super.setUp();
        nft = new MockERC721();
        nft.mint(address(account), 1);
        permitContract = new SignatureCaller();
        _addPayee(payee);
    }

    function _signed(bytes memory callData) internal view returns (PackedUserOperation memory op) {
        op = _op(account, callData);
        _signClassical(op, _validUntil(), true, true);
    }

    function _attack(bytes memory callData, bytes memory expectedError) internal {
        PackedUserOperation memory op = _signed(callData);
        vm.expectRevert(expectedError);
        _submit(op);
    }

    function _permitSignature(bytes memory preimage, bytes32 domain)
        internal
        view
        returns (bytes32 hash, bytes memory sig)
    {
        hash = MessageHashUtils.toTypedDataHash(domain, keccak256(preimage));
        bytes memory context = abi.encode(domain, preimage);
        uint48 validUntil = _validUntil();
        bytes32 digest = validator.signatureDigest(address(account), hash, 1, keccak256(context), validUntil);
        sig = abi.encodePacked(
            address(validator),
            abi.encode(uint8(1), context, validUntil, _passkeyAssertion(digest), _ecdsa(secondKeyPk, digest))
        );
    }

    function test_attack_unlimitedApprove() public {
        _attack(
            _execData(
                address(token), 0, abi.encodeCall(IERC20.approve, (address(safeSwap), type(uint256).max))
            ),
            abi.encodeWithSelector(PolicyGuard.UnlimitedApproval.selector)
        );
        _attack(
            _execData(address(token), 0, abi.encodeCall(IERC20.approve, (drainer, 1_000 ether))),
            abi.encodeWithSelector(PolicyGuard.SpenderNotAllowed.selector, drainer)
        );
    }

    function test_attack_setApprovalForAllToUnknownOperator() public {
        _attack(
            _execData(address(nft), 0, abi.encodeCall(IERC721.setApprovalForAll, (drainer, true))),
            abi.encodeWithSelector(PolicyGuard.OperatorNotAllowed.selector, drainer)
        );
    }

    function test_attack_allowancePermitPhishingThroughERC1271() public view {
        bytes32 details = keccak256(
            abi.encode(
                keccak256("PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)"),
                address(token),
                type(uint160).max,
                type(uint48).max,
                uint48(0)
            )
        );
        bytes memory permit = abi.encode(
            TypedDataClassifier.ALLOWANCE_PERMIT_SINGLE_TYPEHASH, details, drainer, block.timestamp + 1 days
        );
        (bytes32 hash, bytes memory sig) = _permitSignature(permit, keccak256("permit contract domain"));
        assertFalse(
            permitContract.check(address(account), hash, sig), "even a co-signed phishing permit is refused"
        );
    }

    function test_attack_tokenPermitSignature() public view {
        bytes memory permit = abi.encode(
            TypedDataClassifier.TOKEN_PERMIT_TYPEHASH,
            address(account),
            drainer,
            type(uint256).max,
            0,
            block.timestamp + 1 days
        );
        (bytes32 hash, bytes memory sig) = _permitSignature(permit, keccak256("token domain"));
        assertFalse(permitContract.check(address(account), hash, sig));
    }

    function test_attack_transferToFreshAddressInStrictMode() public {
        _attack(
            _execData(address(token), 0, abi.encodeCall(IERC20.transfer, (drainer, 1 ether))),
            abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, drainer)
        );
        _attack(
            _execData(drainer, 1 ether, ""),
            abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, drainer)
        );
    }

    function test_attack_addressBookEntryYoungerThan24Hours() public {
        _runOp(_execData(address(guard), 0, abi.encodeCall(PolicyGuard.scheduleAddressBookEntry, (drainer))));
        vm.warp(block.timestamp + 23 hours);
        _attack(
            _execData(address(token), 0, abi.encodeCall(IERC20.transfer, (drainer, 1 ether))),
            abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, drainer)
        );
        _runOp(_execData(address(guard), 0, abi.encodeCall(PolicyGuard.removeAddressBookEntry, (drainer))));
        vm.warp(block.timestamp + 2 hours);
        _attack(
            _execData(address(token), 0, abi.encodeCall(IERC20.transfer, (drainer, 1 ether))),
            abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, drainer)
        );
    }

    function test_attack_addressPoisoningLookalike() public {
        address lookalike = address(uint160(payee) ^ (uint160(1) << 80));
        _attack(
            _execData(address(token), 0, abi.encodeCall(IERC20.transfer, (lookalike, 1 ether))),
            abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, lookalike)
        );
    }

    function test_attack_transferFromOwnTokens() public {
        _attack(
            _execData(
                address(token), 0, abi.encodeCall(IERC20.transferFrom, (address(account), drainer, 1 ether))
            ),
            abi.encodeWithSelector(PolicyGuard.OwnTokensTransferFrom.selector)
        );
    }

    function test_attack_delegatecall() public {
        bytes memory callData = abi.encodeCall(
            TestAccount.execute,
            (
                _mode(ERC7579Utils.CALLTYPE_DELEGATECALL, ERC7579Utils.EXECTYPE_DEFAULT),
                abi.encodePacked(drainer, hex"deadbeef")
            )
        );
        _attack(callData, abi.encodeWithSelector(PolicyGuard.DelegateCallRefused.selector));
    }

    function test_attack_drainHiddenInsideBatch() public {
        Execution[] memory batch = new Execution[](2);
        batch[0] = Execution(address(token), 0, abi.encodeCall(IERC20.transfer, (payee, 1 ether)));
        batch[1] = Execution(address(token), 0, abi.encodeCall(IERC20.approve, (drainer, 1 ether)));
        _attack(
            _execBatchData(batch), abi.encodeWithSelector(PolicyGuard.SpenderNotAllowed.selector, drainer)
        );
    }

    function test_attack_replayAcrossChainAccountAndNonce() public {
        PackedUserOperation memory op = _signed(_execData(payee, 0, ""));
        PackedUserOperation memory sameOp = op;
        _submit(op);
        _expectFailedOp("AA25 invalid account nonce");
        _submit(sameOp);

        PackedUserOperation memory fresh = _signed(_execData(payee, 0, ""));
        TestAccount twin = _deployAccount(passkeyX, passkeyY, secondKey, recovery);
        PackedUserOperation memory onTwin = _op(twin, fresh.callData);
        onTwin.signature = fresh.signature;
        _expectFailedOp("AA24 signature error");
        _submit(onTwin);

        vm.chainId(46630);
        _expectFailedOp("AA24 signature error");
        _submit(fresh);
    }

    function test_attack_expiredSignature() public {
        PackedUserOperation memory op = _op(account, _execData(payee, 0, ""));
        _signClassical(op, uint48(block.timestamp + 30), true, true);
        vm.warp(block.timestamp + 31);
        _expectFailedOp("AA22 expired or not due");
        _submit(op);
    }

    function test_attack_secondKeyOnlySignature() public {
        PackedUserOperation memory op = _op(account, _execData(payee, 1 ether, ""));
        _signClassical(op, _validUntil(), false, true);
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_attack_passkeyOnlyWithoutOverride() public {
        PackedUserOperation memory op = _op(account, _execData(payee, 1 ether, ""));
        _signClassical(op, _validUntil(), true, false);
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_attack_classicalSignatureAfterQuantumSwitch() public {
        bytes memory publicKey = _pqPublicKey(pqSigner);
        bytes32 commitment = validator.commitmentOf(mlDsa65, publicKey);
        bytes memory proof =
            _pqSign(pqKey, validator.pqKeyProofDigest(address(account), mlDsa65, commitment, 0));
        _runOp(
            _execData(
                address(validator),
                0,
                abi.encodeCall(
                    HybridPQValidator.requestChange,
                    (HybridPQValidator.ChangeKind.QUANTUM_SWITCH, abi.encode(publicKey, proof))
                )
            )
        );
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        validator.executeChange(
            address(account), HybridPQValidator.ChangeKind.QUANTUM_SWITCH, abi.encode(mlDsa65, commitment)
        );

        PackedUserOperation memory op = _op(account, _execData(payee, 1 ether, ""));
        _signClassical(op, _validUntil(), true, true);
        _expectFailedOp("AA24 signature error");
        _submit(op);
        _runQuantumOp(_execData(payee, 1 ether, ""));
        assertEq(payee.balance, 1 ether);
    }

    function test_attack_timelockSkipping() public {
        address attackerSecondKey = makeAddr("attacker-second-key");
        _runOp(
            _execData(
                address(validator),
                0,
                abi.encodeCall(
                    HybridPQValidator.requestChange,
                    (HybridPQValidator.ChangeKind.SET_SECOND_KEY, abi.encode(attackerSecondKey))
                )
            )
        );
        vm.warp(block.timestamp + 47 hours);
        vm.expectRevert();
        validator.executeChange(
            address(account), HybridPQValidator.ChangeKind.SET_SECOND_KEY, abi.encode(attackerSecondKey)
        );

        _attack(
            abi.encodeCall(TestAccount.uninstallModule, (MODULE_TYPE_HOOK, address(guard), "")),
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector, false, MODULE_TYPE_HOOK, address(guard)
            )
        );

        _runOp(
            _execData(address(guard), 0, abi.encodeCall(PolicyGuard.setDailyCap, (address(0), true, 1 ether)))
        );
        _runOp(_execData(address(guard), 0, abi.encodeCall(PolicyGuard.setDailyCap, (address(0), false, 0))));
        _attack(
            _execData(payee, 2 ether, ""),
            abi.encodeWithSelector(PolicyGuard.DailyCapExceeded.selector, address(0))
        );

        vm.prank(registryOwner);
        registry.scheduleAddition(VerifiedRegistry.Kind.OPERATOR, drainer, "");
        vm.warp(block.timestamp + 47 hours);
        assertFalse(registry.isVerified(VerifiedRegistry.Kind.OPERATOR, drainer));
    }

    function test_attack_bothKeysStolenStillCannotDrainQuickly() public {
        _attack(
            _execData(address(token), 0, abi.encodeCall(IERC20.transfer, (drainer, 1_000 ether))),
            abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, drainer)
        );
        _runOp(_execData(address(guard), 0, abi.encodeCall(PolicyGuard.scheduleAddressBookEntry, (drainer))));
        _runOp(_execData(address(guard), 0, abi.encodeCall(PolicyGuard.removeAddressBookEntry, (drainer))));
        vm.warp(block.timestamp + 1 days);
        _attack(
            _execData(address(token), 0, abi.encodeCall(IERC20.transfer, (drainer, 1_000 ether))),
            abi.encodeWithSelector(PolicyGuard.RecipientNotInAddressBook.selector, drainer)
        );
    }

    function test_attack_maliciousSafeSwapAdapter() public {
        KeepFundsAdapter bad = new KeepFundsAdapter();
        _verifyInRegistry(VerifiedRegistry.Kind.VENUE_ADAPTER, address(bad));
        Execution[] memory batch = new Execution[](2);
        batch[0] =
            Execution(address(token), 0, abi.encodeCall(IERC20.approve, (address(safeSwap), 100 ether)));
        SafeSwap.Attestation memory none;
        batch[1] = Execution(
            address(safeSwap),
            0,
            abi.encodeCall(
                SafeSwap.swap,
                (SafeSwap.SwapRequest(address(bad), address(token), 100 ether, address(usdg), 1, ""), none)
            )
        );
        uint256 before = token.balanceOf(address(account));
        _attack(_execBatchData(batch), abi.encodeWithSelector(SafeSwap.NothingReceived.selector));
        assertEq(token.balanceOf(address(account)), before);
    }

    function test_attack_safeSwapAttestationReplayAndExpiry() public {
        MockVenueAdapter adapter = new MockVenueAdapter();
        token.mint(address(adapter), 1_000 ether);
        usdg.mint(address(account), 100 ether);
        _verifyInRegistry(VerifiedRegistry.Kind.VENUE_ADAPTER, address(adapter));

        uint64 expiry = uint64(block.timestamp + 5 minutes);
        bytes32 digest = safeSwap.attestationDigest(address(account), address(token), 1, 77, expiry);
        SafeSwap.Attestation memory att = SafeSwap.Attestation(1, 77, expiry, _ecdsa(attestorKey, digest));
        Execution[] memory batch = new Execution[](2);
        batch[0] = Execution(address(usdg), 0, abi.encodeCall(IERC20.approve, (address(safeSwap), 10 ether)));
        batch[1] = Execution(
            address(safeSwap),
            0,
            abi.encodeCall(
                SafeSwap.swap,
                (SafeSwap.SwapRequest(address(adapter), address(usdg), 10 ether, address(token), 1, ""), att)
            )
        );
        _runOp(_execBatchData(batch));
        _attack(_execBatchData(batch), abi.encodeWithSelector(SafeSwap.NonceUsed.selector, 77));

        att.nonce = 78;
        att.signature =
            _ecdsa(attestorKey, safeSwap.attestationDigest(address(account), address(token), 1, 78, expiry));
        batch[1].callData = abi.encodeCall(
            SafeSwap.swap,
            (SafeSwap.SwapRequest(address(adapter), address(usdg), 10 ether, address(token), 1, ""), att)
        );
        vm.warp(expiry + 1);
        _attack(_execBatchData(batch), abi.encodeWithSelector(SafeSwap.AttestationExpired.selector));
    }

    function test_attack_escapeHatchExecutedEarly() public {
        RecoveryEscapeHatch.Asset[] memory assets = new RecoveryEscapeHatch.Asset[](1);
        assets[0] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.NATIVE, address(0), 0);
        _runOp(
            _execData(address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.requestEscape, (assets)))
        );
        vm.warp(block.timestamp + 71 hours);
        vm.prank(drainer);
        vm.expectRevert(
            abi.encodeWithSelector(
                RecoveryEscapeHatch.EscapeNotReady.selector, uint48(block.timestamp + 1 hours)
            )
        );
        escapeHatch.executeEscape(address(account), assets);
    }

    function test_attack_escapeHatchWorksWithSecondKeyOffline() public {
        uint48 overrideUntil = uint48(block.timestamp + 1 hours);
        bytes memory overrideSig =
            _passkeyAssertion(validator.overrideDigest(address(account), 0, overrideUntil));
        validator.requestSecondKeyOverride(address(account), overrideUntil, overrideSig);
        vm.warp(block.timestamp + validator.OVERRIDE_DELAY() + 1);

        RecoveryEscapeHatch.Asset[] memory assets = new RecoveryEscapeHatch.Asset[](2);
        assets[0] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.NATIVE, address(0), 0);
        assets[1] = RecoveryEscapeHatch.Asset(RecoveryEscapeHatch.AssetKind.ERC20, address(token), 0);
        PackedUserOperation memory op = _op(
            account,
            _execData(address(escapeHatch), 0, abi.encodeCall(RecoveryEscapeHatch.requestEscape, (assets)))
        );
        _signClassical(op, _validUntil(), true, false);
        _submit(op);

        vm.warp(block.timestamp + escapeHatch.ESCAPE_DELAY());
        escapeHatch.executeEscape(address(account), assets);
        assertEq(recovery.balance, 100 ether);
        assertEq(token.balanceOf(recovery), 1_000 ether);
    }

    function test_attack_uninstallFirewallOrEscapeHatchAtOnce() public {
        _attack(
            abi.encodeCall(TestAccount.uninstallModule, (MODULE_TYPE_EXECUTOR, address(escapeHatch), "")),
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector,
                false,
                MODULE_TYPE_EXECUTOR,
                address(escapeHatch)
            )
        );
        _attack(
            abi.encodeCall(TestAccount.uninstallModule, (MODULE_TYPE_HOOK, address(guard), "")),
            abi.encodeWithSelector(
                PolicyGuard.ModuleChangeNotScheduled.selector, false, MODULE_TYPE_HOOK, address(guard)
            )
        );
        _attack(
            _execData(address(guard), 0, abi.encodeCall(PolicyGuard.onUninstall, (""))),
            abi.encodeWithSelector(
                PolicyGuard.ModuleInternalCallRefused.selector,
                address(guard),
                PolicyGuard.onUninstall.selector
            )
        );
    }

    function test_attack_registryCompromiseHasPublicWindowAndOptOut() public {
        vm.prank(registryOwner);
        registry.scheduleAddition(VerifiedRegistry.Kind.CONTRACT, drainer, "malicious");
        _attack(
            _execData(address(token), 0, abi.encodeCall(IERC20.approve, (drainer, 1 ether))),
            abi.encodeWithSelector(PolicyGuard.SpenderNotAllowed.selector, drainer)
        );
        _runOp(_execData(address(registry), 0, abi.encodeCall(VerifiedRegistry.optOut, ())));
        vm.warp(block.timestamp + 48 hours);
        _attack(
            _execData(address(token), 0, abi.encodeCall(IERC20.approve, (drainer, 1 ether))),
            abi.encodeWithSelector(PolicyGuard.SpenderNotAllowed.selector, drainer)
        );
    }
}
