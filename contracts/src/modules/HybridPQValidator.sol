// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {
    IERC7579Validator,
    MODULE_TYPE_VALIDATOR
} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ERC4337Utils} from "@openzeppelin/contracts/account/utils/ERC4337Utils.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {WebAuthn} from "@openzeppelin/contracts/utils/cryptography/WebAuthn.sol";

import {IPQVerifier} from "../interfaces/IPQVerifier.sol";
import {AlgorithmRegistry} from "../registry/AlgorithmRegistry.sol";
import {VerifiedRegistry} from "../registry/VerifiedRegistry.sol";
import {CalldataReader} from "../libraries/CalldataReader.sol";
import {TypedDataClassifier} from "../libraries/TypedDataClassifier.sol";

/// @title Hybrid post-quantum validator
/// @notice ERC-7579 validator for a crypto-agile account.
/// - Classical scheme (mode A): every operation needs a passkey (WebAuthn, P-256) signature and a
///   Second Key ECDSA signature over the same EIP-712 digest. The account also holds a hash
///   commitment to an ML-DSA public key that has never been revealed.
/// - Quantum Switch: the owner reveals the committed key, proves possession with a post-quantum
///   signature checked by the registered verifier, and after a 48 hour timelock the account moves
///   to the quantum scheme. From then on the passkey is erased and every path needs the
///   post-quantum signature plus the Second Key.
/// - Second Key down: a signed public override request lets the primary key act alone after 48 hours.
///   It applies to operations only, never to ERC-1271 signatures.
/// - Every key, Second Key, recovery or module change waits 48 hours and can be cancelled by the
///   account. Any change to signing key material invalidates every other pending request.
/// @dev Validation reads only storage keyed by the account and never reads the clock, so it stays
/// within the ERC-4337 validation rules; timing is enforced through `validAfter` and `validUntil`.
contract HybridPQValidator is IERC7579Validator, EIP712 {
    using CalldataReader for bytes;

    enum Scheme {
        NONE,
        CLASSICAL,
        QUANTUM
    }

    enum ChangeKind {
        ROTATE_PASSKEY,
        SET_PQ_COMMITMENT,
        QUANTUM_SWITCH,
        ROTATE_PQ_KEY,
        SET_SECOND_KEY,
        SET_RECOVERY,
        UNINSTALL
    }

    struct AccountConfig {
        bytes32 passkeyX;
        bytes32 passkeyY;
        bytes32 pqAlgorithm;
        bytes32 pqCommitment;
        address pqVerifier;
        Scheme scheme;
        uint48 overrideRequestedAt;
        address secondKey;
        address recovery;
    }

    struct InstallParams {
        bytes32 passkeyX;
        bytes32 passkeyY;
        bytes32 pqAlgorithm;
        bytes32 pqCommitment;
        address secondKey;
        address recovery;
    }

    struct PendingChange {
        bytes32 dataHash;
        address verifier;
        uint48 executeAfter;
        uint48 epoch;
    }

    uint8 public constant SIGNATURE_KIND_HASH_ONLY = 0;
    uint8 public constant SIGNATURE_KIND_TYPED = 1;

    uint256 public constant CHANGE_DELAY = 48 hours;
    uint256 public constant CHANGE_WINDOW = 7 days;
    uint256 public constant OVERRIDE_DELAY = 48 hours;

    bytes32 public constant USER_OP_TYPEHASH =
        keccak256("UserOperationApproval(address account,bytes32 userOpHash,uint48 validUntil)");
    bytes32 public constant SIGNATURE_TYPEHASH = keccak256(
        "SignatureApproval(address account,bytes32 hash,uint8 kind,bytes32 contextHash,uint48 validUntil)"
    );
    bytes32 public constant OVERRIDE_TYPEHASH =
        keccak256("SecondKeyOverride(address account,uint256 nonce,uint48 validUntil)");
    bytes32 public constant PQ_KEY_PROOF_TYPEHASH =
        keccak256("PQKeyProof(address account,bytes32 algorithm,bytes32 commitment,uint256 epoch)");

    AlgorithmRegistry public immutable ALGORITHMS;
    VerifiedRegistry public immutable REGISTRY;
    address public immutable SAFE_SWAP;

    mapping(address account => AccountConfig) private _configs;
    mapping(address account => mapping(ChangeKind kind => PendingChange)) private _pending;
    mapping(address account => uint256) private _epochs;
    mapping(address account => uint256) private _overrideNonces;

    event Installed(
        address indexed account,
        address secondKey,
        address recovery,
        bytes32 pqAlgorithm,
        bytes32 pqCommitment
    );
    event Uninstalled(address indexed account);
    event ChangeRequested(
        address indexed account, ChangeKind indexed kind, address requester, uint48 executeAfter, bytes data
    );
    event ChangeCancelled(address indexed account, ChangeKind indexed kind);
    event ChangeExecuted(address indexed account, ChangeKind indexed kind, bytes data);
    event SchemeChanged(address indexed account, Scheme scheme, bytes32 algorithm);
    event SecondKeyOverrideRequested(address indexed account, uint48 activeAt);
    event SecondKeyOverrideCancelled(address indexed account);

    error AlreadyInstalled(address account);
    error NotInstalled(address account);
    error ZeroAddress();
    error InvalidPasskey();
    error InvalidCommitment();
    error WrongScheme(Scheme current);
    error NotRecovery();
    error KindNotAllowed(ChangeKind kind);
    error ChangePending(ChangeKind kind);
    error NoPendingChange(ChangeKind kind);
    error TimelockActive(ChangeKind kind, uint48 executeAfter);
    error ChangeExpired(ChangeKind kind);
    error DataMismatch(ChangeKind kind);
    error UnexpectedData();
    error CommitmentMismatch();
    error AlgorithmUnavailable(bytes32 algorithm);
    error InvalidProof();
    error InvalidSignature();
    error SignatureExpired();
    error OverrideAlreadyRequested();
    error NoOverride();

    constructor(AlgorithmRegistry algorithms, VerifiedRegistry registry, address safeSwap)
        EIP712("HybridPQValidator", "1")
    {
        if (address(algorithms) == address(0) || address(registry) == address(0) || safeSwap == address(0)) {
            revert ZeroAddress();
        }
        ALGORITHMS = algorithms;
        REGISTRY = registry;
        SAFE_SWAP = safeSwap;
    }

    /// @param data `abi.encode(InstallParams)`.
    function onInstall(bytes calldata data) external {
        AccountConfig storage cfg = _configs[msg.sender];
        if (cfg.scheme != Scheme.NONE) revert AlreadyInstalled(msg.sender);
        InstallParams memory p = abi.decode(data, (InstallParams));
        if (!P256.isValidPublicKey(p.passkeyX, p.passkeyY)) revert InvalidPasskey();
        if (p.pqAlgorithm == bytes32(0) || p.pqCommitment == bytes32(0)) revert InvalidCommitment();
        if (p.secondKey == address(0) || p.recovery == address(0)) revert ZeroAddress();
        cfg.passkeyX = p.passkeyX;
        cfg.passkeyY = p.passkeyY;
        cfg.pqAlgorithm = p.pqAlgorithm;
        cfg.pqCommitment = p.pqCommitment;
        cfg.secondKey = p.secondKey;
        cfg.recovery = p.recovery;
        cfg.scheme = Scheme.CLASSICAL;
        emit Installed(msg.sender, p.secondKey, p.recovery, p.pqAlgorithm, p.pqCommitment);
    }

    /// @notice Succeeds only after a matured `UNINSTALL` change request, so removing the validator
    /// is as slow as replacing it.
    function onUninstall(bytes calldata) external {
        if (_configs[msg.sender].scheme == Scheme.NONE) revert NotInstalled(msg.sender);
        _consumeMatured(msg.sender, ChangeKind.UNINSTALL, keccak256(""));
        delete _configs[msg.sender];
        _epochs[msg.sender] += 1;
        emit Uninstalled(msg.sender);
    }

    function isModuleType(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_VALIDATOR;
    }

    function isInitialized(address account) external view returns (bool) {
        return _configs[account].scheme != Scheme.NONE;
    }

    /// @notice Signature layout: `abi.encode(uint48 validUntil, bytes primary, bytes secondKeySig)`.
    /// `primary` is the passkey assertion in the classical scheme and
    /// `abi.encode(bytes publicKey, bytes signature)` in the quantum scheme. An empty `secondKeySig`
    /// is accepted only while a Second Key override exists, and then only after its delay.
    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash)
        external
        view
        returns (uint256)
    {
        AccountConfig storage cfg = _configs[msg.sender];
        if (cfg.scheme == Scheme.NONE) return ERC4337Utils.SIG_VALIDATION_FAILED;

        bytes calldata signature = userOp.signature;
        (bool okUntil, bytes32 rawUntil) = signature.word(0);
        uint256 validUntil = uint256(rawUntil);
        if (!okUntil || validUntil == 0 || validUntil > ERC4337Utils.BLOCK_RANGE_MASK) {
            return ERC4337Utils.SIG_VALIDATION_FAILED;
        }

        bytes32 digest = userOpDigest(msg.sender, userOpHash, uint48(validUntil));
        if (!_primaryAt(cfg, digest, signature, 1)) return ERC4337Utils.SIG_VALIDATION_FAILED;

        (bool okSecondKey, bytes calldata secondKeySig) = signature.bytesAt(2);
        if (!okSecondKey) return ERC4337Utils.SIG_VALIDATION_FAILED;
        uint48 validAfter;
        if (secondKeySig.length != 0) {
            if (!_verifySecondKey(cfg.secondKey, digest, secondKeySig)) {
                return ERC4337Utils.SIG_VALIDATION_FAILED;
            }
        } else {
            if (cfg.overrideRequestedAt == 0) return ERC4337Utils.SIG_VALIDATION_FAILED;
            validAfter = uint48(cfg.overrideRequestedAt + OVERRIDE_DELAY);
        }
        return ERC4337Utils.packValidationData(
            true, validAfter, uint48(validUntil), ERC4337Utils.ValidationRange.TIMESTAMP
        );
    }

    /// @notice Signature layout:
    /// `abi.encode(uint8 kind, bytes context, uint48 validUntil, bytes primary, bytes secondKeySig)`.
    /// - kind 1 (typed): `context = abi.encode(bytes32 domainSeparator, bytes structPreimage)` where
    ///   `structPreimage` is `abi.encode(typeHash, fields...)`. The module re-hashes it, requires the
    ///   result to equal `hash`, and refuses a permit-type struct unless the spender is SafeSwap or a
    ///   contract the registry verifies for this account.
    /// - kind 0 (hash only): `context` must be empty.
    /// Both kinds always need the primary key and the Second Key. Both signatures cover the kind and
    /// the context, so a co-signer cannot downgrade a readable request to a hash-only one.
    function isValidSignatureWithSender(address sender, bytes32 hash, bytes calldata signature)
        external
        view
        returns (bytes4)
    {
        return _isValidSignature(msg.sender, sender, hash, signature)
            ? IERC1271.isValidSignature.selector
            : bytes4(0xffffffff);
    }

    /// @notice Starts the public delay after which the primary key may act without the Second Key.
    /// Anyone may submit it; it must carry a primary-key signature over the override digest.
    function requestSecondKeyOverride(address account, uint48 validUntil, bytes calldata primarySig)
        external
    {
        AccountConfig storage cfg = _configs[account];
        if (cfg.scheme == Scheme.NONE) revert NotInstalled(account);
        if (cfg.overrideRequestedAt != 0) revert OverrideAlreadyRequested();
        if (validUntil < block.timestamp) revert SignatureExpired();
        uint256 nonce = _overrideNonces[account];
        if (!_verifyPrimary(cfg, overrideDigest(account, nonce, validUntil), primarySig)) {
            revert InvalidSignature();
        }
        _overrideNonces[account] = nonce + 1;
        cfg.overrideRequestedAt = uint48(block.timestamp);
        emit SecondKeyOverrideRequested(account, uint48(block.timestamp + OVERRIDE_DELAY));
    }

    function cancelSecondKeyOverride() external {
        AccountConfig storage cfg = _configs[msg.sender];
        if (cfg.overrideRequestedAt == 0) revert NoOverride();
        cfg.overrideRequestedAt = 0;
        emit SecondKeyOverrideCancelled(msg.sender);
    }

    /// @notice Requests a change for the calling account. Request payloads:
    /// - ROTATE_PASSKEY: `abi.encode(bytes32 x, bytes32 y)` (classical scheme only)
    /// - SET_PQ_COMMITMENT: `abi.encode(bytes32 algorithm, bytes32 commitment)` (classical only)
    /// - QUANTUM_SWITCH: `abi.encode(bytes publicKey, bytes proof)` (classical only)
    /// - ROTATE_PQ_KEY: `abi.encode(bytes32 algorithm, bytes publicKey, bytes proof)` (quantum only)
    /// - SET_SECOND_KEY, SET_RECOVERY: `abi.encode(address)`
    /// - UNINSTALL: empty
    /// The `ChangeRequested` event carries the payload `executeChange` must be called with.
    function requestChange(ChangeKind kind, bytes calldata data) external {
        _requestChange(msg.sender, kind, data);
    }

    /// @notice Lets the recovery address start a key rotation for an account whose primary key is
    /// lost. The account can cancel it during the timelock; the recovery address cannot cancel.
    function requestRotationByRecovery(address account, ChangeKind kind, bytes calldata data) external {
        if (_configs[account].scheme == Scheme.NONE) revert NotInstalled(account);
        if (msg.sender != _configs[account].recovery) revert NotRecovery();
        if (kind != ChangeKind.ROTATE_PASSKEY && kind != ChangeKind.ROTATE_PQ_KEY) {
            revert KindNotAllowed(kind);
        }
        _requestChange(account, kind, data);
    }

    function cancelChange(ChangeKind kind) external {
        if (_pending[msg.sender][kind].executeAfter == 0) revert NoPendingChange(kind);
        delete _pending[msg.sender][kind];
        emit ChangeCancelled(msg.sender, kind);
    }

    /// @notice Applies a matured change. Anyone may call it within the change window.
    /// @param data The payload emitted in `ChangeRequested`.
    function executeChange(address account, ChangeKind kind, bytes calldata data) external {
        AccountConfig storage cfg = _configs[account];
        if (cfg.scheme == Scheme.NONE) revert NotInstalled(account);
        if (kind == ChangeKind.UNINSTALL) revert KindNotAllowed(kind);
        PendingChange memory p = _consumeMatured(account, kind, keccak256(data));

        if (kind == ChangeKind.ROTATE_PASSKEY) {
            (cfg.passkeyX, cfg.passkeyY) = abi.decode(data, (bytes32, bytes32));
            _afterKeyChange(account, cfg);
        } else if (kind == ChangeKind.SET_PQ_COMMITMENT) {
            (cfg.pqAlgorithm, cfg.pqCommitment) = abi.decode(data, (bytes32, bytes32));
            _afterKeyChange(account, cfg);
        } else if (kind == ChangeKind.QUANTUM_SWITCH) {
            cfg.scheme = Scheme.QUANTUM;
            cfg.pqVerifier = p.verifier;
            delete cfg.passkeyX;
            delete cfg.passkeyY;
            _afterKeyChange(account, cfg);
            emit SchemeChanged(account, Scheme.QUANTUM, cfg.pqAlgorithm);
        } else if (kind == ChangeKind.ROTATE_PQ_KEY) {
            (cfg.pqAlgorithm, cfg.pqCommitment) = abi.decode(data, (bytes32, bytes32));
            cfg.pqVerifier = p.verifier;
            _afterKeyChange(account, cfg);
            emit SchemeChanged(account, Scheme.QUANTUM, cfg.pqAlgorithm);
        } else if (kind == ChangeKind.SET_SECOND_KEY) {
            cfg.secondKey = abi.decode(data, (address));
            cfg.overrideRequestedAt = 0;
        } else {
            cfg.recovery = abi.decode(data, (address));
        }
        emit ChangeExecuted(account, kind, data);
    }

    function getConfig(address account) external view returns (AccountConfig memory) {
        return _configs[account];
    }

    /// @return change The stored request.
    /// @return live Whether it can still be executed (current epoch and inside the change window).
    function pendingChange(address account, ChangeKind kind)
        external
        view
        returns (PendingChange memory change, bool live)
    {
        change = _pending[account][kind];
        live = _isLive(account, change);
    }

    function epochOf(address account) external view returns (uint256) {
        return _epochs[account];
    }

    function overrideNonceOf(address account) external view returns (uint256) {
        return _overrideNonces[account];
    }

    function isSecondKeyOverrideActive(address account) external view returns (bool) {
        uint256 requestedAt = _configs[account].overrideRequestedAt;
        return requestedAt != 0 && block.timestamp > requestedAt + OVERRIDE_DELAY;
    }

    /// @notice Commitment format for a post-quantum public key.
    function commitmentOf(bytes32 algorithm, bytes memory publicKey) public pure returns (bytes32) {
        return keccak256(abi.encode(algorithm, keccak256(publicKey)));
    }

    function userOpDigest(address account, bytes32 userOpHash, uint48 validUntil)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(keccak256(abi.encode(USER_OP_TYPEHASH, account, userOpHash, validUntil)));
    }

    function signatureDigest(
        address account,
        bytes32 hash,
        uint8 kind,
        bytes32 contextHash,
        uint48 validUntil
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(SIGNATURE_TYPEHASH, account, hash, kind, contextHash, validUntil))
        );
    }

    function overrideDigest(address account, uint256 nonce, uint48 validUntil) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(OVERRIDE_TYPEHASH, account, nonce, validUntil)));
    }

    function pqKeyProofDigest(address account, bytes32 algorithm, bytes32 commitment, uint256 epoch)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(
            keccak256(abi.encode(PQ_KEY_PROOF_TYPEHASH, account, algorithm, commitment, epoch))
        );
    }

    function _requestChange(address account, ChangeKind kind, bytes calldata data) private {
        AccountConfig storage cfg = _configs[account];
        if (cfg.scheme == Scheme.NONE) revert NotInstalled(account);
        if (_isLive(account, _pending[account][kind])) revert ChangePending(kind);
        uint256 epoch = _epochs[account];
        (bytes memory applyData, address verifier) = _prepareChange(account, cfg, kind, data, epoch);
        uint48 executeAfter = uint48(block.timestamp + CHANGE_DELAY);
        _pending[account][kind] = PendingChange({
            dataHash: keccak256(applyData),
            verifier: verifier,
            executeAfter: executeAfter,
            epoch: uint48(epoch)
        });
        emit ChangeRequested(account, kind, msg.sender, executeAfter, applyData);
    }

    /// @dev Validates a request and returns the canonical payload `executeChange` must receive.
    function _prepareChange(
        address account,
        AccountConfig storage cfg,
        ChangeKind kind,
        bytes calldata data,
        uint256 epoch
    ) private view returns (bytes memory applyData, address verifier) {
        if (kind == ChangeKind.ROTATE_PASSKEY) {
            _requireScheme(cfg, Scheme.CLASSICAL);
            (bytes32 x, bytes32 y) = abi.decode(data, (bytes32, bytes32));
            if (!P256.isValidPublicKey(x, y)) revert InvalidPasskey();
            return (abi.encode(x, y), address(0));
        }
        if (kind == ChangeKind.SET_PQ_COMMITMENT) {
            _requireScheme(cfg, Scheme.CLASSICAL);
            (bytes32 algorithm, bytes32 commitment) = abi.decode(data, (bytes32, bytes32));
            if (algorithm == bytes32(0) || commitment == bytes32(0)) revert InvalidCommitment();
            return (abi.encode(algorithm, commitment), address(0));
        }
        if (kind == ChangeKind.QUANTUM_SWITCH) {
            _requireScheme(cfg, Scheme.CLASSICAL);
            (bytes memory publicKey, bytes memory proof) = abi.decode(data, (bytes, bytes));
            bytes32 algorithm = cfg.pqAlgorithm;
            bytes32 commitment = commitmentOf(algorithm, publicKey);
            if (commitment != cfg.pqCommitment) revert CommitmentMismatch();
            verifier = _verifiedProof(account, algorithm, commitment, epoch, publicKey, proof);
            return (abi.encode(algorithm, commitment), verifier);
        }
        if (kind == ChangeKind.ROTATE_PQ_KEY) {
            _requireScheme(cfg, Scheme.QUANTUM);
            (bytes32 algorithm, bytes memory publicKey, bytes memory proof) =
                abi.decode(data, (bytes32, bytes, bytes));
            bytes32 commitment = commitmentOf(algorithm, publicKey);
            verifier = _verifiedProof(account, algorithm, commitment, epoch, publicKey, proof);
            return (abi.encode(algorithm, commitment), verifier);
        }
        if (kind == ChangeKind.SET_SECOND_KEY || kind == ChangeKind.SET_RECOVERY) {
            address newAddress = abi.decode(data, (address));
            if (newAddress == address(0)) revert ZeroAddress();
            return (abi.encode(newAddress), address(0));
        }
        if (data.length != 0) revert UnexpectedData();
        return ("", address(0));
    }

    /// @dev Looks up the scheme's verifier and checks proof of possession of the new key. The
    /// verifier is pinned in the pending request so a later registry change cannot alter it.
    function _verifiedProof(
        address account,
        bytes32 algorithm,
        bytes32 commitment,
        uint256 epoch,
        bytes memory publicKey,
        bytes memory proof
    ) private view returns (address verifier) {
        verifier = ALGORITHMS.verifierOf(algorithm);
        if (verifier == address(0)) revert AlgorithmUnavailable(algorithm);
        bytes memory message = abi.encodePacked(pqKeyProofDigest(account, algorithm, commitment, epoch));
        if (!_callVerifier(verifier, publicKey, message, proof)) revert InvalidProof();
    }

    function _consumeMatured(address account, ChangeKind kind, bytes32 dataHash)
        private
        returns (PendingChange memory p)
    {
        p = _pending[account][kind];
        if (p.executeAfter == 0 || p.epoch != _epochs[account]) revert NoPendingChange(kind);
        if (block.timestamp < p.executeAfter) revert TimelockActive(kind, p.executeAfter);
        if (block.timestamp > p.executeAfter + CHANGE_WINDOW) revert ChangeExpired(kind);
        if (p.dataHash != dataHash) revert DataMismatch(kind);
        delete _pending[account][kind];
    }

    /// @dev A new key means requests made under the old one, and any override it started, are void.
    function _afterKeyChange(address account, AccountConfig storage cfg) private {
        cfg.overrideRequestedAt = 0;
        _epochs[account] += 1;
    }

    function _isLive(address account, PendingChange memory p) private view returns (bool) {
        return p.executeAfter != 0 && p.epoch == _epochs[account]
            && block.timestamp <= p.executeAfter + CHANGE_WINDOW;
    }

    function _requireScheme(AccountConfig storage cfg, Scheme expected) private view {
        if (cfg.scheme != expected) revert WrongScheme(cfg.scheme);
    }

    function _isValidSignature(address account, address sender, bytes32 hash, bytes calldata signature)
        private
        view
        returns (bool)
    {
        AccountConfig storage cfg = _configs[account];
        if (cfg.scheme == Scheme.NONE) return false;
        (bool allowed, bytes32 digest) = _signatureRequestDigest(account, sender, hash, signature);
        if (!allowed || !_primaryAt(cfg, digest, signature, 3)) return false;
        (bool okSecondKey, bytes calldata secondKeySig) = signature.bytesAt(4);
        return okSecondKey && _verifySecondKey(cfg.secondKey, digest, secondKeySig);
    }

    /// @dev Checks expiry, kind and permit policy, then returns the digest both keys must sign.
    function _signatureRequestDigest(address account, address sender, bytes32 hash, bytes calldata signature)
        private
        view
        returns (bool allowed, bytes32 digest)
    {
        uint48 validUntil;
        uint8 kind;
        {
            (bool okUntil, bytes32 rawUntil) = signature.word(2);
            if (!okUntil || uint256(rawUntil) > type(uint48).max || uint256(rawUntil) < block.timestamp) {
                return (false, bytes32(0));
            }
            validUntil = uint48(uint256(rawUntil));
        }
        {
            (bool okKind, bytes32 rawKind) = signature.word(0);
            if (!okKind || uint256(rawKind) > SIGNATURE_KIND_TYPED) return (false, bytes32(0));
            kind = uint8(uint256(rawKind));
        }
        bytes32 contextHash;
        (allowed, contextHash) = _checkContext(account, sender, hash, kind, signature);
        digest = signatureDigest(account, hash, kind, contextHash, validUntil);
    }

    /// @dev Applies the permit policy to the context member and returns its hash for the digest.
    function _checkContext(
        address account,
        address sender,
        bytes32 hash,
        uint8 kind,
        bytes calldata signature
    ) private view returns (bool allowed, bytes32 contextHash) {
        (bool okContext, bytes calldata context) = signature.bytesAt(1);
        if (!okContext) return (false, bytes32(0));
        if (kind == SIGNATURE_KIND_HASH_ONLY) allowed = context.length == 0;
        else allowed = _typedDataAllowed(account, sender, hash, context);
        return (allowed, keccak256(context));
    }

    function _typedDataAllowed(address account, address sender, bytes32 hash, bytes calldata context)
        private
        view
        returns (bool)
    {
        (bool okDomain, bytes32 domainSeparator) = context.word(0);
        (bool okStruct, bytes calldata structPreimage) = context.bytesAt(1);
        if (!(okDomain && okStruct)) return false;
        if (MessageHashUtils.toTypedDataHash(domainSeparator, keccak256(structPreimage)) != hash) {
            return false;
        }
        (bool malformed, bool isPermit, address spender) =
            TypedDataClassifier.classify(structPreimage, sender);
        if (malformed) return false;
        return !isPermit || _permitSpenderAllowed(account, spender);
    }

    function _permitSpenderAllowed(address account, address spender) private view returns (bool) {
        if (spender == SAFE_SWAP) return true;
        (bool ok, bytes memory ret) = address(REGISTRY)
            .staticcall(
                abi.encodeCall(
                    VerifiedRegistry.isVerifiedFor, (account, VerifiedRegistry.Kind.CONTRACT, spender)
                )
            );
        return ok && ret.length == 32 && uint256(bytes32(ret)) == 1;
    }

    /// @dev Verifies the primary signature stored as the `bytes` member at head word `index`.
    function _primaryAt(AccountConfig storage cfg, bytes32 digest, bytes calldata signature, uint256 index)
        private
        view
        returns (bool)
    {
        (bool ok, bytes calldata primary) = signature.bytesAt(index);
        return ok && _verifyPrimary(cfg, digest, primary);
    }

    function _verifyPrimary(AccountConfig storage cfg, bytes32 digest, bytes calldata primary)
        private
        view
        returns (bool)
    {
        if (cfg.scheme == Scheme.CLASSICAL) {
            (bool decoded, WebAuthn.WebAuthnAuth calldata auth) = WebAuthn.tryDecodeAuth(primary);
            return
                decoded && WebAuthn.verify(abi.encodePacked(digest), auth, cfg.passkeyX, cfg.passkeyY, true);
        }
        (bool okKey, bytes calldata publicKey) = primary.bytesAt(0);
        (bool okSig, bytes calldata pqSignature) = primary.bytesAt(1);
        if (!(okKey && okSig)) return false;
        if (commitmentOf(cfg.pqAlgorithm, publicKey) != cfg.pqCommitment) return false;
        return _callVerifier(cfg.pqVerifier, publicKey, abi.encodePacked(digest), pqSignature);
    }

    function _verifySecondKey(address secondKey, bytes32 digest, bytes calldata signature)
        private
        pure
        returns (bool)
    {
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecoverCalldata(digest, signature);
        return err == ECDSA.RecoverError.NoError && recovered == secondKey;
    }

    function _callVerifier(
        address verifier,
        bytes memory publicKey,
        bytes memory message,
        bytes memory signature
    ) private view returns (bool) {
        (bool ok, bytes memory ret) = verifier.staticcall(
            abi.encodeCall(IPQVerifier.verify, (publicKey, message, signature))
        );
        return ok && ret.length == 32 && bytes32(ret) == bytes32(IPQVerifier.verify.selector);
    }
}
