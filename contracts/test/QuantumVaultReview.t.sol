// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {QuantumVault} from "../src/quantum/QuantumVault.sol";
import {QuantumVaultBase} from "./utils/QuantumVaultBase.sol";
import {LamportSigner} from "./utils/LamportSigner.sol";

/// @dev Reproductions for the internal review in `reviews/2026-12-09-quantum-vault.md`. Each test
/// pins down current behavior that the review reports, so a fix shows up as a failing test.
contract QuantumVaultReviewTest is QuantumVaultBase {
    uint8 internal constant TRANSFER = 1;
    uint8 internal constant WITHDRAW = 2;
    uint8 internal constant CANCEL = 3;

    /// L-1: ETH that reaches a vault while a classical exit is pending leaves with that exit.
    function test_review_L1_depositDuringPendingExitLeavesWithTheExit() public {
        _open(alice, aliceSeed, 0.2 ether);

        // Someone holding the derived wallet key requests an exit to their own address.
        vm.prank(alice);
        vault.requestClassicalExit(mallory);

        // Deposits are still accepted during the timelock, from the owner and from anyone else.
        vm.prank(alice);
        vault.deposit{value: 0.1 ether}();
        vm.prank(bob);
        vault.depositTo{value: 0.3 ether}(alice);
        assertEq(vault.vaultOf(alice).balance, 0.6 ether);

        uint256 before = mallory.balance;
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vault.executeClassicalExit();
        assertEq(mallory.balance - before, 0.6 ether, "the late deposits left with the exit");
    }

    /// M-1: a third party can make a signed transfer revert, which publishes the one-time
    /// signature while the key stays current.
    function test_review_M1_thirdPartyFillsTheReceiverToTheCap() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0);
        Request memory r = _request(alice, aliceSeed, TRANSFER, bob, 0.4 ether);
        Signature memory s = _sign(alice, aliceSeed, r);

        // Before the spend lands, anyone tops up the receiver so the transfer would cross the cap.
        vm.prank(mallory);
        vault.depositTo{value: 0.7 ether}(bob);

        vm.expectRevert(abi.encodeWithSelector(QuantumVault.CapExceeded.selector, 1.1 ether, CAP));
        _submit(alice, r, s);
        assertEq(vault.vaultOf(alice).nonce, 0, "the key that signed is still the current key");
        assertEq(vault.vaultOf(alice).commitment, LamportSigner.commitment(aliceSeed, 0));
    }

    /// M-1: the receiver can do the same by closing its vault.
    function test_review_M1_receiverClosesItsVault() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0.1 ether);
        vm.prank(bob);
        vault.requestClassicalExit(bob);
        vm.warp(block.timestamp + DELAY);

        // Alice signs a transfer to Bob's open vault; Bob closes it before the spend lands.
        Request memory r = _request(alice, aliceSeed, TRANSFER, bob, 0.4 ether);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.prank(bob);
        vault.executeClassicalExit();

        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, bob));
        _submit(alice, r, s);
        assertEq(vault.vaultOf(alice).nonce, 0);
    }

    /// M-1: a second signature from the same key, after the first expired unused, lets anyone with
    /// both sign other digests with that key.
    function test_review_M1_twoSignaturesFromOneKeySignAThirdDigest() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory first = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s1 = _sign(alice, aliceSeed, first);

        // The first request is included too late: it reverts and its signature is now public.
        vm.warp(first.expiry + 1);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.Expired.selector, first.expiry));
        _submit(alice, first, s1);

        // The owner signs a fresh request with the same key, as the vault nonce has not moved.
        Request memory second = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s2 = _sign(alice, aliceSeed, second);

        bytes32 d1 =
            vault.messageHash(alice, 0, first.action, first.to, first.amount, first.next, first.expiry);
        bytes32 d2 =
            vault.messageHash(alice, 0, second.action, second.to, second.amount, second.next, second.expiry);

        // Every bit where the two digests differ now has both secrets public.
        uint256 free;
        uint256 lastFree;
        for (uint256 i; i < 256; ++i) {
            if (LamportSigner.bitAt(d1, i) != LamportSigner.bitAt(d2, i)) {
                ++free;
                lastFree = i;
            }
        }
        assertGt(free, 64, "about half the bits differ between two digests");

        // A third digest that neither signature covers: d1 with one free bit flipped. It is
        // signed from the two public signatures alone, without the seed.
        bytes32 d3 = d1 ^ bytes32(uint256(1) << (255 - lastFree));
        bytes32[256] memory revealed;
        bytes32[256] memory others;
        for (uint256 i; i < 256; ++i) {
            bool fromFirst = LamportSigner.bitAt(d3, i) == LamportSigner.bitAt(d1, i);
            revealed[i] = fromFirst ? s1.revealed[i] : s2.revealed[i];
            others[i] = fromFirst ? s1.others[i] : s2.others[i];
        }
        assertTrue(d3 != d1 && d3 != d2);
        assertTrue(lamport.verify(LamportSigner.commitment(aliceSeed, 0), d3, revealed, others));
    }

    /// I-4: ETH forced into the contract is not credited to any vault and cannot be withdrawn.
    function test_review_I4_forcedEthIsStuckButHarmless() public {
        _open(alice, aliceSeed, 0.5 ether);
        vm.deal(address(vault), address(vault).balance + 1 ether);
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);

        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.6 ether);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.expectRevert(
            abi.encodeWithSelector(QuantumVault.InsufficientBalance.selector, 0.5 ether, 0.6 ether)
        );
        _submit(alice, r, s);
    }

    /// I-5: there is no rotate-only action; rotating a key costs a spend of at least 1 wei.
    function test_review_I5_rotationNeedsASpendOfOneWei() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory zero = _request(alice, aliceSeed, WITHDRAW, alice, 0);
        Signature memory s = _sign(alice, aliceSeed, zero);
        vm.expectRevert(QuantumVault.InvalidAmount.selector);
        _submit(alice, zero, s);

        _spend(alice, aliceSeed, WITHDRAW, alice, 1);
        assertEq(vault.vaultOf(alice).nonce, 1);
        assertEq(vault.vaultOf(alice).commitment, LamportSigner.commitment(aliceSeed, 1));
    }

    /// L-4: an exit that passed its window still shows as pending until it is replaced or cancelled.
    function test_review_L4_expiredExitStillShowsAsPending() public {
        _open(alice, aliceSeed, 0.5 ether);
        vm.prank(alice);
        vault.requestClassicalExit(mallory);
        uint256 expiredAt = block.timestamp + DELAY + vault.EXIT_WINDOW();

        vm.warp(expiredAt + 1);
        assertEq(vault.vaultOf(alice).exitTo, mallory, "still visible");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.ExitExpired.selector, expiredAt));
        vault.executeClassicalExit();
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

        // The wallet key alone opens the vault again, with a commitment from another seed.
        vm.prank(alice);
        vault.open(LamportSigner.commitment(mallorySeed, 7));
        vm.prank(bob);
        vault.depositTo{value: 0.1 ether}(alice);

        assertEq(vault.vaultOf(alice).balance, 0.1 ether);
        assertEq(vault.vaultOf(alice).commitment, LamportSigner.commitment(mallorySeed, 7));
    }
}
