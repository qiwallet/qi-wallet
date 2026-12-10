// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {QuantumVault} from "../src/quantum/QuantumVault.sol";
import {QuantumVaultBase} from "./utils/QuantumVaultBase.sol";
import {LamportSigner} from "./utils/LamportSigner.sol";
import {ByteCheckingOwner, ContractOwner, GasHungryReceiver, NoReceive} from "./mocks/VaultActors.sol";

/// @dev Behavior added in the second vault version: skips instead of reverts, ROTATE, relayed
/// spends, deposits refused during an exit, exit states and the preview.
contract QuantumVaultV2Test is QuantumVaultBase {
    uint8 internal constant TRANSFER = 1;
    uint8 internal constant WITHDRAW = 2;
    uint8 internal constant CANCEL = 3;
    uint8 internal constant ROTATE = 4;

    address internal carol;
    uint256 internal carolKey;
    uint256 internal malloryKey;
    bytes32 internal carolSeed = keccak256("carol seed");

    function setUp() public override {
        super.setUp();
        (carol, carolKey) = makeAddrAndKey("carol");
        (, malloryKey) = makeAddrAndKey("mallory key");
        vm.deal(carol, 10 ether);
    }

    // Skip reasons

    function test_skip_expired() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.warp(uint256(r.expiry) + 1);
        vm.expectEmit(address(vault));
        emit QuantumVault.KeyRotated(alice, 1, r.next);
        vm.expectEmit(address(vault));
        emit QuantumVault.SpendSkipped(alice, 0, vault.EXPIRED());
        _submit(alice, r, s);
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
        assertEq(payee.balance, 0);
    }

    function test_skip_insufficientBalance() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0);
        _expectSkip(alice, aliceSeed, WITHDRAW, payee, 0.6 ether, vault.INSUFFICIENT_BALANCE());
        _expectSkip(alice, aliceSeed, TRANSFER, bob, 0.6 ether, vault.INSUFFICIENT_BALANCE());
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
    }

    function test_skip_noReceiver() public {
        _open(alice, aliceSeed, 0.5 ether);
        _expectSkip(alice, aliceSeed, TRANSFER, bob, 0.1 ether, vault.NO_RECEIVER());
        _expectSkip(alice, aliceSeed, TRANSFER, alice, 0.1 ether, vault.NO_RECEIVER());
    }

    function test_skip_receiverExitingWhileWaitingOrExecutable() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0.1 ether);
        vm.prank(bob);
        vault.requestClassicalExit(bob);
        _expectSkip(alice, aliceSeed, TRANSFER, bob, 0.1 ether, vault.RECEIVER_EXITING());
        vm.warp(block.timestamp + DELAY);
        _expectSkip(alice, aliceSeed, TRANSFER, bob, 0.1 ether, vault.RECEIVER_EXITING());

        vm.warp(block.timestamp + vault.EXIT_WINDOW() + 1);
        _spend(alice, aliceSeed, TRANSFER, bob, 0.1 ether);
        assertEq(vault.vaultOf(bob).balance, 0.2 ether, "an expired exit no longer blocks transfers");
    }

    function test_skip_receiverCap() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0.95 ether);
        _expectSkip(alice, aliceSeed, TRANSFER, bob, 0.1 ether, vault.RECEIVER_CAP());
        assertEq(vault.vaultOf(bob).balance, 0.95 ether);
    }

    function test_skip_noExit() public {
        _open(alice, aliceSeed, 0.5 ether);
        _expectSkip(alice, aliceSeed, CANCEL, address(0), 0, vault.NO_EXIT());
    }

    function test_skip_payoutFailedRestoresTheBalance() public {
        _open(alice, aliceSeed, 0.5 ether);
        address sink = address(new NoReceive());
        _expectSkip(alice, aliceSeed, WITHDRAW, sink, 0.2 ether, vault.PAYOUT_FAILED());
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
        assertEq(address(vault).balance, 0.5 ether);
    }

    function test_skip_anExpiredExitCanStillBeCancelled() public {
        _open(alice, aliceSeed, 0.5 ether);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        vm.warp(block.timestamp + DELAY + vault.EXIT_WINDOW() + 1);
        assertEq(vault.exitState(alice), vault.EXIT_EXPIRED());
        Request memory r = _request(alice, aliceSeed, CANCEL, address(0), 0);
        r.expiry = uint64(block.timestamp + 1 hours);
        _submit(alice, r, _sign(alice, aliceSeed, r));
        assertEq(vault.exitState(alice), vault.EXIT_NONE());
    }

    // ROTATE

    function test_rotate_changesOnlyTheKey() public {
        _open(alice, aliceSeed, 0.5 ether);
        Request memory r = _request(alice, aliceSeed, ROTATE, address(0), 0);
        Signature memory s = _sign(alice, aliceSeed, r);
        vm.recordLogs();
        _submit(alice, r, s);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1, "only KeyRotated");
        assertEq(logs[0].topics[0], QuantumVault.KeyRotated.selector);

        QuantumVault.VaultInfo memory info = vault.vaultOf(alice);
        assertEq(info.nonce, 1);
        assertEq(info.commitment, LamportSigner.commitment(aliceSeed, 1));
        assertEq(info.balance, 0.5 ether);
        _spend(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        assertEq(payee.balance, 0.1 ether);
    }

    // Relayed spends

    function test_relay_eoaOwner() public {
        _open(carol, carolSeed, 0.5 ether);
        Request memory r = _request(carol, carolSeed, WITHDRAW, payee, 0.2 ether);
        Signature memory s = _sign(carol, carolSeed, r);
        bytes memory ownerSig = _ownerSig(carolKey, carol, r);
        uint256 carolBefore = carol.balance;

        vm.expectEmit(address(vault));
        emit QuantumVault.Withdrawn(carol, payee, 0.2 ether);
        _submitFor(mallory, carol, r, ownerSig, s);

        assertEq(payee.balance, 0.2 ether);
        assertEq(vault.vaultOf(carol).balance, 0.3 ether);
        assertEq(vault.vaultOf(carol).nonce, 1);
        assertEq(carol.balance, carolBefore, "the owner paid nothing");
    }

    function test_relay_contractOwnerThroughErc1271() public {
        ContractOwner wallet = new ContractOwner(vault);
        address w = address(wallet);
        wallet.open{value: 0.5 ether}(LamportSigner.commitment(carolSeed, 0));
        Request memory r = _request(w, carolSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(w, carolSeed, r);

        vm.expectRevert(QuantumVault.InvalidOwnerSignature.selector);
        _submitFor(mallory, w, r, "", s);

        wallet.approve(vault.sendTypedDataHash(w, 0, r.action, r.to, r.amount, r.next, r.expiry));
        _submitFor(mallory, w, r, "", s);
        assertEq(payee.balance, 0.1 ether);
        assertEq(vault.vaultOf(w).nonce, 1);
    }

    /// @dev I-9 differential check on the optimized build: the ERC-1271 call must carry the exact
    /// signature bytes, including lengths that are not a multiple of 32 (padding) and one that is.
    function test_relay_erc1271ReceivesTheExactSignatureBytes() public {
        uint256[3] memory lengths = [uint256(65), 97, 128];
        for (uint256 k; k < lengths.length; ++k) {
            ByteCheckingOwner wallet = new ByteCheckingOwner(vault);
            address w = address(wallet);
            bytes32 seed = keccak256(abi.encode("erc1271-bytes", k));
            wallet.open{value: 0.2 ether}(LamportSigner.commitment(seed, 0));
            Request memory r = _request(w, seed, WITHDRAW, payee, 0.01 ether);
            Signature memory s = _sign(w, seed, r);
            bytes32 typed = vault.sendTypedDataHash(w, 0, r.action, r.to, r.amount, r.next, r.expiry);

            bytes memory sig = new bytes(lengths[k]);
            for (uint256 i; i < sig.length; ++i) {
                sig[i] = bytes1(uint8(uint256(keccak256(abi.encode(k, i)))));
            }
            wallet.expect(typed, sig);

            bytes memory tampered = bytes.concat(sig);
            tampered[tampered.length - 1] ^= 0x01;
            vm.expectRevert(QuantumVault.InvalidOwnerSignature.selector);
            _submitFor(mallory, w, r, tampered, s);

            uint256 before = payee.balance;
            _submitFor(mallory, w, r, sig, s);
            assertEq(payee.balance - before, 0.01 ether);
            assertEq(vault.vaultOf(w).nonce, 1);
        }
    }

    function test_relay_refusesAWrongSigner() public {
        _open(carol, carolSeed, 0.5 ether);
        Request memory r = _request(carol, carolSeed, WITHDRAW, mallory, 0.5 ether);
        Signature memory s = _sign(carol, carolSeed, r);
        bytes memory sig = _ownerSig(malloryKey, carol, r);
        vm.expectRevert(QuantumVault.InvalidOwnerSignature.selector);
        _submitFor(mallory, carol, r, sig, s);
        assertEq(vault.vaultOf(carol).nonce, 0);
    }

    function test_relay_refusesAReplayAfterRotation() public {
        _open(carol, carolSeed, 0.5 ether);
        Request memory r = _request(carol, carolSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s = _sign(carol, carolSeed, r);
        bytes memory ownerSig = _ownerSig(carolKey, carol, r);
        _submitFor(mallory, carol, r, ownerSig, s);

        vm.expectRevert(QuantumVault.InvalidOwnerSignature.selector);
        _submitFor(mallory, carol, r, ownerSig, s);
        assertEq(payee.balance, 0.1 ether);
    }

    function test_relay_refusesASignatureForOtherFields() public {
        _open(carol, carolSeed, 0.5 ether);
        Request memory r = _request(carol, carolSeed, WITHDRAW, payee, 0.1 ether);
        bytes memory ownerSig = _ownerSig(carolKey, carol, r);

        Request memory changed = Request(r.action, mallory, 0.5 ether, r.next, r.expiry);
        Signature memory s = _sign(carol, carolSeed, changed);
        vm.expectRevert(QuantumVault.InvalidOwnerSignature.selector);
        _submitFor(mallory, carol, changed, ownerSig, s);
        assertEq(vault.vaultOf(carol).balance, 0.5 ether);
    }

    function test_relay_stillNeedsTheOneTimeKey() public {
        _open(carol, carolSeed, 0.5 ether);
        Request memory r = _request(carol, carolSeed, WITHDRAW, mallory, 0.5 ether);
        Signature memory forged = _sign(carol, mallorySeed, r);
        bytes memory ownerSig = _ownerSig(carolKey, carol, r);
        vm.expectRevert(QuantumVault.InvalidSignature.selector);
        _submitFor(mallory, carol, r, ownerSig, forged);
    }

    function test_relay_starvedPayoutRevertsSoTheSameRequestCanBeResent() public {
        _open(carol, carolSeed, 0.5 ether);
        address hungry = address(new GasHungryReceiver());
        Request memory r = _request(carol, carolSeed, WITHDRAW, hungry, 0.1 ether);
        Signature memory s = _sign(carol, carolSeed, r);
        bytes memory ownerSig = _ownerSig(carolKey, carol, r);
        bytes memory data = abi.encodeCall(
            QuantumVault.quantumSendFor,
            (carol, r.action, r.to, r.amount, r.next, r.expiry, ownerSig, s.revealed, s.others)
        );

        vm.prank(mallory);
        (bool ok, bytes memory ret) = address(vault).call{gas: 420_000}(data);
        assertFalse(ok);
        assertEq(bytes4(ret), QuantumVault.InsufficientGas.selector);
        assertEq(vault.vaultOf(carol).nonce, 0, "nothing changed, so the identical request stays valid");

        _submitFor(mallory, carol, r, ownerSig, s);
        assertEq(hungry.balance, 0.1 ether);
        assertEq(vault.vaultOf(carol).nonce, 1);
    }

    function test_relay_refusingRecipientIsSkippedNotReverted() public {
        _open(carol, carolSeed, 0.5 ether);
        address sink = address(new NoReceive());
        Request memory r = _request(carol, carolSeed, WITHDRAW, sink, 0.1 ether);
        Signature memory s = _sign(carol, carolSeed, r);
        bytes memory ownerSig = _ownerSig(carolKey, carol, r);
        vm.expectEmit(address(vault));
        emit QuantumVault.SpendSkipped(carol, 0, vault.PAYOUT_FAILED());
        _submitFor(mallory, carol, r, ownerSig, s);
        assertEq(vault.vaultOf(carol).balance, 0.5 ether);
        assertEq(vault.vaultOf(carol).nonce, 1);
    }

    function test_relay_missingVaultIsRefused() public {
        Request memory r = _request(carol, carolSeed, WITHDRAW, payee, 0.1 ether);
        Signature memory s;
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, carol));
        _submitFor(mallory, carol, r, "", s);
    }

    // Deposits during an exit

    function test_deposit_refusedWhileAnExitWaitsOrIsExecutable() public {
        _open(alice, aliceSeed, 0.2 ether);
        vm.prank(alice);
        vault.requestClassicalExit(payee);

        vm.prank(alice);
        vm.expectRevert(QuantumVault.ExitPending.selector);
        vault.deposit{value: 0.1 ether}();
        vm.prank(bob);
        vm.expectRevert(QuantumVault.ExitPending.selector);
        vault.depositTo{value: 0.1 ether}(alice);

        vm.warp(block.timestamp + DELAY);
        vm.prank(bob);
        vm.expectRevert(QuantumVault.ExitPending.selector);
        vault.depositTo{value: 0.1 ether}(alice);

        vm.warp(block.timestamp + vault.EXIT_WINDOW() + 1);
        vm.prank(bob);
        vault.depositTo{value: 0.1 ether}(alice);
        assertEq(vault.vaultOf(alice).balance, 0.3 ether, "an expired exit no longer blocks deposits");
    }

    function test_deposit_allowedAgainAfterACancel() public {
        _open(alice, aliceSeed, 0.2 ether);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        _spend(alice, aliceSeed, CANCEL, address(0), 0);
        vm.prank(alice);
        vault.deposit{value: 0.1 ether}();
        assertEq(vault.vaultOf(alice).balance, 0.3 ether);
    }

    // Exit state and the key after an exit

    function test_exitState_values() public {
        assertEq(vault.exitState(alice), vault.EXIT_NONE());
        _open(alice, aliceSeed, 0.2 ether);
        assertEq(vault.exitState(alice), vault.EXIT_NONE());

        vm.prank(alice);
        vault.requestClassicalExit(payee);
        uint256 executableAt = block.timestamp + DELAY;
        assertEq(vault.exitState(alice), vault.EXIT_WAITING());
        vm.warp(executableAt - 1);
        assertEq(vault.exitState(alice), vault.EXIT_WAITING());
        vm.warp(executableAt);
        assertEq(vault.exitState(alice), vault.EXIT_EXECUTABLE());
        vm.warp(executableAt + vault.EXIT_WINDOW());
        assertEq(vault.exitState(alice), vault.EXIT_EXECUTABLE());
        vm.warp(executableAt + vault.EXIT_WINDOW() + 1);
        assertEq(vault.exitState(alice), vault.EXIT_EXPIRED());

        vm.prank(alice);
        vault.requestClassicalExit(payee);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vault.executeClassicalExit();
        assertEq(vault.exitState(alice), vault.EXIT_NONE());
    }

    function test_exit_raisesTheNonceSoReopenUsesKeyIndexNonce() public {
        _open(alice, aliceSeed, 0.3 ether);
        _spend(alice, aliceSeed, WITHDRAW, payee, 0.1 ether);
        vm.prank(alice);
        vault.requestClassicalExit(alice);
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vault.executeClassicalExit();

        uint256 nonce = vault.vaultOf(alice).nonce;
        assertEq(nonce, 2);
        assertFalse(vault.isCommitmentUsed(alice, LamportSigner.commitment(aliceSeed, uint32(nonce))));
        vm.prank(alice);
        vault.open{value: 0.1 ether}(LamportSigner.commitment(aliceSeed, uint32(nonce)));
        _spend(alice, aliceSeed, WITHDRAW, payee, 0.05 ether);
        assertEq(vault.vaultOf(alice).balance, 0.05 ether);
    }

    // Preview

    function test_previewSend_revertsLikeTheSpendOnMalformedInput() public {
        bytes32 next = LamportSigner.commitment(aliceSeed, 1);
        uint64 expiry = uint64(block.timestamp);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.NoVault.selector, alice));
        vault.previewSend(alice, WITHDRAW, payee, 1, next, expiry);
        _open(alice, aliceSeed, 0.5 ether);
        vm.expectRevert(abi.encodeWithSelector(QuantumVault.UnknownAction.selector, 9));
        vault.previewSend(alice, 9, payee, 1, next, expiry);
        vm.expectRevert(QuantumVault.InvalidAmount.selector);
        vault.previewSend(alice, ROTATE, payee, 0, next, expiry);
        vm.expectRevert(QuantumVault.InvalidRecipient.selector);
        vault.previewSend(alice, WITHDRAW, address(0), 1, next, expiry);
        vm.expectRevert(QuantumVault.InvalidCommitment.selector);
        vault.previewSend(alice, WITHDRAW, payee, 1, bytes32(0), expiry);
        vm.expectRevert(QuantumVault.CommitmentReused.selector);
        vault.previewSend(alice, WITHDRAW, payee, 1, LamportSigner.commitment(aliceSeed, 0), expiry);
    }

    /// @dev For any state and request, the preview names exactly what the spend then does. The one
    /// outcome it cannot know is a recipient that refuses the payout.
    function testFuzz_previewSend_matchesTheSpend(
        uint8 actionSeed,
        uint8 toSeed,
        uint256 amount,
        uint256 aliceBalance,
        uint256 bobBalance,
        uint8 bobState,
        bool aliceExit,
        bool late
    ) public {
        uint8 action = uint8(bound(actionSeed, 1, 4));
        bobState = uint8(bound(bobState, 0, 4));
        address sink = address(new NoReceive());

        _open(alice, aliceSeed, bound(aliceBalance, 0, CAP));
        if (bobState > 0) {
            _open(bob, bobSeed, bound(bobBalance, 0, CAP));
            if (bobState > 1) {
                vm.prank(bob);
                vault.requestClassicalExit(bob);
            }
            if (bobState == 3) vm.warp(block.timestamp + DELAY);
            if (bobState == 4) vm.warp(block.timestamp + DELAY + vault.EXIT_WINDOW() + 1);
        }
        if (aliceExit) {
            vm.prank(alice);
            vault.requestClassicalExit(payee);
        }

        address to;
        if (action == TRANSFER || action == WITHDRAW) {
            uint8 pick = toSeed % 4;
            to = pick == 0 ? bob : pick == 1 ? alice : pick == 2 ? payee : sink;
            amount = bound(amount, 1, 2 * CAP);
        } else {
            amount = 0;
        }

        Request memory r = _request(alice, aliceSeed, action, to, amount);
        Signature memory s = _sign(alice, aliceSeed, r);
        if (late) vm.warp(uint256(r.expiry) + 1);

        uint8 expected = vault.previewSend(alice, r.action, r.to, r.amount, r.next, r.expiry);
        uint256 before = vault.vaultOf(alice).balance;
        vm.recordLogs();
        _submit(alice, r, s);
        uint8 actual = _skipReason(vm.getRecordedLogs());

        if (expected == 0 && action == WITHDRAW && to == sink) {
            assertEq(actual, vault.PAYOUT_FAILED());
        } else {
            assertEq(actual, expected);
        }
        if (actual != 0) assertEq(vault.vaultOf(alice).balance, before, "a skip moves nothing");
        assertEq(vault.vaultOf(alice).nonce, 1, "the key is consumed either way");
    }

    function _skipReason(Vm.Log[] memory logs) internal pure returns (uint8) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == QuantumVault.SpendSkipped.selector) {
                (, uint8 reason) = abi.decode(logs[i].data, (uint256, uint8));
                return reason;
            }
        }
        return 0;
    }
}
