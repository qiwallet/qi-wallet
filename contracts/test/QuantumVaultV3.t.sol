// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {QuantumVaultV3} from "../src/quantum/QuantumVaultV3.sol";
import {LeanSphincs} from "../src/quantum/leansphincs/LeanSphincs.sol";
import {GasHungryReceiver, NoReceive} from "./mocks/VaultActors.sol";
import {
    ReentrantVaultV3Owner,
    VaultV3ContractOwner,
    VaultV3Recorder,
    VaultV3Redepositor
} from "./mocks/VaultV3Actors.sol";
import {QuantumVaultV3Base, StandInVerifier, TestKey} from "./utils/QuantumVaultV3Base.sol";

contract QuantumVaultV3Test is QuantumVaultV3Base {
    // Construction

    function test_constructor_storesConfigAndAcceptsEdgeValues() public {
        assertEq(address(vault.VERIFIER()), verifier);
        assertEq(vault.MAX_VAULT_BALANCE(), CAP);
        assertEq(vault.EXIT_DELAY(), DELAY);
        assertEq(vault.MESSAGE_TAG(), keccak256("QI_QUANTUM_VAULT_V3"));
        address real = _deployVerifier();
        assertEq(new QuantumVaultV3(real, type(uint96).max, 1 days).MAX_VAULT_BALANCE(), type(uint96).max);
        assertEq(new QuantumVaultV3(real, CAP, 90 days).EXIT_DELAY(), 90 days);
    }

    function test_constructor_refusesABadCapOrDelay() public {
        address real = _deployVerifier();
        vm.expectRevert(QuantumVaultV3.InvalidConfig.selector);
        new QuantumVaultV3(real, 0, DELAY);
        vm.expectRevert(QuantumVaultV3.InvalidConfig.selector);
        new QuantumVaultV3(real, uint256(type(uint96).max) + 1, DELAY);
        vm.expectRevert(QuantumVaultV3.InvalidConfig.selector);
        new QuantumVaultV3(real, CAP, 1 days - 1);
        vm.expectRevert(QuantumVaultV3.InvalidConfig.selector);
        new QuantumVaultV3(real, CAP, 90 days + 1);
    }

    function test_constructor_refusesAnyOtherVerifier() public {
        address[3] memory bad = [address(0), alice, address(new StandInVerifier())];
        for (uint256 i; i < bad.length; ++i) {
            vm.expectRevert(
                abi.encodeWithSelector(
                    LeanSphincs.InvalidVerifierCodehash.selector,
                    bad[i],
                    bad[i].codehash,
                    LeanSphincs.RUNTIME_CODEHASH
                )
            );
            new QuantumVaultV3(bad[i], CAP, DELAY);
        }
    }

    // Message

    function test_message_matchesTheDocumentedEncoding() public view {
        QuantumVaultV3.Request memory r =
            QuantumVaultV3.Request(ROTATE, payee, 5, TestKey.publicKey(bobSeed), 1_900_000_000);
        bytes memory data = bytes.concat(
            abi.encode(keccak256("QI_QUANTUM_VAULT_V3"), block.chainid, address(vault), alice, uint256(7)),
            abi.encode(r.action, r.to, r.amount, keccak256(r.newKey), r.expiry)
        );
        bytes memory expected = bytes.concat(
            keccak256(bytes.concat(hex"00", data)), bytes8(keccak256(bytes.concat(hex"01", data)))
        );
        assertEq(vault.messageOf(alice, 7, r), expected);
        assertEq(expected.length, 40);
    }

    function test_typedData_matchesTheDocumentedEncoding() public view {
        QuantumVaultV3.Request memory r =
            QuantumVaultV3.Request(WITHDRAW, payee, 5, hex"c0ffee", 1_900_000_000);
        bytes32 domain = keccak256(
            abi.encode(
                keccak256(
                    "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
                ),
                keccak256("Qi Quantum Vault"),
                keccak256("3"),
                block.chainid,
                address(vault)
            )
        );
        bytes32 structHash = keccak256(
            bytes.concat(
                abi.encode(vault.QUANTUM_SEND_TYPEHASH(), alice, uint256(3)),
                abi.encode(r.action, r.to, r.amount, keccak256(r.newKey), r.expiry)
            )
        );
        assertEq(
            vault.sendTypedDataHash(alice, 3, r), keccak256(abi.encodePacked("\x19\x01", domain, structHash))
        );
    }

    // Open and deposit

    function test_open_createsVaultWithDeposit() public {
        bytes memory key = TestKey.publicKey(aliceSeed);
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.VaultOpened(alice, key, 0);
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.Deposited(alice, alice, 0.5 ether);
        _open(alice, aliceSeed, 0.5 ether);

        QuantumVaultV3.VaultInfo memory info = vault.vaultOf(alice);
        assertEq(info.publicKey, key);
        assertEq(info.nonce, 0);
        assertEq(info.balance, 0.5 ether);
        assertEq(info.exitTo, address(0));
        assertEq(address(vault).balance, 0.5 ether);
        assertEq(vault.vaultOf(bob).publicKey.length, 0);
    }

    function test_open_refusesSecondOpenBadKeysAndCap() public {
        bytes memory key = TestKey.publicKey(aliceSeed);
        bytes memory short = new bytes(39);
        short[0] = 0x01;
        bytes[4] memory bad = [bytes(""), new bytes(40), short, bytes.concat(key, hex"00")];
        for (uint256 i; i < bad.length; ++i) {
            vm.prank(alice);
            vm.expectRevert(QuantumVaultV3.InvalidKey.selector);
            vault.open(bad[i]);
        }
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.CapExceeded.selector, CAP + 1, CAP));
        vault.open{value: CAP + 1}(key);

        _open(alice, aliceSeed, CAP);
        vm.prank(alice);
        vm.expectRevert(QuantumVaultV3.VaultExists.selector);
        vault.open(key);
    }

    function test_deposit_rules() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.NoVault.selector, alice));
        vault.deposit{value: 1}();
        _open(alice, aliceSeed, 0);
        vm.prank(alice);
        vault.deposit{value: 0.4 ether}();
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.Deposited(alice, bob, 0.6 ether);
        vm.prank(bob);
        vault.depositTo{value: 0.6 ether}(alice);
        assertEq(vault.vaultOf(alice).balance, CAP);

        vm.prank(alice);
        vm.expectRevert(QuantumVaultV3.ZeroValue.selector);
        vault.deposit();
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.CapExceeded.selector, CAP + 1, CAP));
        vault.depositTo{value: 1}(alice);
        vm.prank(alice);
        (bool ok,) = address(vault).call{value: 1}("");
        assertFalse(ok, "plain ETH is refused");
    }

    function test_deposit_refusedWhileAnExitWaitsOrIsExecutable() public {
        _open(alice, aliceSeed, 0.2 ether);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        vm.prank(alice);
        vm.expectRevert(QuantumVaultV3.ExitPending.selector);
        vault.deposit{value: 0.1 ether}();
        vm.warp(block.timestamp + DELAY);
        vm.prank(bob);
        vm.expectRevert(QuantumVaultV3.ExitPending.selector);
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
        _spend(alice, aliceSeed, _request(CANCEL, address(0), 0));
        vm.prank(alice);
        vault.deposit{value: 0.1 ether}();
        assertEq(vault.vaultOf(alice).balance, 0.3 ether);
    }

    // Spends

    function test_send_withdraw() public {
        _open(alice, aliceSeed, 0.5 ether);
        QuantumVaultV3.Request memory r = _request(WITHDRAW, payee, 0.2 ether);
        bytes memory s = _sign(alice, aliceSeed, r);
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.SpendVerified(alice, 0, WITHDRAW);
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.Withdrawn(alice, payee, 0.2 ether);
        _submit(alice, r, s);

        QuantumVaultV3.VaultInfo memory info = vault.vaultOf(alice);
        assertEq(info.balance, 0.3 ether);
        assertEq(info.nonce, 1);
        assertEq(info.publicKey, TestKey.publicKey(aliceSeed), "one key serves many spends");
        assertEq(payee.balance, 0.2 ether);
        assertEq(address(vault).balance, 0.3 ether);
    }

    function test_send_transferToVault() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0.1 ether);
        QuantumVaultV3.Request memory r = _request(TRANSFER, bob, 0.25 ether);
        bytes memory s = _sign(alice, aliceSeed, r);
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.TransferredToVault(alice, bob, 0.25 ether);
        _submit(alice, r, s);
        assertEq(vault.vaultOf(alice).balance, 0.25 ether);
        assertEq(vault.vaultOf(bob).balance, 0.35 ether);
        assertEq(vault.vaultOf(bob).nonce, 0, "the receiver is untouched");
        assertEq(address(vault).balance, 0.6 ether);
    }

    function test_send_manySpendsWithOneKey() public {
        _open(alice, aliceSeed, 1 ether);
        for (uint256 i; i < 10; ++i) {
            _spend(alice, aliceSeed, _request(WITHDRAW, payee, 0.1 ether));
        }
        assertEq(vault.vaultOf(alice).nonce, 10);
        assertEq(vault.vaultOf(alice).balance, 0);
        assertEq(payee.balance, 1 ether);
    }

    function test_send_refusesMalformedRequests() public {
        _open(alice, aliceSeed, 0.5 ether);
        _refused(_request(WITHDRAW, payee, 0), QuantumVaultV3.InvalidAmount.selector);
        _refused(_request(WITHDRAW, address(0), 1), QuantumVaultV3.InvalidRecipient.selector);
        _refused(_request(TRANSFER, address(0), 1), QuantumVaultV3.InvalidRecipient.selector);
        _refused(_request(CANCEL, payee, 0), QuantumVaultV3.InvalidAmount.selector);
        _refused(_request(CANCEL, address(0), 1), QuantumVaultV3.InvalidAmount.selector);

        QuantumVaultV3.Request memory r = _rotation(bobSeed);
        r.to = payee;
        _refused(r, QuantumVaultV3.InvalidAmount.selector);
        r = _rotation(bobSeed);
        r.amount = 1;
        _refused(r, QuantumVaultV3.InvalidAmount.selector);
        _refused(_request(ROTATE, address(0), 0), QuantumVaultV3.InvalidKey.selector);
        _refused(_rotation(aliceSeed), QuantumVaultV3.InvalidKey.selector);
        r = _rotation(bobSeed);
        r.newKey = new bytes(40);
        _refused(r, QuantumVaultV3.InvalidKey.selector);
        r = _request(WITHDRAW, payee, 1);
        r.newKey = TestKey.publicKey(bobSeed);
        _refused(r, QuantumVaultV3.InvalidKey.selector);
        assertEq(vault.vaultOf(alice).nonce, 0);
    }

    function _refused(QuantumVaultV3.Request memory r, bytes4 selector) internal {
        bytes memory s = _sign(alice, aliceSeed, r);
        vm.expectRevert(selector);
        _submit(alice, r, s);
        vm.expectRevert(selector);
        vault.previewSend(alice, r);
    }

    function test_send_refusesUnknownActionsAndMissingVault() public {
        _open(alice, aliceSeed, 0.5 ether);
        uint8[3] memory bad = [uint8(0), 5, 255];
        for (uint256 i; i < bad.length; ++i) {
            QuantumVaultV3.Request memory r = _request(bad[i], payee, 1);
            bytes memory s = _sign(alice, aliceSeed, r);
            vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.UnknownAction.selector, bad[i]));
            _submit(alice, r, s);
        }
        QuantumVaultV3.Request memory q = _request(WITHDRAW, payee, 1);
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.NoVault.selector, bob));
        _submit(bob, q, "");
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.NoVault.selector, bob));
        vault.quantumSendFor(bob, q, "", "");
    }

    function test_send_updatesStateBeforePaying() public {
        _open(alice, aliceSeed, 0.5 ether);
        VaultV3Recorder recorder = new VaultV3Recorder(vault, alice);
        _spend(alice, aliceSeed, _request(WITHDRAW, address(recorder), 0.2 ether));
        assertEq(recorder.balance(), 0.3 ether);
        assertEq(recorder.nonce(), 1);
    }

    function test_send_receiverMayRedepositDuringWithdraw() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, bobSeed, 0);
        VaultV3Redepositor receiver = new VaultV3Redepositor(vault, bob);
        _spend(alice, aliceSeed, _request(WITHDRAW, address(receiver), 0.2 ether));
        assertEq(vault.vaultOf(alice).balance, 0.3 ether);
        assertEq(vault.vaultOf(bob).balance, 0.2 ether);
        assertEq(address(vault).balance, 0.5 ether);
    }

    // Skips

    function test_skip_reasons() public {
        _open(alice, aliceSeed, 0.5 ether);
        address sink = address(new NoReceive());
        _expectSkip(alice, aliceSeed, _request(WITHDRAW, payee, 0.5 ether + 1), vault.INSUFFICIENT_BALANCE());
        _expectSkip(alice, aliceSeed, _request(TRANSFER, bob, 0.6 ether), vault.INSUFFICIENT_BALANCE());
        _expectSkip(alice, aliceSeed, _request(TRANSFER, bob, 0.1 ether), vault.NO_RECEIVER());
        _expectSkip(alice, aliceSeed, _request(TRANSFER, alice, 0.1 ether), vault.NO_RECEIVER());
        _expectSkip(alice, aliceSeed, _request(CANCEL, address(0), 0), vault.NO_EXIT());
        _expectSkip(alice, aliceSeed, _request(WITHDRAW, sink, 0.1 ether), vault.PAYOUT_FAILED());
        _expectSkip(alice, aliceSeed, _request(WITHDRAW, address(vault), 0.1 ether), vault.PAYOUT_FAILED());

        _open(bob, bobSeed, 0.95 ether);
        _expectSkip(alice, aliceSeed, _request(TRANSFER, bob, 0.1 ether), vault.RECEIVER_CAP());
        vm.prank(bob);
        vault.requestClassicalExit(bob);
        _expectSkip(alice, aliceSeed, _request(TRANSFER, bob, 0.01 ether), vault.RECEIVER_EXITING());
        vm.warp(block.timestamp + DELAY);
        _expectSkip(alice, aliceSeed, _request(TRANSFER, bob, 0.01 ether), vault.RECEIVER_EXITING());
        vm.warp(block.timestamp + vault.EXIT_WINDOW() + 1);
        _spend(alice, aliceSeed, _request(TRANSFER, bob, 0.05 ether));
        assertEq(vault.vaultOf(bob).balance, CAP);
        assertEq(address(vault).balance, 1.45 ether);
    }

    function test_skip_expiredRunsNothing() public {
        _open(alice, aliceSeed, 0.5 ether);
        QuantumVaultV3.Request memory r = _request(WITHDRAW, payee, 0.1 ether);
        vm.warp(r.expiry);
        uint256 atExpiry = vm.snapshotState();
        _spend(alice, aliceSeed, r);
        assertEq(payee.balance, 0.1 ether, "the last second still runs");
        vm.revertToState(atExpiry);

        vm.warp(uint256(r.expiry) + 1);
        _expectSkip(alice, aliceSeed, r, vault.EXPIRED());
        assertEq(payee.balance, 0);
        r = _rotation(bobSeed);
        vm.warp(uint256(r.expiry) + 1);
        _expectSkip(alice, aliceSeed, r, vault.EXPIRED());
    }

    // Rotation

    function test_rotate_changesOnlyTheKeyAndRetiresTheOldOne() public {
        _open(alice, aliceSeed, 0.5 ether);
        bytes32 next = keccak256("alice seed 2");
        QuantumVaultV3.Request memory r = _rotation(next);
        bytes memory s = _sign(alice, aliceSeed, r);
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.KeyRotated(alice, r.newKey);
        _submit(alice, r, s);
        QuantumVaultV3.VaultInfo memory info = vault.vaultOf(alice);
        assertEq(info.publicKey, TestKey.publicKey(next));
        assertEq(info.nonce, 1);
        assertEq(info.balance, 0.5 ether);

        r = _request(WITHDRAW, payee, 0.1 ether);
        bytes memory old = _sign(alice, aliceSeed, r);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        _submit(alice, r, old);
        _spend(alice, next, r);
        assertEq(payee.balance, 0.1 ether);
    }

    // Relay

    function test_relay_eoaOwner() public {
        _open(carol, carolSeed, 0.5 ether);
        QuantumVaultV3.Request memory r = _request(WITHDRAW, payee, 0.2 ether);
        bytes memory s = _sign(carol, carolSeed, r);
        bytes memory ownerSig = _ownerSig(carolKey, carol, r);
        uint256 carolBefore = carol.balance;
        vm.prank(mallory);
        vault.quantumSendFor(carol, r, ownerSig, s);
        assertEq(payee.balance, 0.2 ether);
        assertEq(vault.vaultOf(carol).nonce, 1);
        assertEq(carol.balance, carolBefore, "the owner paid nothing");

        vm.expectRevert(QuantumVaultV3.InvalidOwnerSignature.selector);
        vault.quantumSendFor(carol, r, ownerSig, s);
        assertEq(payee.balance, 0.2 ether, "a replay moves nothing");
    }

    function test_relay_erc1271ReceivesTheExactSignatureBytes() public {
        uint256[3] memory lengths = [uint256(65), 97, 128];
        for (uint256 k; k < lengths.length; ++k) {
            VaultV3ContractOwner wallet = new VaultV3ContractOwner(vault);
            bytes32 seed = keccak256(abi.encode("erc1271", k));
            wallet.open{value: 0.2 ether}(TestKey.publicKey(seed));
            QuantumVaultV3.Request memory r = _request(WITHDRAW, payee, 0.01 ether);
            bytes memory s = _sign(address(wallet), seed, r);
            bytes memory sig = new bytes(lengths[k]);
            for (uint256 i; i < sig.length; ++i) {
                sig[i] = bytes1(uint8(uint256(keccak256(abi.encode(k, i)))));
            }
            wallet.expect(vault.sendTypedDataHash(address(wallet), 0, r), sig);
            bytes memory tampered = bytes.concat(sig);
            tampered[tampered.length - 1] ^= 0x01;
            vm.expectRevert(QuantumVaultV3.InvalidOwnerSignature.selector);
            vault.quantumSendFor(address(wallet), r, tampered, s);
            vault.quantumSendFor(address(wallet), r, sig, s);
            assertEq(vault.vaultOf(address(wallet)).nonce, 1);
        }
        assertEq(payee.balance, 0.03 ether);
    }

    function test_relay_needsBothKeysOverTheSameRequest() public {
        _open(carol, carolSeed, 0.5 ether);
        QuantumVaultV3.Request memory r = _request(WITHDRAW, mallory, 0.5 ether);
        bytes memory good = _sign(carol, carolSeed, r);
        bytes memory wrongOwner = _ownerSig(malloryKey, carol, r);
        vm.expectRevert(QuantumVaultV3.InvalidOwnerSignature.selector);
        vault.quantumSendFor(carol, r, wrongOwner, good);

        bytes memory ownerSig = _ownerSig(carolKey, carol, r);
        bytes memory forged = _sign(carol, mallorySeed, r);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        vault.quantumSendFor(carol, r, ownerSig, forged);

        bytes memory otherSig = _ownerSig(carolKey, carol, _request(WITHDRAW, payee, 0.1 ether));
        vm.expectRevert(QuantumVaultV3.InvalidOwnerSignature.selector);
        vault.quantumSendFor(carol, r, otherSig, good);
        assertEq(vault.vaultOf(carol).balance, 0.5 ether);
    }

    /// @dev Whatever gas a relayer chooses, the payout either happens or the whole spend reverts.
    function test_relay_starvedPayoutRevertsSoTheSameRequestCanBeResent() public {
        _open(carol, carolSeed, 0.5 ether);
        address hungry = address(new GasHungryReceiver());
        QuantumVaultV3.Request memory r = _request(WITHDRAW, hungry, 0.1 ether);
        bytes memory s = _sign(carol, carolSeed, r);
        bytes memory ownerSig = _ownerSig(carolKey, carol, r);
        bytes memory data = abi.encodeCall(QuantumVaultV3.quantumSendFor, (carol, r, ownerSig, s));

        bool starved;
        for (uint256 gasLimit = 120_000; gasLimit < 600_000; gasLimit += 10_000) {
            uint256 before = vm.snapshotState();
            (bool ok, bytes memory ret) = address(vault).call{gas: gasLimit}(data);
            if (ok) {
                assertEq(hungry.balance, 0.1 ether, "no gas amount turns a payout into a skip");
            } else {
                assertEq(vault.vaultOf(carol).nonce, 0);
                if (ret.length == 4 && bytes4(ret) == QuantumVaultV3.InsufficientGas.selector) {
                    starved = true;
                }
            }
            vm.revertToState(before);
        }
        assertTrue(starved, "the starved case was reached");
        vault.quantumSendFor(carol, r, ownerSig, s);
        assertEq(hungry.balance, 0.1 ether);
    }

    // Classical exit

    function test_exit_lifecycle() public {
        _open(alice, aliceSeed, 0.6 ether);
        assertEq(vault.exitState(alice), vault.EXIT_NONE());
        uint256 executableAt = block.timestamp + DELAY;
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.ClassicalExitRequested(alice, payee, executableAt);
        vm.prank(alice);
        vault.requestClassicalExit(payee);

        vm.warp(executableAt - 1);
        assertEq(vault.exitState(alice), vault.EXIT_WAITING());
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.ExitNotReady.selector, executableAt));
        vault.executeClassicalExit();

        uint256 lastSecond = executableAt + vault.EXIT_WINDOW();
        vm.warp(lastSecond);
        assertEq(vault.exitState(alice), vault.EXIT_EXECUTABLE());
        uint256 inWindow = vm.snapshotState();
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.ClassicalExitExecuted(alice, payee, 0.6 ether);
        vm.prank(alice);
        vault.executeClassicalExit();
        QuantumVaultV3.VaultInfo memory info = vault.vaultOf(alice);
        assertEq(payee.balance, 0.6 ether);
        assertEq(info.publicKey.length, 0);
        assertEq(info.balance + info.exitExecutableAt, 0);
        assertEq(info.exitTo, address(0));
        assertEq(info.nonce, 1);
        vm.revertToState(inWindow);

        vm.warp(lastSecond + 1);
        assertEq(vault.exitState(alice), vault.EXIT_EXPIRED());
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.ExitExpired.selector, lastSecond));
        vault.executeClassicalExit();
    }

    function test_exit_onlyTheOwner() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.prank(alice);
        vm.expectRevert(QuantumVaultV3.InvalidRecipient.selector);
        vault.requestClassicalExit(address(0));
        vm.prank(alice);
        vm.expectRevert(QuantumVaultV3.NoExitPending.selector);
        vault.executeClassicalExit();
        vm.startPrank(mallory);
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.NoVault.selector, mallory));
        vault.requestClassicalExit(mallory);
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.NoVault.selector, mallory));
        vault.executeClassicalExit();
        vm.stopPrank();
    }

    function test_exit_newRequestRestartsTheTimer() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.prank(alice);
        vault.requestClassicalExit(mallory);
        vm.warp(START_TIME + DELAY - 1);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        vm.warp(START_TIME + DELAY);
        vm.prank(alice);
        vm.expectRevert(
            abi.encodeWithSelector(QuantumVaultV3.ExitNotReady.selector, START_TIME + 2 * DELAY - 1)
        );
        vault.executeClassicalExit();
    }

    function test_exit_cancelNeedsTheQuantumKeyAndWorksAtAnyTime() public {
        _open(alice, aliceSeed, 0.6 ether);
        uint256[3] memory waits = [uint256(0), DELAY + 1, DELAY + vault.EXIT_WINDOW() + 1];
        for (uint256 i; i < waits.length; ++i) {
            vm.prank(alice);
            vault.requestClassicalExit(mallory);
            vm.warp(vm.getBlockTimestamp() + waits[i]);
            QuantumVaultV3.Request memory r = _request(CANCEL, address(0), 0);
            r.expiry = type(uint64).max;
            bytes memory forged = _sign(alice, mallorySeed, r);
            vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
            _submit(alice, r, forged);
            bytes memory s = _sign(alice, aliceSeed, r);
            vm.expectEmit(address(vault));
            emit QuantumVaultV3.ClassicalExitCancelled(alice);
            _submit(alice, r, s);
            assertEq(vault.exitState(alice), vault.EXIT_NONE());
        }
        vm.prank(alice);
        vm.expectRevert(QuantumVaultV3.NoExitPending.selector);
        vault.executeClassicalExit();
    }

    function test_exit_spendsStillWorkWhileItWaits() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.prank(alice);
        vault.requestClassicalExit(payee);
        _spend(alice, aliceSeed, _request(WITHDRAW, bob, 0.5 ether));
        vm.warp(block.timestamp + DELAY);
        vm.prank(alice);
        vault.executeClassicalExit();
        assertEq(payee.balance, 0.1 ether);
    }

    function test_exit_freesTheFundsWhenTheVerifierRefusesEverything() public {
        _open(alice, aliceSeed, 0.6 ether);
        vm.etch(verifier, hex"60006000fd");
        QuantumVaultV3.Request memory r = _request(WITHDRAW, payee, 0.1 ether);
        bytes memory s = _sign(alice, aliceSeed, r);
        vm.expectRevert();
        _submit(alice, r, s);
        _exit(alice, payee);
        assertEq(payee.balance, 0.6 ether);
    }

    function test_exit_reopenContinuesTheNonceAndOldRequestsStayDead() public {
        _open(alice, aliceSeed, 0.6 ether);
        QuantumVaultV3.Request memory pending = _request(WITHDRAW, payee, 0.1 ether);
        pending.expiry = type(uint64).max;
        bytes memory s = _sign(alice, aliceSeed, pending);
        _exit(alice, alice);
        _open(alice, aliceSeed, 0.6 ether);
        assertEq(vault.vaultOf(alice).nonce, 1);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        _submit(alice, pending, s);
        _spend(alice, aliceSeed, pending);
        assertEq(payee.balance, 0.1 ether);
    }

    // Attacks

    function test_attack_replayOnAnotherNonceChainVaultOwner() public {
        vm.chainId(46630);
        _open(alice, aliceSeed, 0.5 ether);
        _open(bob, aliceSeed, 0.5 ether);
        address real = _deployVerifier();
        QuantumVaultV3 other = new QuantumVaultV3(real, CAP, DELAY);
        vm.etch(real, verifier.code);
        vm.prank(alice);
        other.open{value: 0.5 ether}(TestKey.publicKey(aliceSeed));
        QuantumVaultV3.Request memory r = _request(WITHDRAW, payee, 0.1 ether);
        bytes memory s = _sign(alice, aliceSeed, r);

        vm.chainId(4663);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        _submit(alice, r, s);
        vm.chainId(46630);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        _submit(bob, r, s);
        vm.prank(alice);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        other.quantumSend(r, s);

        _submit(alice, r, s);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        _submit(alice, r, s);
        assertEq(payee.balance, 0.1 ether);
    }

    function test_attack_everyFieldIsBound() public {
        _open(alice, aliceSeed, 0.5 ether);
        _open(mallory, mallorySeed, 0);
        QuantumVaultV3.Request memory r = _request(WITHDRAW, payee, 0.1 ether);
        bytes memory s = _sign(alice, aliceSeed, r);
        QuantumVaultV3.Request[4] memory changed;
        for (uint256 i; i < 4; ++i) {
            changed[i] = QuantumVaultV3.Request(r.action, r.to, r.amount, "", r.expiry);
        }
        changed[0].to = mallory;
        changed[1].amount = 0.5 ether;
        changed[2].expiry = r.expiry + 1;
        changed[3].action = TRANSFER;
        for (uint256 i; i < 4; ++i) {
            vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
            _submit(alice, changed[i], s);
        }
        QuantumVaultV3.Request memory rotation = _rotation(bobSeed);
        bytes memory s2 = _sign(alice, aliceSeed, rotation);
        rotation.newKey = TestKey.publicKey(mallorySeed);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        _submit(alice, rotation, s2);
    }

    function test_attack_signatureLengths() public {
        _open(alice, aliceSeed, 0.5 ether);
        QuantumVaultV3.Request memory r = _request(WITHDRAW, payee, 0.1 ether);
        bytes memory s = _sign(alice, aliceSeed, r);
        bytes[3] memory bad = [bytes(""), new bytes(6771), bytes.concat(s, hex"00")];
        for (uint256 i; i < bad.length; ++i) {
            vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
            _submit(alice, r, bad[i]);
        }
    }

    function test_attack_quantumKeyAloneMovesNothing() public {
        _open(alice, aliceSeed, 0.5 ether);
        QuantumVaultV3.Request memory r = _request(WITHDRAW, mallory, 0.5 ether);
        bytes memory s = _sign(alice, aliceSeed, r);
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.NoVault.selector, mallory));
        _submit(mallory, r, s);
        _open(mallory, aliceSeed, 0);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        _submit(mallory, r, s);
        vm.expectRevert(QuantumVaultV3.InvalidOwnerSignature.selector);
        vault.quantumSendFor(alice, r, "", s);
        assertEq(vault.vaultOf(alice).balance, 0.5 ether);
    }

    function test_attack_walletKeyAloneMustWaitAndCanBeStopped() public {
        _open(alice, aliceSeed, 0.8 ether);
        QuantumVaultV3.Request memory r = _request(WITHDRAW, mallory, 0.8 ether);
        bytes memory forged = _sign(alice, mallorySeed, r);
        vm.expectRevert(QuantumVaultV3.InvalidSignature.selector);
        _submit(alice, r, forged);

        vm.prank(alice);
        vault.requestClassicalExit(mallory);
        vm.warp(START_TIME + DELAY - 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(QuantumVaultV3.ExitNotReady.selector, START_TIME + DELAY));
        vault.executeClassicalExit();
        _spend(alice, aliceSeed, _request(CANCEL, address(0), 0));
        vm.warp(START_TIME + DELAY);
        vm.prank(alice);
        vm.expectRevert(QuantumVaultV3.NoExitPending.selector);
        vault.executeClassicalExit();
        assertEq(vault.vaultOf(alice).balance, 0.8 ether);
    }

    function test_attack_reentrancy() public {
        ReentrantVaultV3Owner owner = new ReentrantVaultV3Owner(vault);
        address o = address(owner);
        owner.execute{value: 0.5 ether}(abi.encodeCall(QuantumVaultV3.open, (TestKey.publicKey(aliceSeed))));
        QuantumVaultV3.Request memory first = _request(WITHDRAW, o, 0.1 ether);
        QuantumVaultV3.Request memory second = _request(WITHDRAW, o, 0.4 ether);
        bytes memory s1 = _sign(vault, o, aliceSeed, 0, first);
        bytes memory s2 = _sign(vault, o, aliceSeed, 1, second);
        owner.setReentry(abi.encodeCall(QuantumVaultV3.quantumSend, (second, s2)));
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.SpendSkipped(o, 0, vault.PAYOUT_FAILED());
        owner.execute(abi.encodeCall(QuantumVaultV3.quantumSend, (first, s1)));
        assertEq(vault.vaultOf(o).balance, 0.5 ether);

        owner.execute(abi.encodeCall(QuantumVaultV3.requestClassicalExit, (o)));
        vm.warp(block.timestamp + DELAY);
        owner.setReentry(abi.encodeCall(QuantumVaultV3.executeClassicalExit, ()));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        owner.execute(abi.encodeCall(QuantumVaultV3.executeClassicalExit, ()));
        assertEq(vault.vaultOf(o).balance, 0.5 ether);
    }

    function test_attack_forcedEthIsNotCredited() public {
        _open(alice, aliceSeed, 0.5 ether);
        vm.deal(address(vault), address(vault).balance + 1 ether);
        _expectSkip(alice, aliceSeed, _request(WITHDRAW, payee, 0.6 ether), vault.INSUFFICIENT_BALANCE());
        assertEq(payee.balance, 0);
    }

    // Fuzz

    function testFuzz_send_withdrawAnyAmount(uint256 deposited, uint256 amount) public {
        deposited = bound(deposited, 1, CAP);
        amount = bound(amount, 1, deposited);
        _open(alice, aliceSeed, deposited);
        _spend(alice, aliceSeed, _request(WITHDRAW, payee, amount));
        assertEq(vault.vaultOf(alice).balance, deposited - amount);
        assertEq(payee.balance, amount);
    }

    function testFuzz_key_roundTrip(bytes32 head, bytes8 tail) public {
        vm.assume(head != bytes32(0));
        bytes memory key = abi.encodePacked(head, tail);
        vm.prank(alice);
        vault.open(key);
        assertEq(vault.vaultOf(alice).publicKey, key);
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
        address sink = address(new NoReceive());
        _open(alice, aliceSeed, bound(aliceBalance, 0, CAP));
        _arrangeBob(uint8(bound(bobState, 0, 4)), bound(bobBalance, 0, CAP));
        if (aliceExit) {
            vm.prank(alice);
            vault.requestClassicalExit(payee);
        }
        QuantumVaultV3.Request memory r = _request(uint8(bound(actionSeed, 1, 4)), address(0), 0);
        r.expiry = uint64(vm.getBlockTimestamp() + 1 hours);
        if (r.action <= WITHDRAW) {
            uint8 pick = toSeed % 4;
            r.to = pick == 0 ? bob : pick == 1 ? alice : pick == 2 ? payee : sink;
            r.amount = bound(amount, 1, 2 * CAP);
        }
        if (r.action == ROTATE) r.newKey = TestKey.publicKey(bobSeed);
        bytes memory s = _sign(alice, aliceSeed, r);
        if (late) vm.warp(uint256(r.expiry) + 1);

        uint8 expected = vault.previewSend(alice, r);
        uint256 before = vault.vaultOf(alice).balance;
        vm.recordLogs();
        _submit(alice, r, s);
        uint8 actual = _skipReason(vm.getRecordedLogs());
        if (expected == 0 && r.action == WITHDRAW && r.to == sink) expected = vault.PAYOUT_FAILED();
        assertEq(actual, expected);
        if (actual != 0) assertEq(vault.vaultOf(alice).balance, before, "a skip moves nothing");
        assertEq(vault.vaultOf(alice).nonce, 1, "the request is consumed either way");
    }

    function _arrangeBob(uint8 state, uint256 balance) internal {
        if (state == 0) return;
        _open(bob, bobSeed, balance);
        if (state == 1) return;
        vm.prank(bob);
        vault.requestClassicalExit(bob);
        if (state == 3) vm.warp(block.timestamp + DELAY);
        if (state == 4) vm.warp(block.timestamp + DELAY + vault.EXIT_WINDOW() + 1);
    }

    function _skipReason(Vm.Log[] memory logs) internal pure returns (uint8) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == QuantumVaultV3.SpendSkipped.selector) {
                (, uint8 reason) = abi.decode(logs[i].data, (uint256, uint8));
                return reason;
            }
        }
        return 0;
    }
}
