// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {console2} from "forge-std/console2.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {QuantumVault} from "../src/quantum/QuantumVault.sol";
import {QuantumVaultBase} from "./utils/QuantumVaultBase.sol";
import {LamportSigner} from "./utils/LamportSigner.sol";
import {ReentrantVaultOwner, StateRecorder, RedepositingReceiver, NoReceive} from "./mocks/VaultActors.sol";

contract QuantumVaultTest is QuantumVaultBase {
    uint8 internal constant TRANSFER = 1;
    uint8 internal constant WITHDRAW = 2;
    uint8 internal constant CANCEL = 3;
    uint8 internal constant ROTATE = 4;

    function test_constructor_storesConfigAndAcceptsEdgeValues() public {
        assertEq(vault.MAX_VAULT_BALANCE(), CAP);
        assertEq(vault.EXIT_DELAY(), DELAY);
        assertEq(vault.MESSAGE_TAG(), keccak256("QI_QUANTUM_VAULT_V1"));

        QuantumVault edges = new QuantumVault(type(uint128).max, 1 days);
        assertEq(edges.MAX_VAULT_BALANCE(), type(uint128).max);
        assertEq(new QuantumVault(CAP, 90 days).EXIT_DELAY(), 90 days);
    }

    function test_constructor_refusesZeroCap() public {
        vm.expectRevert(QuantumVault.InvalidConfig.selector);
        new QuantumVault(0, DELAY);
    }

    function test_constructor_refusesCapAboveUint128() public {
        vm.expectRevert(QuantumVault.InvalidConfig.selector);
        new QuantumVault(uint256(type(uint128).max) + 1, DELAY);
    }

    function test_constructor_refusesShortExitDelay() public {
        vm.expectRevert(QuantumVault.InvalidConfig.selector);
        new QuantumVault(CAP, 1 days - 1);
    }

    function test_constructor_refusesLongExitDelay() public {
        vm.expectRevert(QuantumVault.InvalidConfig.selector);
        new QuantumVault(CAP, 90 days + 1);
    }

    function test_messageHash_matchesTheDocumentedEncoding() public view {
        bytes32 next = keccak256("next");
        bytes32 expected = keccak256(
            abi.encode(
                keccak256("QI_QUANTUM_VAULT_V1"),
                block.chainid,
                address(vault),
                alice,
                uint256(5),
                uint8(WITHDRAW),
                payee,
                uint256(1 ether),
                next,
                uint64(1234)
            )
        );
        assertEq(vault.messageHash(alice, 5, WITHDRAW, payee, 1 ether, next, 1234), expected);
    }

    function test_open_createsVaultWithDeposit() public {
        bytes32 c = LamportSigner.commitment(aliceSeed, 0);
        vm.expectEmit(address(vault));
        emit QuantumVault.VaultOpened(alice, c, 0);
        vm.expectEmit(address(vault));
        emit QuantumVault.Deposited(alice, alice, 0.4 ether);
        vm.prank(alice);
        vault.open{value: 0.4 ether}(c);

        QuantumVault.VaultInfo memory info = vault.vaultOf(alice);
        assertEq(info.commitment, c);
        assertEq(info.nonce, 0);
        assertEq(info.balance, 0.4 ether);
        assertEq(info.exitTo, address(0));
        assertEq(info.exitExecutableAt, 0);
        assertTrue(vault.isCommitmentUsed(alice, c));
        assertFalse(vault.isCommitmentUsed(bob, c));
        assertEq(address(vault).balance, 0.4 ether);
    }

    function test_open_withoutDeposit() public {
        _open(alice, aliceSeed, 0);
        assertEq(vault.vaultOf(alice).balance, 0);
        assertEq(vault.vaultOf(alice).commitment, LamportSigner.commitment(aliceSeed, 0));
    }

    function test_open_refusesSecondOpenZeroCommitmentAndCap() public {
        vm.prank(alice);
        vm.expectRevert(QuantumVault.InvalidCommitment.selector);
        vault.open(bytes32(0));

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.CapExceeded.selector, CAP + 1, CAP));
        vault.open{value: CAP + 1}(keccak256("c"));

        _open(alice, aliceSeed, 0);
        vm.prank(alice);
        vm.expectRevert(QuantumVault.VaultExists.selector);
        vault.open(keccak256("another"));
    }

    function test_deposit_ownVaultAndDepositToAnother() public {
        _open(alice, aliceSeed, 0);
        vm.expectEmit(address(vault));
        emit QuantumVault.Deposited(alice, alice, 0.2 ether);
        vm.prank(alice);
        vault.deposit{value: 0.2 ether}();

        vm.expectEmit(address(vault));
        emit QuantumVault.Deposited(alice, bob, 0.3 ether);
        vm.prank(bob);
        vault.depositTo{value: 0.3 ether}(alice);

        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
        assertEq(address(vault).balance, 0.5 ether);
    }

    function test_deposit_toMissingVaultsIsRefused() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, alice));
        vault.deposit{value: 1}();

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, bob));
        vault.depositTo{value: 1}(bob);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, address(0)));
        vault.depositTo{value: 1}(address(0));
    }

    function test_deposit_refusesZeroValueAndCap() public {
        _open(alice, aliceSeed, 0.9 ether);
        vm.prank(alice);
        vm.expectRevert(QuantumVault.ZeroValue.selector);
        vault.deposit();

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.CapExceeded.selector, 1.1 ether, CAP));
        vault.depositTo{value: 0.2 ether}(alice);

        vm.prank(bob);
        vault.depositTo{value: 0.1 ether}(alice);
        assertEq(vault.vaultOf(alice).balance, CAP);
    }

    function test_plainEthTransferIsRefused() public {
        vm.prank(alice);
        (bool ok,) = address(vault).call{value: 1}("");
        assertFalse(ok);
    }

    function test_send_withdrawValid() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.2 ether);
        Signature memory s = _sign(alice, aliceSeed, r);

        vm.expectEmit(address(vault));
        emit QuantumVault.KeyRotated(alice, 1, r.next);
        vm.expectEmit(address(vault));
        emit QuantumVault.Withdrawn(alice, payee, 0.2 ether);
        _submit(alice, r, s);

        QuantumVault.VaultInfo memory info = vault.vaultOf(alice);
        assertEq(info.balance, 0.3 ether);
        assertEq(info.nonce, 1);
        assertEq(info.commitment, LamportSigner.commitment(aliceSeed, 1));
        assertEq(payee.balance, 0.2 ether);
        assertEq(address(vault).balance, 0.3 ether);
    }

    function test_send_transferToVaultValid() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0.1 ether);
        Request memory r = _request(alice, aliceSeed, TRANSFER, bob, 0.25 ether);
        Signature memory s = _sign(alice, aliceSeed, r);

        vm.expectEmit(address(vault));
        emit QuantumVault.TransferredToVault(alice, bob, 0.25 ether);
        _submit(alice, r, s);

        assertEq(vault.vaultOf(alice).balance, 0.25 ether);
        assertEq(vault.vaultOf(bob).balance, 0.35 ether);
        assertEq(vault.vaultOf(bob).nonce, 0, "the receiver's key is untouched");
        assertEq(address(vault).balance, 0.6 ether);
    }

    function test_send_manySpendsInARow() public {
        _open(alice, aliceSeed, 1 ether);
        for (uint256 i; i < 4; ++i) {
            _spend(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        }
        assertEq(vault.vaultOf(alice).nonce, 4);
        assertEq(vault.vaultOf(alice).balance, 0.6 ether);
        assertEq(payee.balance, 0.4 ether);
    }

    function test_send_transferSkipsMissingReceiverSelfAndFullReceiver() public {
        _open(alice, aliceSeed, 0.5 ether);
        _expectSkip(alice, aliceSeed, TRANSFER, bob, 0.1 ether, vault.NO_RECEIVER());
        _expectSkip(alice, aliceSeed, TRANSFER, alice, 0.1 ether, vault.NO_RECEIVER());
        _open(bob, bobSeed, 0.95 ether);
        _expectSkip(alice, aliceSeed, TRANSFER, bob, 0.1 ether, vault.RECEIVER_CAP());
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
        assertEq(vault.vaultOf(bob).balance, 0.95 ether);

        _spend(alice, aliceSeed, TRANSFER, bob, 0.05 ether);
        assertEq(vault.vaultOf(bob).balance, CAP);
        assertEq(vault.vaultOf(alice).nonce, 4);
    }

    function test_send_refusesMalformedRequestsAndSkipsAnOverdraft() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVault.InvalidAmount.selector);
        _submit(alice, r, s);

        r = _request(alice, aliceSeed, WITHDRAW, address(0), 0.1 ether);
        s = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVault.InvalidRecipient.selector);
        _submit(alice, r, s);

        r = _request(alice, aliceSeed, TRANSFER, address(0), 0.1 ether);
        s = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVault.InvalidRecipient.selector);
        _submit(alice, r, s);

        r = _request(alice, aliceSeed, ROTATE, payee, 0);
        s = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVault.InvalidAmount.selector);
        _submit(alice, r, s);

        r = _request(alice, aliceSeed, ROTATE, address(0), 1);
        s = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVault.InvalidAmount.selector);
        _submit(alice, r, s);
        assertEq(vault.vaultOf(alice).nonce, 0, "malformed requests revert before the signature check");

        _expectSkip(alice, aliceSeed, WITHDRAW, payee, 0.5 ether + 1, vault.INSUFFICIENT_BALANCE());
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
        assertEq(payee.balance, 0);
    }

    function test_send_refusesUnknownActions() public {
        _open(alice, aliceSeed, 0.5 ether);
        uint8[2] memory bad = [uint8(0), uint8(5)];
        for (uint256 i; i < bad.length; ++i) {
            Request memory r = _request(alice, aliceSeed, bad[i], payee, 0.1 ether);
            Signature memory s = _sign(alice, aliceSeed, r);
            vm.expectRevert(abi.encodeWithSelector(QuantumVault.UnknownAction.selector, bad[i]));
            _submit(alice, r, s);
        }
    }

    function test_send_refusesZeroNextCommitment() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        r.next = bytes32(0);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVault.InvalidCommitment.selector);
        _submit(alice, r, s);
    }

    function test_send_withNoVaultIsRefused() public {
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s;
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, alice));
        _submit(alice, r, s);
    }

    function test_send_expiryBoundary() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.warp(r.expiry);
        _submit(alice, r, s);
        assertEq(payee.balance, 0.1 ether);
    }

    function test_send_payoutRefusedByTheRecipientSkipsAndKeepsTheFunds() public {
        _open(alice, aliceSeed, 0.5 ether);
        address sink = address(new NoReceive());
        _expectSkip(alice, aliceSeed, WITHDRAW, sink, 0.1 ether, vault.PAYOUT_FAILED());
        _expectSkip(alice, aliceSeed, WITHDRAW, address(vault), 0.1 ether, vault.PAYOUT_FAILED());
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
        assertEq(address(vault).balance, 0.5 ether);
        assertEq(sink.balance, 0);
    }

    function test_send_updatesStateBeforePaying() public {
        _open(alice, aliceSeed, 0.5 ether);
        StateRecorder recorder = new StateRecorder(vault, alice);
        _spend(alice, aliceSeed, WITHDRAW, address(recorder), 0.2 ether);
        (bytes32 commitment, uint256 nonce, uint256 balance,,) = recorder.seen();
        assertEq(balance, 0.3 ether);
        assertEq(nonce, 1);
        assertEq(commitment, LamportSigner.commitment(aliceSeed, 1));
    }

    function test_send_receiverMayRedepositDuringWithdraw() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0);
        RedepositingReceiver receiver = new RedepositingReceiver(vault, bob);
        _spend(alice, aliceSeed, WITHDRAW, address(receiver), 0.2 ether);
        assertEq(vault.vaultOf(alice).balance, 0.3 ether);
        assertEq(vault.vaultOf(bob).balance, 0.2 ether);
        assertEq(address(vault).balance, 0.5 ether);
    }

    function test_exit_requestEarlyExecuteAndExecute() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.expectEmit(address(vault));
        emit QuantumVault.ClassicalExitRequested(alice, payee, block.timestamp + DELAY);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        uint256 executableAt = block.timestamp + DELAY;
        assertEq(vault.vaultOf(alice).exitTo, payee);
        assertEq(vault.vaultOf(alice).exitExecutableAt, executableAt);

        vm.warp(executableAt - 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.ExitNotReady.selector, executableAt));
        vault.executeClassicalExit();

        vm.warp(executableAt);
        vm.expectEmit(address(vault));
        emit QuantumVault.ClassicalExitExecuted(alice, payee, 0.6 ether);
        vm.prank(alice);
        vault.executeClassicalExit();

        QuantumVault.VaultInfo memory info = vault.vaultOf(alice);
        assertEq(payee.balance, 0.6 ether);
        assertEq(info.commitment, bytes32(0));
        assertEq(info.balance, 0);
        assertEq(info.exitTo, address(0));
        assertEq(info.exitExecutableAt, 0);
        assertEq(info.nonce, 1, "the exit retires the key that was current");
        assertEq(address(vault).balance, 0);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, alice));
        vault.depositTo{value: 1}(alice);
    }

    function test_exit_onlyTheOwnerCanRequestOrExecute() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, mallory));
        vault.requestClassicalExit(mallory);

        vm.prank(alice);
        vault.requestClassicalExit(payee);
        vm.warp(block.timestamp + DELAY);
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, mallory));
        vault.executeClassicalExit();
    }

    function test_exit_refusesZeroDestinationAndExecuteWithoutRequest() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.prank(alice);
        vm.expectRevert(QuantumVault.InvalidRecipient.selector);
        vault.requestClassicalExit(address(0));

        vm.prank(alice);
        vm.expectRevert(QuantumVault.NoExitPending.selector);
        vault.executeClassicalExit();
    }

    function test_exit_expiresAfterTheWindow() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        uint256 expiredAt = block.timestamp + DELAY + vault.EXIT_WINDOW();

        vm.warp(expiredAt + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.ExitExpired.selector, expiredAt));
        vault.executeClassicalExit();

        vm.prank(alice);
        vault.requestClassicalExit(payee);
        vm.warp(block.timestamp + DELAY + vault.EXIT_WINDOW());
        vm.prank(alice);
        vault.executeClassicalExit();
        assertEq(payee.balance, 0.6 ether);
    }

    function test_exit_newRequestReplacesDestinationAndRestartsTimer() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.prank(alice);
        vault.requestClassicalExit(mallory);
        vm.warp(block.timestamp + DELAY - 1);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        uint256 executableAt = block.timestamp + DELAY;

        vm.warp(block.timestamp + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.ExitNotReady.selector, executableAt));
        vault.executeClassicalExit();

        vm.warp(executableAt);
        vm.prank(alice);
        vault.executeClassicalExit();
        assertEq(payee.balance, 0.6 ether);
        assertEq(mallory.balance, 10 ether);
    }

    function test_exit_cancelNeedsALamportSignature() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.prank(alice);
        vault.requestClassicalExit(payee);

        Request memory r = _request(alice, aliceSeed, CANCEL, address(0), 0);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.expectEmit(address(vault));
        emit QuantumVault.ClassicalExitCancelled(alice);
        _submit(alice, r, s);

        assertEq(vault.vaultOf(alice).exitTo, address(0));
        assertEq(vault.vaultOf(alice).exitExecutableAt, 0);
        assertEq(vault.vaultOf(alice).nonce, 1);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vm.expectRevert(QuantumVault.NoExitPending.selector);
        vault.executeClassicalExit();
    }

    function test_exit_cancelAfterMaturityStillWorks() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        vm.warp(block.timestamp + DELAY + 1 hours);
        _spend(alice, aliceSeed, CANCEL, address(0), 0);
        assertEq(vault.vaultOf(alice).exitTo, address(0));
    }

    function test_exit_cancelRefusesNonZeroFieldsAndSkipsWithoutAnExit() public {
        _open(alice, aliceSeed, 0.6 ether);
        _expectSkip(alice, aliceSeed, CANCEL, address(0), 0, vault.NO_EXIT());

        vm.prank(alice);
        vault.requestClassicalExit(payee);
        Request memory r = _request(alice, aliceSeed, CANCEL, address(0), 1);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVault.InvalidAmount.selector);
        _submit(alice, r, s);

        r = _request(alice, aliceSeed, CANCEL, payee, 0);
        s = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVault.InvalidAmount.selector);
        _submit(alice, r, s);
    }

    function test_exit_quantumSpendsStillWorkWhileExitIsPending() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        _spend(alice, aliceSeed, WITHDRAW, bob, 0.5 ether);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vault.executeClassicalExit();
        assertEq(payee.balance, 0.1 ether);
        assertEq(bob.balance, 10.5 ether);
    }

    function test_exit_reopenUsesKeyIndexEqualToTheNonceAndRefusesOldCommitments() public {
        _open(alice, aliceSeed, 0.6 ether);
        _spend(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vault.executeClassicalExit();

        for (uint32 k; k < 2; ++k) {
            bytes32 old = LamportSigner.commitment(aliceSeed, k);
            vm.prank(alice);
            vm.expectRevert(QuantumVault.CommitmentReused.selector);
            vault.open(old);
        }

        bytes32 fresh = LamportSigner.commitment(aliceSeed, 2);
        vm.expectEmit(address(vault));
        emit QuantumVault.VaultOpened(alice, fresh, 2);
        vm.prank(alice);
        vault.open{value: 0.2 ether}(fresh);
        assertEq(vault.vaultOf(alice).nonce, 2, "one spend plus the exit");

        _spend(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        assertEq(vault.vaultOf(alice).nonce, 3);
        assertEq(vault.vaultOf(alice).balance, 0.1 ether);
    }

    function test_exit_emptyVaultCloses() public {
        _open(alice, aliceSeed, 0);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vault.executeClassicalExit();
        assertEq(vault.vaultOf(alice).commitment, bytes32(0));
    }

    function test_attack_wrongBit() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(alice, aliceSeed, r);
        bytes32 digest = vault.messageHash(alice, 0, r.action, r.to, r.amount, r.next, r.expiry);
        uint256 i = 77;
        uint256 bit = LamportSigner.bitAt(digest, i);
        s.revealed[i] = LamportSigner.secret(aliceSeed, 0, i, 1 - bit);
        s.others[i] = LamportSigner.publicHash(aliceSeed, 0, i, bit);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submit(alice, r, s);
    }

    function test_attack_tamperedOthers() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(alice, aliceSeed, r);
        s.others[255] = bytes32(uint256(s.others[255]) ^ 1);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submit(alice, r, s);
    }

    function test_attack_tamperedRevealed() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(alice, aliceSeed, r);
        s.revealed[0] = keccak256("guess");
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submit(alice, r, s);
    }

    function test_attack_signatureFromAnotherSeed() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, mallory, 0.5 ether);
        Signature memory s = _sign(alice, mallorySeed, r);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submit(alice, r, s);
    }

    function test_attack_replayAfterRotation() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(alice, aliceSeed, r);
        _submit(alice, r, s);

        vm.expectRevert(QuantumVault.CommitmentReused.selector);
        _submit(alice, r, s);
        assertEq(payee.balance, 0.1 ether);
    }

    function test_attack_reuseOfTheSameKey() public {
        _open(alice, aliceSeed, 0.5 ether);
        bytes32 key0 = LamportSigner.commitment(aliceSeed, 0);

        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        r.next = key0;
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVault.CommitmentReused.selector);
        _submit(alice, r, s);

        _spend(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        r.next = key0;
        s = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVault.CommitmentReused.selector);
        _submit(alice, r, s);
    }

    function test_attack_crossChainReplay() public {
        vm.chainId(46630);
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(alice, aliceSeed, r);

        vm.chainId(4663);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submit(alice, r, s);

        vm.chainId(46630);
        _submit(alice, r, s);
    }

    function test_attack_crossVaultReplay() public {
        QuantumVault other = new QuantumVault(CAP, DELAY);
        _open(vault, alice, aliceSeed, 0.5 ether);
        _open(other, alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(vault, alice, aliceSeed, 0, r);

        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submit(other, alice, r, s);
        _submit(vault, alice, r, s);
        assertEq(payee.balance, 0.1 ether);
    }

    function test_attack_crossOwnerReplay() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(alice, aliceSeed, r);

        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submit(bob, r, s);
    }

    function test_attack_expiredSignatureOnlyRotates() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.warp(uint256(r.expiry) + 1);
        vm.expectEmit(address(vault));
        emit QuantumVault.SpendSkipped(alice, 0, vault.EXPIRED());
        _submit(alice, r, s);
        assertEq(payee.balance, 0);
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
        assertEq(vault.vaultOf(alice).commitment, r.next);

        vm.expectRevert(QuantumVault.CommitmentReused.selector);
        _submit(alice, r, s);
    }

    function test_attack_nonOwnerWithAValidSignature() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, mallory, 0.5 ether);
        Signature memory s = _sign(alice, aliceSeed, r);

        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, mallory));
        _submit(mallory, r, s);

        _open(mallory, mallorySeed, 0);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submit(mallory, r, s);
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
    }

    function test_attack_changedFieldsWithAnOldSignature() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(mallory, mallorySeed, 0);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(alice, aliceSeed, r);

        Request[5] memory changed;
        for (uint256 i; i < 5; ++i) {
            changed[i] = Request(r.action, r.to, r.amount, r.next, r.expiry);
        }
        changed[0].to = mallory;
        changed[1].amount = 0.5 ether;
        changed[2].next = LamportSigner.commitment(mallorySeed, 9);
        changed[3].expiry = r.expiry + 1;
        changed[4].action = TRANSFER;
        changed[4].to = mallory;
        for (uint256 i; i < 5; ++i) {
            vm.expectRevert(QuantumVault.InvalidSignature.selector);
            _submit(alice, changed[i], s);
        }
        _submit(alice, r, s);
        assertEq(payee.balance, 0.1 ether);
    }

    function test_attack_reentrancyOnWithdraw() public {
        ReentrantVaultOwner owner = new ReentrantVaultOwner(vault);
        address o = address(owner);
        owner.execute{value: 0.5 ether}(
            abi.encodeCall(QuantumVault.open, (LamportSigner.commitment(aliceSeed, 0)))
        );

        Request memory first = _request(o, aliceSeed, WITHDRAW, o, 0.1 ether);
        Signature memory s1 = _sign(o, aliceSeed, first);
        bytes32 digest2 = vault.messageHash(
            o, 1, WITHDRAW, o, 0.4 ether, LamportSigner.commitment(aliceSeed, 2), first.expiry
        );
        Signature memory s2;
        (s2.revealed, s2.others) = LamportSigner.sign(aliceSeed, 1, digest2);
        owner.setReentry(
            abi.encodeCall(
                QuantumVault.quantumSend,
                (
                    WITHDRAW,
                    o,
                    0.4 ether,
                    LamportSigner.commitment(aliceSeed, 2),
                    first.expiry,
                    s2.revealed,
                    s2.others
                )
            )
        );

        // The guard makes the reentrant spend revert inside the payout, so the payout fails and is
        // skipped: the outer key is consumed and nothing leaves the vault.
        vm.expectEmit(address(vault));
        emit QuantumVault.SpendSkipped(o, 0, vault.PAYOUT_FAILED());
        owner.execute(
            abi.encodeCall(
                QuantumVault.quantumSend,
                (WITHDRAW, o, 0.1 ether, first.next, first.expiry, s1.revealed, s1.others)
            )
        );
        assertEq(vault.vaultOf(o).balance, 0.5 ether);
        assertEq(vault.vaultOf(o).nonce, 1);
        assertEq(o.balance, 0);
    }

    function test_attack_reentrancyOnClassicalExit() public {
        ReentrantVaultOwner owner = new ReentrantVaultOwner(vault);
        owner.execute{value: 0.5 ether}(
            abi.encodeCall(QuantumVault.open, (LamportSigner.commitment(aliceSeed, 0)))
        );
        owner.execute(abi.encodeCall(QuantumVault.requestClassicalExit, (address(owner))));
        vm.warp(block.timestamp + DELAY);
        owner.setReentry(abi.encodeCall(QuantumVault.executeClassicalExit, ()));

        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        owner.execute(abi.encodeCall(QuantumVault.executeClassicalExit, ()));
        assertEq(vault.vaultOf(address(owner)).balance, 0.5 ether);
    }

    function test_attack_walletKeyAloneCannotMoveFundsQuickly() public {
        _open(alice, aliceSeed, 0.8 ether);
        // The attacker holds alice's wallet key (prank) but not the one-time secret.
        Request memory r = _request(alice, aliceSeed, WITHDRAW, mallory, 0.8 ether);
        Signature memory forged = _sign(alice, mallorySeed, r);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submit(alice, r, forged);

        vm.prank(alice);
        vault.requestClassicalExit(mallory);
        vm.warp(block.timestamp + DELAY - 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.ExitNotReady.selector, block.timestamp + 1));
        vault.executeClassicalExit();

        _spend(alice, aliceSeed, CANCEL, address(0), 0);
        vm.warp(block.timestamp + 1);
        vm.prank(alice);
        vm.expectRevert(QuantumVault.NoExitPending.selector);
        vault.executeClassicalExit();
        assertEq(mallory.balance, 10 ether);
        assertEq(vault.vaultOf(alice).balance, 0.8 ether);
    }

    function testFuzz_lamport_roundTripAndBitFlip(bytes32 seed, uint32 keyIndex, bytes32 digest, uint8 flip)
        public
        view
    {
        bytes32 c = LamportSigner.commitment(seed, keyIndex);
        (bytes32[256] memory revealed, bytes32[256] memory others) =
            LamportSigner.sign(seed, keyIndex, digest);
        assertTrue(lamport.verify(c, digest, revealed, others));
        bytes32 flipped = bytes32(uint256(digest) ^ (uint256(1) << flip));
        assertFalse(lamport.verify(c, flipped, revealed, others));
    }

    function testFuzz_lamport_anyChangedWordFails(
        bytes32 seed,
        bytes32 digest,
        uint8 index,
        bool inOthers,
        bytes32 value
    ) public view {
        bytes32 c = LamportSigner.commitment(seed, 0);
        (bytes32[256] memory revealed, bytes32[256] memory others) = LamportSigner.sign(seed, 0, digest);
        if (inOthers) {
            vm.assume(others[index] != value);
            others[index] = value;
        } else {
            vm.assume(revealed[index] != value);
            revealed[index] = value;
        }
        assertFalse(lamport.verify(c, digest, revealed, others));
    }

    function testFuzz_send_withdrawAnyAmount(uint256 deposited, uint256 amount) public {
        deposited = bound(deposited, 1, CAP);
        amount = bound(amount, 1, deposited);
        _open(alice, aliceSeed, deposited);
        _spend(alice, aliceSeed, WITHDRAW, payee, amount);
        assertEq(vault.vaultOf(alice).balance, deposited - amount);
        assertEq(payee.balance, amount);
        assertEq(address(vault).balance, deposited - amount);
    }

    function testFuzz_deposit_capHolds(uint256 first, uint256 second) public {
        first = bound(first, 0, CAP);
        second = bound(second, 1, 2 * CAP);
        _open(alice, aliceSeed, first);
        vm.prank(bob);
        if (first + second > CAP) {
            vm.expectRevert(abi.encodeWithSelector(QuantumVault.CapExceeded.selector, first + second, CAP));
        }
        vault.depositTo{value: second}(alice);
        assertLe(vault.vaultOf(alice).balance, CAP);
    }

    function testFuzz_send_expiry(uint64 expiry, uint256 when) public {
        expiry = uint64(bound(expiry, START_TIME, START_TIME + 30 days));
        when = bound(when, START_TIME, START_TIME + 60 days);
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        r.expiry = expiry;
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.warp(when);
        _submit(alice, r, s);
        assertEq(vault.vaultOf(alice).nonce, 1, "a valid signature always consumes its key");
        assertEq(payee.balance, when > expiry ? 0 : 0.1 ether);
    }

    /// @dev Tests run isolated (`isolate = true`), so each top-level call is metered as its own
    /// transaction: the total includes the 21,000 base cost and the calldata cost under Ethereum
    /// rules (16 gas per non-zero byte, 4 per zero byte), which this test separates out.
    function test_gas_quantumSend() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0);
        vm.deal(payee, 1);

        _measure("WITHDRAW to an existing account", _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether));
        _measure("TRANSFER_TO_VAULT", _request(alice, aliceSeed, TRANSFER, bob, 0.1 ether));
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        _measure("CANCEL_EXIT", _request(alice, aliceSeed, CANCEL, address(0), 0));
        _measure("ROTATE", _request(alice, aliceSeed, ROTATE, address(0), 0));

        (address carol, uint256 carolKey) = makeAddrAndKey("carol");
        vm.deal(carol, 1 ether);
        bytes32 carolSeed = keccak256("carol seed");
        _open(carol, carolSeed, 0.5 ether);
        Request memory r = _request(carol, carolSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(carol, carolSeed, r);
        bytes memory ownerSig = _ownerSig(carolKey, carol, r);
        bytes memory data = abi.encodeCall(
            QuantumVault.quantumSendFor,
            (carol, r.action, r.to, r.amount, r.next, r.expiry, ownerSig, s.revealed, s.others)
        );
        _submitFor(bob, carol, r, ownerSig, s);
        _log("relayed WITHDRAW", data);
    }

    function _measure(string memory label, Request memory r) internal {
        Signature memory s = _sign(alice, aliceSeed, r);
        bytes memory data = abi.encodeCall(
            QuantumVault.quantumSend, (r.action, r.to, r.amount, r.next, r.expiry, s.revealed, s.others)
        );
        _submit(alice, r, s);
        _log(label, data);
    }

    function _log(string memory label, bytes memory data) internal view {
        uint256 calldataGas;
        for (uint256 i; i < data.length; ++i) {
            calldataGas += data[i] == 0 ? 4 : 16;
        }
        uint256 total = vm.lastFrameGas().gasTotalUsed;
        uint256 execution = total - 21_000 - calldataGas;
        console2.log(label);
        console2.log("  calldata bytes", data.length);
        console2.log("  total as a transaction", total);
        console2.log("  base plus calldata", 21_000 + calldataGas);
        console2.log("  execution", execution);
        assertLt(execution, 250_000);
    }
}
