// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {QuantumVault} from "../src/quantum/QuantumVault.sol";
import {QuantumVaultBase} from "./utils/QuantumVaultBase.sol";
import {LamportSigner} from "./utils/LamportSigner.sol";

/// @dev Regression tests for the internal review in `reviews/2026-12-09-quantum-vault.md`. The
/// review reproduced each finding against the first version; each test here pins down how the
/// second version behaves instead, named by the finding id.
contract QuantumVaultReviewTest is QuantumVaultBase {
    uint8 internal constant TRANSFER = 1;
    uint8 internal constant WITHDRAW = 2;
    uint8 internal constant CANCEL = 3;
    uint8 internal constant ROTATE = 4;

    /// L-1: no ETH can join a vault while a classical exit is pending, so the exit takes only what
    /// was there when it was requested.
    function test_review_L1_depositsAreRefusedDuringAPendingExit() public {
        _open(alice, aliceSeed, 0.2 ether);
        _open(bob, bobSeed, 0.5 ether);
        vm.prank(alice);
        vault.requestClassicalExit(mallory);

        vm.prank(alice);
        vm.expectRevert(QuantumVault.ExitPending.selector);
        vault.deposit{value: 0.1 ether}();
        vm.prank(bob);
        vm.expectRevert(QuantumVault.ExitPending.selector);
        vault.depositTo{value: 0.3 ether}(alice);
        _expectSkip(bob, bobSeed, TRANSFER, alice, 0.3 ether, vault.RECEIVER_EXITING());

        uint256 before = mallory.balance;
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vault.executeClassicalExit();
        assertEq(mallory.balance - before, 0.2 ether, "only the balance at request time left");
    }

    /// M-1: a third party who fills the receiver to the cap now only turns the transfer into a skip
    /// that still consumes the key.
    function test_review_M1_receiverAtCapNowSkipsAndConsumesTheKey() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0);
        Request memory r = _request(alice, aliceSeed, TRANSFER, bob, 0.4 ether);
        Signature memory s = _sign(alice, aliceSeed, r);

        vm.prank(mallory);
        vault.depositTo{value: 0.7 ether}(bob);

        vm.expectEmit(address(vault));
        emit QuantumVault.SpendSkipped(alice, 0, vault.RECEIVER_CAP());
        _submit(alice, r, s);
        assertEq(vault.vaultOf(alice).nonce, 1, "the key that signed is retired");
        assertEq(vault.vaultOf(alice).commitment, r.next);
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
    }

    /// M-1: the same holds when the receiver closes its vault before the spend lands.
    function test_review_M1_closedReceiverNowSkipsAndConsumesTheKey() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0.1 ether);
        vm.prank(bob);
        vault.requestClassicalExit(bob);
        vm.warp(block.timestamp + DELAY);

        Request memory r = _request(alice, aliceSeed, TRANSFER, bob, 0.4 ether);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.prank(bob);
        vault.executeClassicalExit();

        vm.expectEmit(address(vault));
        emit QuantumVault.SpendSkipped(alice, 0, vault.NO_RECEIVER());
        _submit(alice, r, s);
        assertEq(vault.vaultOf(alice).nonce, 1);
    }

    /// M-1: a request included too late still rotates the key, so the owner's next request is
    /// signed by a fresh key and no key ever signs two digests.
    function test_review_M1_expiredRequestRotatesSoNoKeySignsTwice() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory first = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s1 = _sign(alice, aliceSeed, first);

        vm.warp(first.expiry + 1);
        vm.expectEmit(address(vault));
        emit QuantumVault.SpendSkipped(alice, 0, vault.EXPIRED());
        _submit(alice, first, s1);
        assertEq(vault.vaultOf(alice).nonce, 1);
        assertEq(vault.vaultOf(alice).commitment, LamportSigner.commitment(aliceSeed, 1));

        // A second signature from key 0 is no longer accepted for anything.
        Request memory again = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory stale = _sign(vault, alice, aliceSeed, 0, again);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submit(alice, again, stale);

        _spend(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        assertEq(payee.balance, 0.1 ether);
    }

    /// M-2: anyone can submit a spend for the owner when the owner authorizes it with an EIP-712
    /// signature, so the owner's wallet never has to send a transaction.
    function test_review_M2_anyoneCanRelayWithTheOwnersSignature() public {
        (address carol, uint256 carolKey) = makeAddrAndKey("carol");
        bytes32 seed = keccak256("carol seed");
        vm.deal(carol, 1 ether);
        _open(carol, seed, 0.5 ether);

        Request memory r = _request(carol, seed, WITHDRAW, payee, 0.2 ether);
        Signature memory s = _sign(carol, seed, r);
        _submitFor(mallory, carol, r, _ownerSig(carolKey, carol, r), s);
        assertEq(payee.balance, 0.2 ether);
        assertEq(vault.vaultOf(carol).nonce, 1);
    }

    /// L-3: the outcome of a request can be checked before anything is signed.
    function test_review_L3_previewNeedsNoSignature() public {
        _open(alice, aliceSeed, 0.5 ether);
        uint64 expiry = uint64(block.timestamp + 1 hours);
        bytes32 next = LamportSigner.commitment(aliceSeed, 1);
        assertEq(
            vault.previewSend(alice, WITHDRAW, payee, 0.6 ether, next, expiry), vault.INSUFFICIENT_BALANCE()
        );
        assertEq(vault.previewSend(alice, TRANSFER, bob, 0.1 ether, next, expiry), vault.NO_RECEIVER());
        assertEq(vault.previewSend(alice, WITHDRAW, payee, 0.1 ether, next, expiry), 0);
        bytes32 current = LamportSigner.commitment(aliceSeed, 0);
        vm.expectRevert(QuantumVault.CommitmentReused.selector);
        vault.previewSend(alice, WITHDRAW, payee, 0.1 ether, current, expiry);
        assertEq(vault.vaultOf(alice).nonce, 0);
    }

    /// L-4: an exit past its window reports as expired, and deposits are accepted again.
    function test_review_L4_expiredExitReportsAsExpired() public {
        _open(alice, aliceSeed, 0.5 ether);
        vm.prank(alice);
        vault.requestClassicalExit(mallory);
        uint256 expiredAt = block.timestamp + DELAY + vault.EXIT_WINDOW();

        vm.warp(expiredAt + 1);
        assertEq(vault.exitState(alice), vault.EXIT_EXPIRED());
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.ExitExpired.selector, expiredAt));
        vault.executeClassicalExit();
        vm.prank(bob);
        vault.depositTo{value: 0.1 ether}(alice);
        assertEq(vault.vaultOf(alice).balance, 0.6 ether);
    }

    /// L-5: the exit retires the current key, so a re-open follows the key index equals nonce rule.
    function test_review_L5_exitRetiresTheCurrentKey() public {
        _open(alice, aliceSeed, 0.2 ether);
        vm.prank(alice);
        vault.requestClassicalExit(alice);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vault.executeClassicalExit();
        assertEq(vault.vaultOf(alice).nonce, 1);

        vm.prank(alice);
        vm.expectRevert(QuantumVault.CommitmentReused.selector);
        vault.open(LamportSigner.commitment(aliceSeed, 0));
        vm.prank(alice);
        vault.open{value: 0.1 ether}(LamportSigner.commitment(aliceSeed, 1));
        _spend(alice, aliceSeed, WITHDRAW, payee, 0.05 ether);
        assertEq(payee.balance, 0.05 ether);
    }

    /// I-4: ETH forced into the contract is not credited to any vault and cannot be withdrawn.
    function test_review_I4_forcedEthIsStuckButHarmless() public {
        _open(alice, aliceSeed, 0.5 ether);
        vm.deal(address(vault), address(vault).balance + 1 ether);
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);

        _expectSkip(alice, aliceSeed, WITHDRAW, payee, 0.6 ether, vault.INSUFFICIENT_BALANCE());
        assertEq(address(vault).balance, 1.5 ether);
        assertEq(payee.balance, 0);
    }

    /// I-5: ROTATE replaces the key without moving funds; a zero-amount spend is still refused.
    function test_review_I5_rotateNeedsNoSpend() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory zero = _request(alice, aliceSeed, WITHDRAW, alice, 0);
        Signature memory s = _sign(alice, aliceSeed, zero);
        vm.expectRevert(QuantumVault.InvalidAmount.selector);
        _submit(alice, zero, s);

        _spend(alice, aliceSeed, ROTATE, address(0), 0);
        assertEq(vault.vaultOf(alice).nonce, 1);
        assertEq(vault.vaultOf(alice).commitment, LamportSigner.commitment(aliceSeed, 1));
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
    }

    /// I-6: after an exit, whoever holds the wallet key can re-open the vault with their own
    /// one-time key, and later deposits to that owner land behind it.
    function test_review_I6_walletKeyHolderReopensAClosedVault() public {
        _open(alice, aliceSeed, 0.2 ether);
        vm.prank(alice);
        vault.requestClassicalExit(alice);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vault.executeClassicalExit();

        vm.prank(alice);
        vault.open(LamportSigner.commitment(mallorySeed, 7));
        vm.prank(bob);
        vault.depositTo{value: 0.1 ether}(alice);

        assertEq(vault.vaultOf(alice).balance, 0.1 ether);
        assertEq(vault.vaultOf(alice).commitment, LamportSigner.commitment(mallorySeed, 7));
    }
}
