// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {MODULE_TYPE_VALIDATOR, MODULE_TYPE_HOOK} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";

import {BaseTest} from "./utils/BaseTest.sol";
import {HybridPQValidator} from "../src/modules/HybridPQValidator.sol";
import {PolicyGuard} from "../src/modules/PolicyGuard.sol";
import {TestAccount} from "./harness/TestAccount.sol";
import {AcceptAllVerifier, BoolVerifier} from "./mocks/MockPQVerifier.sol";

contract HybridPQValidatorTest is BaseTest {
    address internal payee = makeAddr("payee");

    /// @dev Hashes first: an external call in the arguments would consume the prank.
    function _validateAs(address caller, PackedUserOperation memory op) internal returns (uint256) {
        bytes32 userOpHash = entryPoint.getUserOpHash(op);
        vm.prank(caller);
        return validator.validateUserOp(op, userOpHash);
    }

    function _succeeded(uint256 validationData) internal pure returns (bool) {
        return uint160(validationData) == 0;
    }

    function _noop() internal view returns (bytes memory) {
        return _execData(payee, 0, "");
    }

    function _requestChange(HybridPQValidator.ChangeKind kind, bytes memory data) internal {
        _direct(address(validator), 0, abi.encodeCall(HybridPQValidator.requestChange, (kind, data)));
    }

    function _switchProof(uint256 key, bytes32 algorithm, bytes32 commitment)
        internal
        view
        returns (bytes memory)
    {
        uint256 epoch = validator.epochOf(address(account));
        return _pqSign(key, validator.pqKeyProofDigest(address(account), algorithm, commitment, epoch));
    }

    function _requestSwitch() internal returns (bytes memory applyData) {
        bytes memory publicKey = _pqPublicKey(pqSigner);
        bytes32 commitment = validator.commitmentOf(mlDsa65, publicKey);
        _requestChange(
            HybridPQValidator.ChangeKind.QUANTUM_SWITCH,
            abi.encode(publicKey, _switchProof(pqKey, mlDsa65, commitment))
        );
        return abi.encode(mlDsa65, commitment);
    }

    function _completeSwitch() internal {
        bytes memory applyData = _requestSwitch();
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.QUANTUM_SWITCH, applyData);
    }

    function _overrideSignature(uint48 validUntil) internal view returns (bytes memory) {
        uint256 nonce = validator.overrideNonceOf(address(account));
        return _passkeyAssertion(validator.overrideDigest(address(account), nonce, validUntil));
    }

    function test_install_storesConfiguration() public view {
        HybridPQValidator.AccountConfig memory cfg = validator.getConfig(address(account));
        assertEq(cfg.passkeyX, passkeyX);
        assertEq(cfg.passkeyY, passkeyY);
        assertEq(cfg.secondKey, secondKey);
        assertEq(cfg.recovery, recovery);
        assertEq(cfg.pqAlgorithm, mlDsa65);
        assertEq(uint8(cfg.scheme), uint8(HybridPQValidator.Scheme.CLASSICAL));
        assertTrue(validator.isInitialized(address(account)));
        assertTrue(validator.isModuleType(MODULE_TYPE_VALIDATOR));
        assertFalse(validator.isModuleType(MODULE_TYPE_HOOK));
    }

    function test_install_revertsWhenAlreadyInstalled() public {
        bytes memory init = _validatorInit(passkeyX, passkeyY, secondKey, recovery);
        vm.prank(address(account));
        vm.expectRevert(abi.encodeWithSelector(HybridPQValidator.AlreadyInstalled.selector, address(account)));
        validator.onInstall(init);
    }

    function test_install_rejectsBadParameters() public {
        address fresh = makeAddr("fresh");
        bytes memory badKey = _validatorInit(bytes32(0), bytes32(0), secondKey, recovery);
        bytes memory noSecondKey = _validatorInit(passkeyX, passkeyY, address(0), recovery);
        bytes memory noRecovery = _validatorInit(passkeyX, passkeyY, secondKey, address(0));
        HybridPQValidator.InstallParams memory p = abi.decode(
            _validatorInit(passkeyX, passkeyY, secondKey, recovery), (HybridPQValidator.InstallParams)
        );
        vm.startPrank(fresh);
        vm.expectRevert(HybridPQValidator.InvalidPasskey.selector);
        validator.onInstall(badKey);
        vm.expectRevert(HybridPQValidator.ZeroAddress.selector);
        validator.onInstall(noSecondKey);
        vm.expectRevert(HybridPQValidator.ZeroAddress.selector);
        validator.onInstall(noRecovery);
        p.pqCommitment = bytes32(0);
        vm.expectRevert(HybridPQValidator.InvalidCommitment.selector);
        validator.onInstall(abi.encode(p));
        p.pqCommitment = keccak256("c");
        p.pqAlgorithm = bytes32(0);
        vm.expectRevert(HybridPQValidator.InvalidCommitment.selector);
        validator.onInstall(abi.encode(p));
        vm.stopPrank();
    }

    function test_constructor_rejectsZeroAddresses() public {
        vm.expectRevert(HybridPQValidator.ZeroAddress.selector);
        new HybridPQValidator(algorithms, registry, address(0));
    }

    function test_validate_passkeyAndSecondKeySucceeds() public {
        _runOp(_execData(address(guard), 0, abi.encodeCall(PolicyGuard.scheduleAddressBookEntry, (payee))));
        assertGt(guard.payeeActiveAt(address(account), payee), 0);
    }

    function test_validate_secondKeyOnlyFails() public {
        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), false, true);
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_validate_passkeyOnlyFailsWithoutOverride() public {
        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), true, false);
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_validate_wrongSecondKeyFails() public {
        PackedUserOperation memory op = _op(account, _noop());
        bytes32 digest = _userOpDigest(op, _validUntil());
        (, uint256 otherKey) = makeAddrAndKey("other-second-key");
        op.signature = abi.encode(_validUntil(), _passkeyAssertion(digest), _ecdsa(otherKey, digest));
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_validate_wrongPasskeyFails() public {
        PackedUserOperation memory op = _op(account, _noop());
        bytes32 digest = _userOpDigest(op, _validUntil());
        op.signature = abi.encode(
            _validUntil(),
            _passkeyAssertionWith(uint256(keccak256("other")) % P256_N, digest),
            _ecdsa(secondKeyPk, digest)
        );
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_validate_expiredSignatureFails() public {
        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, uint48(block.timestamp + 60), true, true);
        vm.warp(block.timestamp + 61);
        _expectFailedOp("AA22 expired or not due");
        _submit(op);
    }

    function test_validate_zeroOrOutOfRangeExpiryFails() public {
        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, 0, true, true);
        _expectFailedOp("AA24 signature error");
        _submit(op);

        op = _op(account, _noop());
        _signClassical(op, uint48(1 << 47), true, true);
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_validate_nonceReplayFails() public {
        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), true, true);
        _submit(op);
        _expectFailedOp("AA25 invalid account nonce");
        _submit(op);
    }

    function test_validate_replayAcrossChainFails() public {
        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), true, true);
        vm.chainId(46630);
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_validate_replayAcrossAccountFails() public {
        TestAccount twin = _deployAccount(passkeyX, passkeyY, secondKey, recovery);
        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), true, true);
        PackedUserOperation memory replay = _op(twin, _noop());
        replay.signature = op.signature;
        _expectFailedOp("AA24 signature error");
        _submit(replay);
    }

    function test_validate_signatureForAnotherValidatorFails() public {
        HybridPQValidator other = new HybridPQValidator(algorithms, registry, address(safeSwap));
        PackedUserOperation memory op = _op(account, _noop());
        uint48 validUntil = _validUntil();
        bytes32 digest = other.userOpDigest(address(account), entryPoint.getUserOpHash(op), validUntil);
        op.signature = abi.encode(validUntil, _passkeyAssertion(digest), _ecdsa(secondKeyPk, digest));
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_validate_uninstalledAccountFails() public {
        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), true, true);
        assertEq(_validateAs(makeAddr("stranger"), op), 1);
        assertTrue(
            _succeeded(_validateAs(address(account), op)), "control: the same op passes for the account"
        );
    }

    function test_validate_truncatedSignatureFails() public {
        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), true, true);
        bytes32 userOpHash = entryPoint.getUserOpHash(op);
        bytes memory full = op.signature;
        assertTrue(_succeeded(_validateAs(address(account), op)), "control: the full signature passes");
        uint256[4] memory cuts = [uint256(0), 31, 64, 100];
        for (uint256 i = 0; i < cuts.length; ++i) {
            bytes memory cut = new bytes(cuts[i]);
            for (uint256 j = 0; j < cut.length; ++j) {
                cut[j] = full[j];
            }
            op.signature = cut;
            vm.prank(address(account));
            assertEq(validator.validateUserOp(op, userOpHash), 1);
        }
    }

    function testFuzz_validate_garbageNeverPasses(bytes calldata garbage, uint48 validUntil) public {
        PackedUserOperation memory op = _op(account, _noop());
        op.signature = garbage;
        assertEq(_validateAs(address(account), op), 1);

        op.signature = abi.encode(validUntil, garbage, garbage);
        assertEq(_validateAs(address(account), op), 1);
    }

    function test_override_allowsPasskeyOnlyAfterDelay() public {
        uint48 validUntil = uint48(block.timestamp + 1 hours);
        validator.requestSecondKeyOverride(address(account), validUntil, _overrideSignature(validUntil));
        assertFalse(validator.isSecondKeyOverrideActive(address(account)));

        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, uint48(block.timestamp + 10 days), true, false);
        _expectFailedOp("AA22 expired or not due");
        _submit(op);

        vm.warp(block.timestamp + validator.OVERRIDE_DELAY() + 1);
        assertTrue(validator.isSecondKeyOverrideActive(address(account)));
        _submit(op);
    }

    function test_override_stillRefusesSecondKeyOnly() public {
        uint48 validUntil = uint48(block.timestamp + 1 hours);
        validator.requestSecondKeyOverride(address(account), validUntil, _overrideSignature(validUntil));
        vm.warp(block.timestamp + validator.OVERRIDE_DELAY() + 1);
        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), false, true);
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_override_requestNeedsPrimarySignature() public {
        uint48 validUntil = uint48(block.timestamp + 1 hours);
        bytes32 digest = validator.overrideDigest(address(account), 0, validUntil);
        vm.expectRevert(HybridPQValidator.InvalidSignature.selector);
        validator.requestSecondKeyOverride(address(account), validUntil, _ecdsa(secondKeyPk, digest));
    }

    function test_override_requestRejectsExpiryReplayAndDuplicates() public {
        uint48 validUntil = uint48(block.timestamp + 1 hours);
        bytes memory sig = _overrideSignature(validUntil);

        vm.expectRevert(abi.encodeWithSelector(HybridPQValidator.NotInstalled.selector, payee));
        validator.requestSecondKeyOverride(payee, validUntil, sig);

        validator.requestSecondKeyOverride(address(account), validUntil, sig);
        vm.expectRevert(HybridPQValidator.OverrideAlreadyRequested.selector);
        validator.requestSecondKeyOverride(address(account), validUntil, sig);

        vm.prank(address(account));
        validator.cancelSecondKeyOverride();
        vm.expectRevert(HybridPQValidator.InvalidSignature.selector);
        validator.requestSecondKeyOverride(address(account), validUntil, sig);

        vm.warp(validUntil + 1);
        bytes memory late = _overrideSignature(validUntil);
        vm.expectRevert(HybridPQValidator.SignatureExpired.selector);
        validator.requestSecondKeyOverride(address(account), validUntil, late);
    }

    function test_override_cancelRestoresSecondKeyRequirement() public {
        uint48 validUntil = uint48(block.timestamp + 1 hours);
        validator.requestSecondKeyOverride(address(account), validUntil, _overrideSignature(validUntil));
        vm.warp(block.timestamp + validator.OVERRIDE_DELAY() + 1);
        _runOp(
            _execData(address(validator), 0, abi.encodeCall(HybridPQValidator.cancelSecondKeyOverride, ()))
        );

        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), true, false);
        _expectFailedOp("AA24 signature error");
        _submit(op);

        vm.prank(address(account));
        vm.expectRevert(HybridPQValidator.NoOverride.selector);
        validator.cancelSecondKeyOverride();
    }

    function test_change_rotatePasskeyIsTimelocked() public {
        uint256 newKey = uint256(keccak256("new-passkey")) % P256_N;
        (bytes32 x, bytes32 y) = _p256PublicKey(newKey);
        bytes memory data = abi.encode(x, y);
        _requestChange(HybridPQValidator.ChangeKind.ROTATE_PASSKEY, data);

        (HybridPQValidator.PendingChange memory p, bool live) =
            validator.pendingChange(address(account), HybridPQValidator.ChangeKind.ROTATE_PASSKEY);
        assertTrue(live);
        assertEq(p.executeAfter, block.timestamp + validator.CHANGE_DELAY());

        vm.warp(block.timestamp + validator.CHANGE_DELAY() - 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.TimelockActive.selector,
                HybridPQValidator.ChangeKind.ROTATE_PASSKEY,
                p.executeAfter
            )
        );
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.ROTATE_PASSKEY, data);

        vm.warp(block.timestamp + 1);
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.ROTATE_PASSKEY, data);
        assertEq(validator.getConfig(address(account)).passkeyX, x);

        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), true, true);
        _expectFailedOp("AA24 signature error");
        _submit(op);

        op = _op(account, _noop());
        bytes32 digest = _userOpDigest(op, _validUntil());
        op.signature =
            abi.encode(_validUntil(), _passkeyAssertionWith(newKey, digest), _ecdsa(secondKeyPk, digest));
        _submit(op);
    }

    function test_change_cancelDuringTimelock() public {
        bytes memory data = abi.encode(makeAddr("new-second-key"));
        _requestChange(HybridPQValidator.ChangeKind.SET_SECOND_KEY, data);
        _direct(
            address(validator),
            0,
            abi.encodeCall(HybridPQValidator.cancelChange, (HybridPQValidator.ChangeKind.SET_SECOND_KEY))
        );
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.NoPendingChange.selector, HybridPQValidator.ChangeKind.SET_SECOND_KEY
            )
        );
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.SET_SECOND_KEY, data);

        vm.prank(address(account));
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.NoPendingChange.selector, HybridPQValidator.ChangeKind.SET_SECOND_KEY
            )
        );
        validator.cancelChange(HybridPQValidator.ChangeKind.SET_SECOND_KEY);
    }

    function test_change_rejectsDuplicateAndAllowsAfterExpiry() public {
        bytes memory data = abi.encode(makeAddr("r2"));
        _requestChange(HybridPQValidator.ChangeKind.SET_RECOVERY, data);
        vm.prank(address(account));
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.ChangePending.selector, HybridPQValidator.ChangeKind.SET_RECOVERY
            )
        );
        validator.requestChange(HybridPQValidator.ChangeKind.SET_RECOVERY, data);

        vm.warp(block.timestamp + validator.CHANGE_DELAY() + validator.CHANGE_WINDOW() + 1);
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.ChangeExpired.selector, HybridPQValidator.ChangeKind.SET_RECOVERY
            )
        );
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.SET_RECOVERY, data);

        (, bool live) = validator.pendingChange(address(account), HybridPQValidator.ChangeKind.SET_RECOVERY);
        assertFalse(live);
        _requestChange(HybridPQValidator.ChangeKind.SET_RECOVERY, data);
    }

    function test_change_executeRequiresMatchingData() public {
        _requestChange(HybridPQValidator.ChangeKind.SET_RECOVERY, abi.encode(makeAddr("r2")));
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.DataMismatch.selector, HybridPQValidator.ChangeKind.SET_RECOVERY
            )
        );
        validator.executeChange(
            address(account), HybridPQValidator.ChangeKind.SET_RECOVERY, abi.encode(makeAddr("r3"))
        );
    }

    function test_change_setSecondKeyAndRecovery() public {
        address newSecondKey = makeAddr("new-second-key");
        address newRecovery = makeAddr("new-recovery");
        uint48 validUntil = uint48(block.timestamp + 1 hours);
        validator.requestSecondKeyOverride(address(account), validUntil, _overrideSignature(validUntil));

        _requestChange(HybridPQValidator.ChangeKind.SET_SECOND_KEY, abi.encode(newSecondKey));
        _requestChange(HybridPQValidator.ChangeKind.SET_RECOVERY, abi.encode(newRecovery));
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        validator.executeChange(
            address(account), HybridPQValidator.ChangeKind.SET_SECOND_KEY, abi.encode(newSecondKey)
        );
        validator.executeChange(
            address(account), HybridPQValidator.ChangeKind.SET_RECOVERY, abi.encode(newRecovery)
        );

        HybridPQValidator.AccountConfig memory cfg = validator.getConfig(address(account));
        assertEq(cfg.secondKey, newSecondKey);
        assertEq(cfg.recovery, newRecovery);
        assertEq(cfg.overrideRequestedAt, 0, "a new Second Key ends the override");
    }

    function test_change_setPqCommitment() public {
        bytes memory data = abi.encode(mlDsa65, keccak256("new commitment"));
        _requestChange(HybridPQValidator.ChangeKind.SET_PQ_COMMITMENT, data);
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.SET_PQ_COMMITMENT, data);
        assertEq(validator.getConfig(address(account)).pqCommitment, keccak256("new commitment"));
        assertEq(validator.epochOf(address(account)), 1);
    }

    function test_change_rejectsInvalidRequests() public {
        vm.startPrank(address(account));
        vm.expectRevert(HybridPQValidator.InvalidPasskey.selector);
        validator.requestChange(
            HybridPQValidator.ChangeKind.ROTATE_PASSKEY, abi.encode(bytes32(0), bytes32(0))
        );
        vm.expectRevert(HybridPQValidator.InvalidCommitment.selector);
        validator.requestChange(
            HybridPQValidator.ChangeKind.SET_PQ_COMMITMENT, abi.encode(mlDsa65, bytes32(0))
        );
        vm.expectRevert(HybridPQValidator.InvalidCommitment.selector);
        validator.requestChange(
            HybridPQValidator.ChangeKind.SET_PQ_COMMITMENT, abi.encode(bytes32(0), keccak256("c"))
        );
        vm.expectRevert(HybridPQValidator.ZeroAddress.selector);
        validator.requestChange(HybridPQValidator.ChangeKind.SET_SECOND_KEY, abi.encode(address(0)));
        vm.expectRevert(HybridPQValidator.UnexpectedData.selector);
        validator.requestChange(HybridPQValidator.ChangeKind.UNINSTALL, hex"01");
        vm.expectRevert(
            abi.encodeWithSelector(HybridPQValidator.WrongScheme.selector, HybridPQValidator.Scheme.CLASSICAL)
        );
        validator.requestChange(
            HybridPQValidator.ChangeKind.ROTATE_PQ_KEY, abi.encode(mlDsa65, bytes(""), bytes(""))
        );
        vm.stopPrank();

        vm.prank(payee);
        vm.expectRevert(abi.encodeWithSelector(HybridPQValidator.NotInstalled.selector, payee));
        validator.requestChange(HybridPQValidator.ChangeKind.SET_SECOND_KEY, abi.encode(payee));

        vm.expectRevert(abi.encodeWithSelector(HybridPQValidator.NotInstalled.selector, payee));
        validator.executeChange(payee, HybridPQValidator.ChangeKind.SET_SECOND_KEY, abi.encode(payee));
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.KindNotAllowed.selector, HybridPQValidator.ChangeKind.UNINSTALL
            )
        );
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.UNINSTALL, "");
    }

    function test_change_keyChangeVoidsOtherPendingRequests() public {
        bytes memory secondKeyData = abi.encode(makeAddr("g2"));
        _requestChange(HybridPQValidator.ChangeKind.SET_SECOND_KEY, secondKeyData);
        (bytes32 x, bytes32 y) = _p256PublicKey(uint256(keccak256("k2")) % P256_N);
        _requestChange(HybridPQValidator.ChangeKind.ROTATE_PASSKEY, abi.encode(x, y));
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        validator.executeChange(
            address(account), HybridPQValidator.ChangeKind.ROTATE_PASSKEY, abi.encode(x, y)
        );

        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.NoPendingChange.selector, HybridPQValidator.ChangeKind.SET_SECOND_KEY
            )
        );
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.SET_SECOND_KEY, secondKeyData);
    }

    function test_recovery_rotatesLostPasskey() public {
        uint256 newKey = uint256(keccak256("replacement")) % P256_N;
        (bytes32 x, bytes32 y) = _p256PublicKey(newKey);
        vm.prank(recovery);
        validator.requestRotationByRecovery(
            address(account), HybridPQValidator.ChangeKind.ROTATE_PASSKEY, abi.encode(x, y)
        );
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        validator.executeChange(
            address(account), HybridPQValidator.ChangeKind.ROTATE_PASSKEY, abi.encode(x, y)
        );

        PackedUserOperation memory op = _op(account, _noop());
        bytes32 digest = _userOpDigest(op, _validUntil());
        op.signature =
            abi.encode(_validUntil(), _passkeyAssertionWith(newKey, digest), _ecdsa(secondKeyPk, digest));
        _submit(op);
    }

    function test_recovery_isLimitedToKeyRotation() public {
        vm.startPrank(recovery);
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.KindNotAllowed.selector, HybridPQValidator.ChangeKind.SET_SECOND_KEY
            )
        );
        validator.requestRotationByRecovery(
            address(account), HybridPQValidator.ChangeKind.SET_SECOND_KEY, abi.encode(recovery)
        );
        vm.stopPrank();

        vm.prank(payee);
        vm.expectRevert(HybridPQValidator.NotRecovery.selector);
        validator.requestRotationByRecovery(
            address(account), HybridPQValidator.ChangeKind.ROTATE_PASSKEY, abi.encode(passkeyX, passkeyY)
        );

        vm.expectRevert(abi.encodeWithSelector(HybridPQValidator.NotInstalled.selector, payee));
        validator.requestRotationByRecovery(payee, HybridPQValidator.ChangeKind.ROTATE_PASSKEY, "");
    }

    function test_recovery_cannotCancelOwnersChange() public {
        _requestChange(HybridPQValidator.ChangeKind.SET_RECOVERY, abi.encode(makeAddr("r2")));
        vm.prank(recovery);
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.NoPendingChange.selector, HybridPQValidator.ChangeKind.SET_RECOVERY
            )
        );
        validator.cancelChange(HybridPQValidator.ChangeKind.SET_RECOVERY);
        (, bool live) = validator.pendingChange(address(account), HybridPQValidator.ChangeKind.SET_RECOVERY);
        assertTrue(live);
    }

    function test_uninstall_requiresMaturedRequest() public {
        _direct(
            address(guard),
            0,
            abi.encodeCall(
                PolicyGuard.scheduleModuleChange, (false, MODULE_TYPE_VALIDATOR, address(validator))
            )
        );
        vm.warp(block.timestamp + guard.MODULE_DELAY());
        vm.prank(address(entryPoint));
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.NoPendingChange.selector, HybridPQValidator.ChangeKind.UNINSTALL
            )
        );
        account.uninstallModule(MODULE_TYPE_VALIDATOR, address(validator), "");

        _requestChange(HybridPQValidator.ChangeKind.UNINSTALL, "");
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        vm.prank(address(entryPoint));
        account.uninstallModule(MODULE_TYPE_VALIDATOR, address(validator), "");
        assertFalse(validator.isInitialized(address(account)));
        assertEq(validator.epochOf(address(account)), 1);

        vm.prank(address(account));
        vm.expectRevert(abi.encodeWithSelector(HybridPQValidator.NotInstalled.selector, address(account)));
        validator.onUninstall("");
    }

    function test_switch_fullFlow() public {
        bytes memory applyData = _requestSwitch();
        vm.expectRevert();
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.QUANTUM_SWITCH, applyData);

        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.QUANTUM_SWITCH, applyData);

        HybridPQValidator.AccountConfig memory cfg = validator.getConfig(address(account));
        assertEq(uint8(cfg.scheme), uint8(HybridPQValidator.Scheme.QUANTUM));
        assertEq(cfg.pqVerifier, address(pqVerifier));
        assertEq(cfg.passkeyX, bytes32(0), "passkey erased");

        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), true, true);
        _expectFailedOp("AA24 signature error");
        _submit(op);

        op = _op(account, _noop());
        _signQuantum(op, _validUntil(), false);
        _expectFailedOp("AA24 signature error");
        _submit(op);

        _runQuantumOp(_noop());
    }

    function test_switch_rejectsWrongKeyBadProofAndMissingVerifier() public {
        (address otherSigner, uint256 otherKey) = makeAddrAndKey("other-pq");
        bytes memory wrongKey = _pqPublicKey(otherSigner);
        bytes memory wrongKeyRequest =
            abi.encode(wrongKey, _switchProof(otherKey, mlDsa65, validator.commitmentOf(mlDsa65, wrongKey)));
        bytes memory publicKey = _pqPublicKey(pqSigner);
        bytes32 commitment = validator.commitmentOf(mlDsa65, publicKey);
        bytes memory badProofRequest = abi.encode(publicKey, _switchProof(otherKey, mlDsa65, commitment));
        bytes memory goodRequest = abi.encode(publicKey, _switchProof(pqKey, mlDsa65, commitment));

        vm.startPrank(address(account));
        vm.expectRevert(HybridPQValidator.CommitmentMismatch.selector);
        validator.requestChange(HybridPQValidator.ChangeKind.QUANTUM_SWITCH, wrongKeyRequest);
        vm.expectRevert(HybridPQValidator.InvalidProof.selector);
        validator.requestChange(HybridPQValidator.ChangeKind.QUANTUM_SWITCH, badProofRequest);
        vm.stopPrank();

        vm.prank(registryOwner);
        algorithms.scheduleUpdate(mlDsa65, address(pqVerifier), false);
        vm.warp(block.timestamp + algorithms.UPDATE_DELAY());
        algorithms.applyUpdate(mlDsa65);
        vm.prank(address(account));
        vm.expectRevert(abi.encodeWithSelector(HybridPQValidator.AlgorithmUnavailable.selector, mlDsa65));
        validator.requestChange(HybridPQValidator.ChangeKind.QUANTUM_SWITCH, goodRequest);
    }

    function test_switch_verifierMustReturnMagicValue() public {
        bytes32 mlDsa44 = algorithms.ML_DSA_44();
        _registerAlgorithm(mlDsa44, address(new BoolVerifier()));
        bytes memory publicKey = _pqPublicKey(pqSigner);
        bytes memory data = abi.encode(mlDsa44, validator.commitmentOf(mlDsa44, publicKey));
        _requestChange(HybridPQValidator.ChangeKind.SET_PQ_COMMITMENT, data);
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.SET_PQ_COMMITMENT, data);

        vm.prank(address(account));
        vm.expectRevert(HybridPQValidator.InvalidProof.selector);
        validator.requestChange(
            HybridPQValidator.ChangeKind.QUANTUM_SWITCH, abi.encode(publicKey, bytes("anything"))
        );
    }

    function test_switch_clearsOverrideAndVoidsClassicalRequests() public {
        uint48 validUntil = uint48(block.timestamp + 1 hours);
        validator.requestSecondKeyOverride(address(account), validUntil, _overrideSignature(validUntil));
        bytes memory secondKeyData = abi.encode(makeAddr("attacker-second-key"));
        _requestChange(HybridPQValidator.ChangeKind.SET_SECOND_KEY, secondKeyData);
        _completeSwitch();

        assertEq(validator.getConfig(address(account)).overrideRequestedAt, 0);
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.NoPendingChange.selector, HybridPQValidator.ChangeKind.SET_SECOND_KEY
            )
        );
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.SET_SECOND_KEY, secondKeyData);

        PackedUserOperation memory op = _op(account, _noop());
        _signClassical(op, _validUntil(), true, false);
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_switch_canBeCancelledBeforeItTakesEffect() public {
        bytes memory applyData = _requestSwitch();
        _runOp(
            _execData(
                address(validator),
                0,
                abi.encodeCall(HybridPQValidator.cancelChange, (HybridPQValidator.ChangeKind.QUANTUM_SWITCH))
            )
        );
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        vm.expectRevert(
            abi.encodeWithSelector(
                HybridPQValidator.NoPendingChange.selector, HybridPQValidator.ChangeKind.QUANTUM_SWITCH
            )
        );
        validator.executeChange(address(account), HybridPQValidator.ChangeKind.QUANTUM_SWITCH, applyData);
    }

    function test_switch_classicalKeyCannotCancelAfterSwitch() public {
        _completeSwitch();
        bytes memory publicKey = _pqPublicKey(pqSigner);
        bytes32 commitment = validator.commitmentOf(mlDsa65, publicKey);
        _runQuantumOp(
            _execData(
                address(validator),
                0,
                abi.encodeCall(
                    HybridPQValidator.requestChange,
                    (
                        HybridPQValidator.ChangeKind.ROTATE_PQ_KEY,
                        abi.encode(mlDsa65, publicKey, _switchProof(pqKey, mlDsa65, commitment))
                    )
                )
            )
        );
        PackedUserOperation memory op = _op(
            account,
            _execData(
                address(validator),
                0,
                abi.encodeCall(HybridPQValidator.cancelChange, (HybridPQValidator.ChangeKind.ROTATE_PQ_KEY))
            )
        );
        _signClassical(op, _validUntil(), true, true);
        _expectFailedOp("AA24 signature error");
        _submit(op);

        uint48 validUntil = uint48(block.timestamp + 1 hours);
        bytes32 digest = validator.overrideDigest(
            address(account), validator.overrideNonceOf(address(account)), validUntil
        );
        bytes memory classical = _passkeyAssertion(digest);
        vm.expectRevert(HybridPQValidator.InvalidSignature.selector);
        validator.requestSecondKeyOverride(address(account), validUntil, classical);
    }

    function test_switch_pinnedVerifierSurvivesRegistryCompromise() public {
        _completeSwitch();
        address acceptAll = address(new AcceptAllVerifier());
        vm.prank(registryOwner);
        algorithms.scheduleUpdate(mlDsa65, acceptAll, true);
        vm.warp(block.timestamp + algorithms.UPDATE_DELAY());
        algorithms.applyUpdate(mlDsa65);

        PackedUserOperation memory op = _op(account, _noop());
        bytes32 digest = _userOpDigest(op, _validUntil());
        op.signature = abi.encode(
            _validUntil(),
            abi.encode(_pqPublicKey(pqSigner), new bytes(PQ_SIGNATURE_LENGTH)),
            _ecdsa(secondKeyPk, digest)
        );
        _expectFailedOp("AA24 signature error");
        _submit(op);
    }

    function test_quantum_overrideUsesPostQuantumKey() public {
        _completeSwitch();
        uint48 validUntil = uint48(block.timestamp + 1 hours);
        bytes32 digest = validator.overrideDigest(
            address(account), validator.overrideNonceOf(address(account)), validUntil
        );
        validator.requestSecondKeyOverride(address(account), validUntil, _pqPrimary(pqKey, pqSigner, digest));
        vm.warp(block.timestamp + validator.OVERRIDE_DELAY() + 1);

        PackedUserOperation memory op = _op(account, _noop());
        _signQuantum(op, _validUntil(), false);
        _submit(op);
    }

    function test_quantum_rotatePostQuantumKey() public {
        _completeSwitch();
        (address newSigner, uint256 newKey) = makeAddrAndKey("rotated-pq");
        bytes32 mlDsa44 = algorithms.ML_DSA_44();
        _registerAlgorithm(mlDsa44, address(pqVerifier));
        bytes memory publicKey = _pqPublicKey(newSigner);
        bytes32 commitment = validator.commitmentOf(mlDsa44, publicKey);

        bytes memory request = abi.encode(mlDsa44, publicKey, _switchProof(newKey, mlDsa44, commitment));
        vm.prank(recovery);
        validator.requestRotationByRecovery(
            address(account), HybridPQValidator.ChangeKind.ROTATE_PQ_KEY, request
        );
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        validator.executeChange(
            address(account), HybridPQValidator.ChangeKind.ROTATE_PQ_KEY, abi.encode(mlDsa44, commitment)
        );
        assertEq(validator.getConfig(address(account)).pqAlgorithm, mlDsa44);

        PackedUserOperation memory op = _op(account, _noop());
        _signQuantum(op, _validUntil(), true);
        _expectFailedOp("AA24 signature error");
        _submit(op);

        op = _op(account, _noop());
        bytes32 d = _userOpDigest(op, _validUntil());
        op.signature = abi.encode(_validUntil(), _pqPrimary(newKey, newSigner, d), _ecdsa(secondKeyPk, d));
        _submit(op);
    }

    function test_quantum_rejectsClassicalOnlyKinds() public {
        _completeSwitch();
        vm.startPrank(address(account));
        vm.expectRevert(
            abi.encodeWithSelector(HybridPQValidator.WrongScheme.selector, HybridPQValidator.Scheme.QUANTUM)
        );
        validator.requestChange(HybridPQValidator.ChangeKind.ROTATE_PASSKEY, abi.encode(passkeyX, passkeyY));
        vm.expectRevert(
            abi.encodeWithSelector(HybridPQValidator.WrongScheme.selector, HybridPQValidator.Scheme.QUANTUM)
        );
        validator.requestChange(
            HybridPQValidator.ChangeKind.SET_PQ_COMMITMENT, abi.encode(mlDsa65, keccak256("x"))
        );
        vm.expectRevert(
            abi.encodeWithSelector(HybridPQValidator.WrongScheme.selector, HybridPQValidator.Scheme.QUANTUM)
        );
        validator.requestChange(HybridPQValidator.ChangeKind.QUANTUM_SWITCH, abi.encode(bytes(""), bytes("")));
        vm.stopPrank();
    }

    function test_quantum_malformedPrimaryFails() public {
        _completeSwitch();
        PackedUserOperation memory op = _op(account, _noop());
        bytes32 d = _userOpDigest(op, _validUntil());
        op.signature = abi.encode(_validUntil(), hex"1234", _ecdsa(secondKeyPk, d));
        assertEq(_validateAs(address(account), op), 1);

        (address otherSigner, uint256 otherKey) = makeAddrAndKey("not-committed");
        op.signature = abi.encode(_validUntil(), _pqPrimary(otherKey, otherSigner, d), _ecdsa(secondKeyPk, d));
        assertEq(_validateAs(address(account), op), 1);

        op.signature = abi.encode(_validUntil(), _pqPrimary(pqKey, pqSigner, d), _ecdsa(secondKeyPk, d));
        assertTrue(_succeeded(_validateAs(address(account), op)), "control: the committed key passes");
    }

    function test_validate_corruptSecondKeyOffsetFails() public {
        PackedUserOperation memory op = _op(account, _noop());
        uint48 validUntil = _validUntil();
        bytes32 d = _userOpDigest(op, validUntil);
        bytes memory sig = abi.encode(validUntil, _passkeyAssertion(d), _ecdsa(secondKeyPk, d));
        op.signature = sig;
        assertTrue(_succeeded(_validateAs(address(account), op)), "control: the intact signature passes");
        for (uint256 i = 64; i < 96; ++i) {
            sig[i] = 0xff;
        }
        op.signature = sig;
        assertEq(_validateAs(address(account), op), 1);
    }
}
