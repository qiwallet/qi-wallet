// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

import {BaseTest} from "./utils/BaseTest.sol";
import {HybridPQValidator} from "../src/modules/HybridPQValidator.sol";
import {VerifiedRegistry} from "../src/registry/VerifiedRegistry.sol";
import {TypedDataClassifier} from "../src/libraries/TypedDataClassifier.sol";
import {TestAccount} from "./harness/TestAccount.sol";
import {SignatureCaller, RevertingContract} from "./mocks/SignatureCaller.sol";

contract Signature1271Test is BaseTest {
    bytes32 internal constant DETAILS_TYPEHASH =
        keccak256("PermitDetails(address token,uint160 amount,uint48 expiration,uint48 nonce)");
    bytes32 internal constant TOKEN_PERMISSIONS_TYPEHASH =
        keccak256("TokenPermissions(address token,uint256 amount)");
    bytes32 internal constant MAIL_TYPEHASH = keccak256("Mail(address to,string contents)");

    uint8 internal constant HASH_ONLY = 0;
    uint8 internal constant TYPED = 1;

    SignatureCaller internal caller;
    bytes32 internal domain = keccak256("some verifying contract domain");
    address internal drainer = makeAddr("drainer");

    function setUp() public override {
        super.setUp();
        caller = new SignatureCaller();
    }

    function _hash(bytes memory preimage) internal view returns (bytes32) {
        return MessageHashUtils.toTypedDataHash(domain, keccak256(preimage));
    }

    function _context(bytes memory preimage) internal view returns (bytes memory) {
        return abi.encode(domain, preimage);
    }

    function _sign(
        TestAccount acct,
        bytes32 hash,
        uint8 kind,
        bytes memory context,
        uint48 validUntil,
        bool withPasskey,
        bool withSecondKey
    ) internal view returns (bytes memory) {
        bytes32 digest = validator.signatureDigest(address(acct), hash, kind, keccak256(context), validUntil);
        bytes memory body = abi.encode(
            kind,
            context,
            validUntil,
            withPasskey ? _passkeyAssertion(digest) : bytes(""),
            withSecondKey ? _ecdsa(secondKeyPk, digest) : bytes("")
        );
        return abi.encodePacked(address(validator), body);
    }

    function _signTyped(bytes memory preimage) internal view returns (bytes memory) {
        return _sign(account, _hash(preimage), TYPED, _context(preimage), _validUntil(), true, true);
    }

    function _valid(bytes32 hash, bytes memory signature) internal view returns (bool) {
        return caller.check(address(account), hash, signature);
    }

    function _validTyped(bytes memory preimage) internal view returns (bool) {
        return _valid(_hash(preimage), _signTyped(preimage));
    }

    function _tokenPermit(address spender) internal view returns (bytes memory) {
        return abi.encode(
            TypedDataClassifier.TOKEN_PERMIT_TYPEHASH,
            address(account),
            spender,
            1e18,
            0,
            block.timestamp + 1 days
        );
    }

    function _permitVariants(address spender) internal view returns (bytes[] memory variants) {
        bytes32 details =
            keccak256(abi.encode(DETAILS_TYPEHASH, address(token), uint160(1e18), uint48(0), uint48(0)));
        bytes32 permitted = keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, address(token), 1e18));
        variants = new bytes[](7);
        variants[0] = _tokenPermit(spender);
        variants[1] =
            abi.encode(TypedDataClassifier.LEGACY_PERMIT_TYPEHASH, address(account), spender, 0, 0, true);
        variants[2] =
            abi.encode(TypedDataClassifier.NFT_PERMIT_TYPEHASH, spender, 7, 0, block.timestamp + 1 days);
        variants[3] = abi.encode(
            TypedDataClassifier.ALLOWANCE_PERMIT_SINGLE_TYPEHASH, details, spender, block.timestamp + 1 days
        );
        variants[4] = abi.encode(
            TypedDataClassifier.ALLOWANCE_PERMIT_BATCH_TYPEHASH,
            keccak256(abi.encodePacked(details)),
            spender,
            block.timestamp + 1 days
        );
        variants[5] = abi.encode(
            TypedDataClassifier.TRANSFER_PERMIT_TYPEHASH, permitted, spender, 0, block.timestamp + 1 days
        );
        variants[6] = abi.encode(
            TypedDataClassifier.TRANSFER_PERMIT_BATCH_TYPEHASH,
            keccak256(abi.encodePacked(permitted)),
            spender,
            0,
            block.timestamp + 1 days
        );
    }

    function _marketOrder() internal view returns (bytes memory) {
        return abi.encode(
            TypedDataClassifier.MARKET_ORDER_TYPEHASH,
            address(account),
            address(0),
            keccak256("offer"),
            keccak256("consideration"),
            uint8(0),
            block.timestamp,
            block.timestamp + 1 days,
            bytes32(0),
            uint256(1),
            bytes32(0),
            uint256(0)
        );
    }

    function test_hashOnly_needsPasskeyAndSecondKey() public view {
        bytes32 hash = keccak256("opaque");
        assertTrue(_valid(hash, _sign(account, hash, HASH_ONLY, "", _validUntil(), true, true)));
        assertFalse(_valid(hash, _sign(account, hash, HASH_ONLY, "", _validUntil(), true, false)));
        assertFalse(_valid(hash, _sign(account, hash, HASH_ONLY, "", _validUntil(), false, true)));
        assertFalse(_valid(hash, _sign(account, hash, HASH_ONLY, hex"00", _validUntil(), true, true)));
    }

    function test_typed_unknownTypeNeedsSecondKey() public view {
        bytes memory mail = abi.encode(MAIL_TYPEHASH, drainer, keccak256("hello"));
        assertTrue(_validTyped(mail));
        assertFalse(
            _valid(
                _hash(mail), _sign(account, _hash(mail), TYPED, _context(mail), _validUntil(), true, false)
            )
        );
    }

    function test_permit_everyVariantToUnknownSpenderIsRefused() public view {
        bytes[] memory variants = _permitVariants(drainer);
        for (uint256 i = 0; i < variants.length; ++i) {
            assertFalse(_validTyped(variants[i]), "permit to unknown spender must be refused");
        }
    }

    function test_permit_everyVariantToSafeSwapIsAccepted() public view {
        bytes[] memory variants = _permitVariants(address(safeSwap));
        for (uint256 i = 0; i < variants.length; ++i) {
            assertTrue(_validTyped(variants[i]));
        }
    }

    function test_permit_registryContractAcceptedUnlessOptedOut() public {
        address router = makeAddr("verified-router");
        bytes memory permit = _tokenPermit(router);
        assertFalse(_validTyped(permit));
        _verifyInRegistry(VerifiedRegistry.Kind.CONTRACT, router);
        assertTrue(_validTyped(permit));

        vm.prank(address(account));
        registry.optOut();
        assertFalse(_validTyped(permit), "opted-out account ignores the registry");
    }

    function test_permit_stillNeedsSecondKeyForSafeSwap() public view {
        bytes memory permit = _tokenPermit(address(safeSwap));
        assertFalse(
            _valid(
                _hash(permit),
                _sign(account, _hash(permit), TYPED, _context(permit), _validUntil(), true, false)
            )
        );
    }

    function test_permit_marketOrderChecksTheCaller() public {
        bytes memory order = _marketOrder();
        assertFalse(_validTyped(order));
        _verifyInRegistry(VerifiedRegistry.Kind.CONTRACT, address(caller));
        assertTrue(_validTyped(order));
    }

    function test_permit_refusedWhenRegistryIsGone() public {
        address router = makeAddr("verified-router");
        _verifyInRegistry(VerifiedRegistry.Kind.CONTRACT, router);
        vm.etch(address(registry), address(new RevertingContract()).code);
        assertFalse(_validTyped(_tokenPermit(router)));
        assertTrue(_validTyped(_tokenPermit(address(safeSwap))));
    }

    function test_typed_preimageMustMatchHash() public view {
        bytes memory shown = _tokenPermit(address(safeSwap));
        bytes memory real = _tokenPermit(drainer);
        bytes memory sig = _sign(account, _hash(real), TYPED, _context(shown), _validUntil(), true, true);
        assertFalse(_valid(_hash(real), sig));
    }

    function test_typed_malformedKnownTypeIsRefused() public view {
        bytes memory longer = bytes.concat(_tokenPermit(address(safeSwap)), bytes32(0));
        assertFalse(_validTyped(longer));

        bytes memory dirty = abi.encode(
            TypedDataClassifier.TOKEN_PERMIT_TYPEHASH,
            address(account),
            uint256(uint160(address(safeSwap))) | (uint256(1) << 200),
            1e18,
            0,
            block.timestamp + 1 days
        );
        assertFalse(_validTyped(dirty));

        bytes memory shortOrder = abi.encode(TypedDataClassifier.MARKET_ORDER_TYPEHASH, address(account));
        assertFalse(_validTyped(shortOrder));

        assertFalse(_validTyped(hex"1234"));
    }

    function test_typed_cannotBeDowngradedToHashOnly() public view {
        bytes memory permit = _tokenPermit(drainer);
        bytes32 hash = _hash(permit);
        bytes32 typedDigest = validator.signatureDigest(
            address(account), hash, TYPED, keccak256(_context(permit)), _validUntil()
        );
        bytes memory primary = _passkeyAssertion(typedDigest);
        bytes memory secondKeySig = _ecdsa(secondKeyPk, typedDigest);
        bytes memory downgraded = abi.encodePacked(
            address(validator), abi.encode(HASH_ONLY, bytes(""), _validUntil(), primary, secondKeySig)
        );
        assertFalse(_valid(hash, downgraded));
    }

    function test_signature_expiryKindAndLayoutChecks() public {
        bytes32 hash = keccak256("opaque");
        bytes memory expiring = _sign(account, hash, HASH_ONLY, "", uint48(block.timestamp + 10), true, true);
        assertTrue(_valid(hash, expiring));
        vm.warp(block.timestamp + 11);
        assertFalse(_valid(hash, expiring));

        bytes memory badKind = abi.encodePacked(
            address(validator), abi.encode(uint256(2), bytes(""), _validUntil(), bytes(""), bytes(""))
        );
        assertFalse(_valid(hash, badKind));

        bytes memory hugeExpiry = abi.encodePacked(
            address(validator), abi.encode(uint8(0), bytes(""), uint256(1) << 60, bytes(""), bytes(""))
        );
        assertFalse(_valid(hash, hugeExpiry));

        assertFalse(_valid(hash, abi.encodePacked(address(validator), hex"00")));
        assertFalse(_valid(hash, hex"1234"));
        assertFalse(_valid(hash, abi.encodePacked(makeAddr("not-a-validator"), bytes32(0))));
    }

    function test_signature_crossAccountReplayFails() public {
        TestAccount twin = _deployAccount(passkeyX, passkeyY, secondKey, recovery);
        bytes32 hash = keccak256("opaque");
        bytes memory sig = _sign(account, hash, HASH_ONLY, "", _validUntil(), true, true);
        assertTrue(_valid(hash, sig));
        assertFalse(caller.check(address(twin), hash, sig));
    }

    function test_signature_overrideDoesNotApply() public {
        uint48 validUntil = uint48(block.timestamp + 1 hours);
        bytes32 overrideDigest = validator.overrideDigest(address(account), 0, validUntil);
        validator.requestSecondKeyOverride(address(account), validUntil, _passkeyAssertion(overrideDigest));
        vm.warp(block.timestamp + validator.OVERRIDE_DELAY() + 1);
        bytes32 hash = keccak256("opaque");
        assertFalse(_valid(hash, _sign(account, hash, HASH_ONLY, "", _validUntil(), true, false)));
    }

    function test_signature_uninstalledAccountRefused() public {
        vm.prank(makeAddr("stranger"));
        bytes4 result = validator.isValidSignatureWithSender(address(caller), keccak256("x"), "");
        assertEq(result, bytes4(0xffffffff));
    }

    function test_signature_quantumSchemeNeedsPostQuantumKey() public {
        bytes memory publicKey = _pqPublicKey(pqSigner);
        bytes32 commitment = validator.commitmentOf(mlDsa65, publicKey);
        bytes memory proof =
            _pqSign(pqKey, validator.pqKeyProofDigest(address(account), mlDsa65, commitment, 0));
        vm.prank(address(account));
        validator.requestChange(HybridPQValidator.ChangeKind.QUANTUM_SWITCH, abi.encode(publicKey, proof));
        vm.warp(block.timestamp + validator.CHANGE_DELAY());
        validator.executeChange(
            address(account), HybridPQValidator.ChangeKind.QUANTUM_SWITCH, abi.encode(mlDsa65, commitment)
        );

        bytes32 hash = keccak256("opaque");
        assertFalse(_valid(hash, _sign(account, hash, HASH_ONLY, "", _validUntil(), true, true)));

        bytes32 digest =
            validator.signatureDigest(address(account), hash, HASH_ONLY, keccak256(""), _validUntil());
        bytes memory pqSig = abi.encodePacked(
            address(validator),
            abi.encode(
                HASH_ONLY,
                bytes(""),
                _validUntil(),
                _pqPrimary(pqKey, pqSigner, digest),
                _ecdsa(secondKeyPk, digest)
            )
        );
        assertTrue(_valid(hash, pqSig));
    }

    function testFuzz_signature_garbageNeverValid(bytes calldata garbage, bytes32 hash) public view {
        assertFalse(_valid(hash, abi.encodePacked(address(validator), garbage)));
    }

    function testFuzz_permit_onlyTrustedSpender(address spender) public view {
        vm.assume(spender != address(safeSwap));
        assertFalse(_validTyped(_tokenPermit(spender)));
    }

    function test_signature_corruptContextEncodingFails() public view {
        bytes32 hash = keccak256("opaque");
        bytes memory body = abi.encode(HASH_ONLY, bytes(""), _validUntil(), bytes(""), bytes(""));
        for (uint256 i = 32; i < 64; ++i) {
            body[i] = 0xff;
        }
        assertFalse(_valid(hash, abi.encodePacked(address(validator), body)));

        bytes memory shortContext = abi.encode(domain);
        bytes memory typed = _sign(account, hash, TYPED, shortContext, _validUntil(), true, true);
        assertFalse(_valid(hash, typed));
    }
}
