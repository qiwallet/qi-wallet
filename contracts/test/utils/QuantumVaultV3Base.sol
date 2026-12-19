// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";

import {QuantumVaultV3} from "../../src/quantum/QuantumVaultV3.sol";

/// @dev Stands in for the leanSPHINCS verifier in tests of the vault's own rules. A "signature" is
/// valid when its first word is the hash of the key and the message, so it binds exactly what a real
/// one binds and costs nothing to make. `QuantumVaultV3Vectors.t.sol` runs the real verifier.
contract StandInVerifier {
    function verify(bytes calldata pk, bytes calldata message, bytes calldata sig)
        external
        pure
        returns (bool)
    {
        require(pk.length == 40 && message.length == 40 && sig.length == 6772, "length");
        return bytes32(sig[:32]) == keccak256(abi.encode(pk, message));
    }
}

library TestKey {
    uint256 internal constant SIGNATURE_BYTES = 6772;

    function publicKey(bytes32 seed) internal pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encode("P", seed)), bytes8(keccak256(abi.encode("root", seed))));
    }

    function sign(bytes memory pk, bytes memory message) internal pure returns (bytes memory sig) {
        sig = new bytes(SIGNATURE_BYTES);
        bytes32 word = keccak256(abi.encode(pk, message));
        for (uint256 i; i < 32; ++i) {
            sig[i] = word[i];
        }
    }
}

abstract contract VerifierFixture is Test {
    /// @dev The real verifier, so the vault's constructor check runs against the pinned code hash.
    function _deployVerifier() internal returns (address deployed) {
        bytes memory code = vm.parseBytes(vm.readFile("verifier/leansphincs_initcode.hex"));
        assembly ("memory-safe") {
            deployed := create(0, add(code, 32), mload(code))
        }
        require(deployed != address(0), "verifier");
    }
}

abstract contract QuantumVaultV3Base is VerifierFixture {
    uint8 internal constant TRANSFER = 1;
    uint8 internal constant WITHDRAW = 2;
    uint8 internal constant CANCEL = 3;
    uint8 internal constant ROTATE = 4;

    uint256 internal constant START_TIME = 1_800_000_000;
    uint256 internal constant CAP = 1 ether;
    uint256 internal constant DELAY = 7 days;

    address internal verifier;
    QuantumVaultV3 internal vault;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal payee = makeAddr("payee");
    address internal carol;
    uint256 internal carolKey;
    address internal mallory;
    uint256 internal malloryKey;
    bytes32 internal aliceSeed = keccak256("alice seed");
    bytes32 internal bobSeed = keccak256("bob seed");
    bytes32 internal mallorySeed = keccak256("mallory seed");
    bytes32 internal carolSeed = keccak256("carol seed");

    function setUp() public virtual {
        vm.warp(START_TIME);
        verifier = _deployVerifier();
        vault = new QuantumVaultV3(verifier, CAP, DELAY);
        vm.etch(verifier, address(new StandInVerifier()).code);
        (carol, carolKey) = makeAddrAndKey("carol");
        (mallory, malloryKey) = makeAddrAndKey("mallory");
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        vm.deal(carol, 10 ether);
        vm.deal(mallory, 10 ether);
    }

    function _open(address owner, bytes32 seed, uint256 amount) internal {
        vm.prank(owner);
        vault.open{value: amount}(TestKey.publicKey(seed));
    }

    function _request(uint8 action, address to, uint256 amount)
        internal
        view
        returns (QuantumVaultV3.Request memory)
    {
        return QuantumVaultV3.Request(action, to, amount, "", uint64(block.timestamp + 1 hours));
    }

    function _rotation(bytes32 newSeed) internal view returns (QuantumVaultV3.Request memory r) {
        r = _request(ROTATE, address(0), 0);
        r.newKey = TestKey.publicKey(newSeed);
    }

    function _sign(
        QuantumVaultV3 target,
        address owner,
        bytes32 seed,
        uint256 nonce,
        QuantumVaultV3.Request memory r
    ) internal view returns (bytes memory) {
        return TestKey.sign(TestKey.publicKey(seed), target.messageOf(owner, nonce, r));
    }

    function _sign(address owner, bytes32 seed, QuantumVaultV3.Request memory r)
        internal
        view
        returns (bytes memory)
    {
        return _sign(vault, owner, seed, vault.vaultOf(owner).nonce, r);
    }

    function _submit(address caller, QuantumVaultV3.Request memory r, bytes memory s) internal {
        vm.prank(caller);
        vault.quantumSend(r, s);
    }

    function _spend(address owner, bytes32 seed, QuantumVaultV3.Request memory r) internal {
        _submit(owner, r, _sign(owner, seed, r));
    }

    /// @dev Submits a correctly signed spend that the vault skips with `reason`, and checks that the
    /// nonce moved and nothing else did.
    function _expectSkip(address owner, bytes32 seed, QuantumVaultV3.Request memory r, uint8 reason)
        internal
    {
        QuantumVaultV3.VaultInfo memory before = vault.vaultOf(owner);
        bytes memory s = _sign(owner, seed, r);
        vm.expectEmit(address(vault));
        emit QuantumVaultV3.SpendSkipped(owner, before.nonce, reason);
        _submit(owner, r, s);
        QuantumVaultV3.VaultInfo memory info = vault.vaultOf(owner);
        assertEq(info.nonce, before.nonce + 1, "the request is consumed");
        assertEq(info.balance, before.balance, "a skip moves nothing");
        assertEq(info.publicKey, before.publicKey, "a skip keeps the key");
    }

    /// @dev The owner's EIP-712 authorization for a relayed spend, as a 65-byte ECDSA signature.
    function _ownerSig(uint256 ownerKey, address owner, QuantumVaultV3.Request memory r)
        internal
        view
        returns (bytes memory)
    {
        bytes32 hash = vault.sendTypedDataHash(owner, vault.vaultOf(owner).nonce, r);
        (uint8 v, bytes32 rr, bytes32 ss) = vm.sign(ownerKey, hash);
        return abi.encodePacked(rr, ss, v);
    }

    function _exit(address owner, address to) internal {
        vm.prank(owner);
        vault.requestClassicalExit(to);
        vm.warp(block.timestamp + DELAY);
        vm.prank(owner);
        vault.executeClassicalExit();
    }
}
