// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";

import {QuantumVault} from "../../src/quantum/QuantumVault.sol";
import {LamportSigner, LamportHarness} from "./LamportSigner.sol";

abstract contract QuantumVaultBase is Test {
    uint256 internal constant START_TIME = 1_800_000_000;
    uint256 internal constant CAP = 1 ether;
    uint256 internal constant DELAY = 7 days;

    struct Request {
        uint8 action;
        address to;
        uint256 amount;
        bytes32 next;
        uint64 expiry;
    }

    struct Signature {
        bytes32[256] revealed;
        bytes32[256] others;
    }

    QuantumVault internal vault;
    LamportHarness internal lamport;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal mallory = makeAddr("mallory");
    address internal payee = makeAddr("payee");
    bytes32 internal aliceSeed = keccak256("alice seed");
    bytes32 internal bobSeed = keccak256("bob seed");
    bytes32 internal mallorySeed = keccak256("mallory seed");

    function setUp() public virtual {
        vm.warp(START_TIME);
        vault = new QuantumVault(CAP, DELAY);
        lamport = new LamportHarness();
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        vm.deal(mallory, 10 ether);
    }

    function _open(QuantumVault target, address owner, bytes32 seed, uint256 amount) internal {
        vm.prank(owner);
        target.open{value: amount}(LamportSigner.commitment(seed, 0));
    }

    function _open(address owner, bytes32 seed, uint256 amount) internal {
        _open(vault, owner, seed, amount);
    }

    /// @dev Key index equals the vault nonce, the convention the client follows.
    function _request(address owner, bytes32 seed, uint8 action, address to, uint256 amount)
        internal
        view
        returns (Request memory r)
    {
        uint256 nonce = vault.vaultOf(owner).nonce;
        r = Request(
            action,
            to,
            amount,
            LamportSigner.commitment(seed, uint32(nonce + 1)),
            uint64(block.timestamp + 1 hours)
        );
    }

    function _sign(QuantumVault target, address owner, bytes32 seed, uint32 keyIndex, Request memory r)
        internal
        view
        returns (Signature memory s)
    {
        bytes32 digest = target.messageHash(
            owner, target.vaultOf(owner).nonce, r.action, r.to, r.amount, r.next, r.expiry
        );
        (s.revealed, s.others) = LamportSigner.sign(seed, keyIndex, digest);
    }

    function _sign(address owner, bytes32 seed, Request memory r) internal view returns (Signature memory) {
        return _sign(vault, owner, seed, uint32(vault.vaultOf(owner).nonce), r);
    }

    function _submit(QuantumVault target, address caller, Request memory r, Signature memory s) internal {
        vm.prank(caller);
        target.quantumSend(r.action, r.to, r.amount, r.next, r.expiry, s.revealed, s.others);
    }

    function _submit(address caller, Request memory r, Signature memory s) internal {
        _submit(vault, caller, r, s);
    }

    function _spend(address owner, bytes32 seed, uint8 action, address to, uint256 amount) internal {
        Request memory r = _request(owner, seed, action, to, amount);
        _submit(owner, r, _sign(owner, seed, r));
    }

    /// @dev Submits a correctly signed spend that the vault skips with `reason`, and checks that
    /// the key was consumed anyway.
    function _expectSkip(address owner, bytes32 seed, uint8 action, address to, uint256 amount, uint8 reason)
        internal
    {
        Request memory r = _request(owner, seed, action, to, amount);
        Signature memory s = _sign(owner, seed, r);
        uint256 nonce = vault.vaultOf(owner).nonce;
        vm.expectEmit(address(vault));
        emit QuantumVault.SpendSkipped(owner, nonce, reason);
        _submit(owner, r, s);
        assertEq(vault.vaultOf(owner).nonce, nonce + 1, "the key is consumed");
        assertEq(vault.vaultOf(owner).commitment, r.next);
    }

    /// @dev The owner's EIP-712 authorization for a relayed spend, as a 65-byte ECDSA signature.
    function _ownerSig(uint256 ownerKey, address owner, Request memory r)
        internal
        view
        returns (bytes memory)
    {
        bytes32 hash = vault.sendTypedDataHash(
            owner, vault.vaultOf(owner).nonce, r.action, r.to, r.amount, r.next, r.expiry
        );
        (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(ownerKey, hash);
        return abi.encodePacked(rr, ss, v);
    }

    function _submitFor(
        address relayer,
        address owner,
        Request memory r,
        bytes memory ownerSig,
        Signature memory s
    ) internal {
        vm.prank(relayer);
        vault.quantumSendFor(
            owner, r.action, r.to, r.amount, r.next, r.expiry, ownerSig, s.revealed, s.others
        );
    }
}
