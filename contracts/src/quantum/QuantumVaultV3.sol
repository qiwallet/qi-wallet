// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {LowLevelCall} from "@openzeppelin/contracts/utils/LowLevelCall.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

import {ILeanSphincs} from "./leansphincs/ILeanSphincs.sol";
import {LeanSphincs} from "./leansphincs/LeanSphincs.sol";

/// @title Quantum Vault, version 3
/// @notice Holds ETH behind two independent keys. Every spend needs both:
/// - the owner's ordinary wallet: it sends the call (`quantumSend`) or signs an EIP-712 request that
///   anyone may relay (`quantumSendFor`);
/// - a Quantum Key: a reusable, stateless, hash-based key (leanSPHINCS), checked by the reference
///   verifier whose code hash this contract pins.
/// A quantum attacker who derives the wallet's ECDSA key still lacks the Quantum Key, and a flaw in
/// the hash-based scheme alone still leaves the wallet signature in the way.
///
/// The Quantum Key signs `messageOf`, which binds the tag, chain id, vault, owner, nonce, action,
/// recipient, amount, the new key of a rotation and the expiry. Each verified signature consumes the
/// nonce whatever happens next: an action that cannot run (expired request, low balance, missing or
/// full receiver, payout refused) is skipped with `SpendSkipped` and the funds stay in the vault. So
/// a published request can never run later than the owner saw it land.
///
/// Classical exit: if the Quantum Key is lost, the wallet alone can request an exit. After
/// `EXIT_DELAY` the owner can move the whole balance to the chosen address within `EXIT_WINDOW`,
/// which closes the vault. A `CANCEL_EXIT` signed by the Quantum Key stops a pending exit, and a new
/// request from the wallet replaces it and restarts the timer. The same path frees the funds if the
/// verifier ever refused valid signatures. It is classical: an attacker who holds the wallet key can
/// request an exit too, so the owner must watch for `ClassicalExitRequested` and, after an exit they
/// did not request, cancel it or move the funds with both keys. Deposits are refused while an exit
/// is waiting or executable.
///
/// Honest limits:
/// - The scheme is under audit by its authors. A change means a new vault version: the verifier
///   here can never be switched.
/// - One Quantum Key serves 130,687 signing requests. The wallet counts them and rotates early.
/// - The wallet signature and the outer transaction remain ECDSA, and the sequencer of this chain
///   can filter transactions.
/// - ETH only, a per-vault cap for the beta, no admin, no upgrade, no fees. No external audit.
contract QuantumVaultV3 is ReentrancyGuard, EIP712 {
    struct Vault {
        bytes32 keyHead;
        bytes8 keyTail;
        uint64 nonce;
        uint64 exitExecutableAt;
        address exitTo;
        uint96 balance;
    }

    struct VaultInfo {
        bytes publicKey;
        uint256 nonce;
        uint256 balance;
        address exitTo;
        uint256 exitExecutableAt;
    }

    /// @param action 1 TRANSFER_TO_VAULT (to `to`'s existing vault), 2 WITHDRAW (ETH to `to`),
    /// 3 CANCEL_EXIT and 4 ROTATE (`to` and `amount` must be zero).
    /// @param newKey The 40-byte public key that ROTATE installs; empty for every other action.
    /// @param expiry Last timestamp at which the action runs.
    struct Request {
        uint8 action;
        address to;
        uint256 amount;
        bytes newKey;
        uint64 expiry;
    }

    uint8 public constant TRANSFER_TO_VAULT = 1;
    uint8 public constant WITHDRAW = 2;
    uint8 public constant CANCEL_EXIT = 3;
    uint8 public constant ROTATE = 4;

    /// Reasons a verified spend is skipped. Zero means the action runs.
    uint8 public constant EXPIRED = 1;
    uint8 public constant INSUFFICIENT_BALANCE = 2;
    uint8 public constant NO_RECEIVER = 3;
    uint8 public constant RECEIVER_EXITING = 4;
    uint8 public constant RECEIVER_CAP = 5;
    uint8 public constant NO_EXIT = 6;
    uint8 public constant PAYOUT_FAILED = 7;

    uint8 public constant EXIT_NONE = 0;
    uint8 public constant EXIT_WAITING = 1;
    uint8 public constant EXIT_EXECUTABLE = 2;
    uint8 public constant EXIT_EXPIRED = 3;

    bytes32 public constant MESSAGE_TAG = keccak256("QI_QUANTUM_VAULT_V3");
    bytes32 public constant QUANTUM_SEND_TYPEHASH = keccak256(
        "QuantumSend(address owner,uint256 nonce,uint8 action,address to,uint256 amount,bytes newKey,uint64 expiry)"
    );

    uint256 public constant EXIT_WINDOW = 7 days;
    uint256 public constant MIN_EXIT_DELAY = 1 days;
    uint256 public constant MAX_EXIT_DELAY = 90 days;

    ILeanSphincs public immutable VERIFIER;
    uint256 public immutable MAX_VAULT_BALANCE;
    uint256 public immutable EXIT_DELAY;

    mapping(address owner => Vault) private _vaults;

    event VaultOpened(address indexed owner, bytes publicKey, uint256 nonce);
    event Deposited(address indexed owner, address indexed from, uint256 amount);
    event SpendVerified(address indexed owner, uint256 nonce, uint8 action);
    event KeyRotated(address indexed owner, bytes publicKey);
    event TransferredToVault(address indexed from, address indexed to, uint256 amount);
    event Withdrawn(address indexed owner, address indexed to, uint256 amount);
    event SpendSkipped(address indexed owner, uint256 nonce, uint8 reason);
    event ClassicalExitRequested(address indexed owner, address indexed to, uint256 executableAt);
    event ClassicalExitCancelled(address indexed owner);
    event ClassicalExitExecuted(address indexed owner, address indexed to, uint256 amount);

    error InvalidConfig();
    error VaultExists();
    error NoVault(address owner);
    error InvalidKey();
    error ZeroValue();
    error CapExceeded(uint256 balance, uint256 cap);
    error ExitPending();
    error UnknownAction(uint8 action);
    error InvalidSignature();
    error InvalidOwnerSignature();
    error InvalidRecipient();
    error InvalidAmount();
    error InsufficientGas();
    error NoExitPending();
    error ExitNotReady(uint256 executableAt);
    error ExitExpired(uint256 expiredAt);

    /// @param verifier The deployed leanSPHINCS reference verifier; any other code is refused.
    /// @param maxVaultBalance Beta cap on the balance of any single vault, in wei.
    /// @param exitDelay Timelock of the classical exit, in seconds.
    constructor(address verifier, uint256 maxVaultBalance, uint256 exitDelay)
        EIP712("Qi Quantum Vault", "3")
    {
        if (maxVaultBalance == 0 || maxVaultBalance > type(uint96).max) {
            revert InvalidConfig();
        }
        if (exitDelay < MIN_EXIT_DELAY || exitDelay > MAX_EXIT_DELAY) revert InvalidConfig();
        VERIFIER = LeanSphincs.requireValidVerifier(verifier);
        MAX_VAULT_BALANCE = maxVaultBalance;
        EXIT_DELAY = exitDelay;
    }

    /// @notice Opens the caller's vault with its Quantum Key and an optional deposit. A closed vault
    /// can be opened again; its nonce continues, so requests signed before it closed stay dead.
    /// @param publicKey The 40-byte leanSPHINCS public key. The client must hold its seed: a wrong
    /// key leaves the classical exit as the only way out.
    function open(bytes calldata publicKey) external payable {
        Vault storage v = _vaults[msg.sender];
        if (_isOpen(v)) revert VaultExists();
        _setKey(v, publicKey);
        emit VaultOpened(msg.sender, publicKey, v.nonce);
        if (msg.value != 0) {
            _credit(v, msg.value);
            emit Deposited(msg.sender, msg.sender, msg.value);
        }
    }

    function deposit() external payable {
        _deposit(msg.sender);
    }

    /// @notice Funds an existing vault of `owner`. Anyone may call it. Refused while the vault has
    /// a waiting or executable classical exit, which would carry the deposit away.
    function depositTo(address owner) external payable {
        _deposit(owner);
    }

    /// @notice Spends from the caller's vault with a Quantum Key signature over `messageOf`.
    /// @param signature The 6,772-byte leanSPHINCS signature.
    function quantumSend(Request calldata request, bytes calldata signature) external nonReentrant {
        _spend(msg.sender, request, signature);
    }

    /// @notice `quantumSend` for `owner`, submitted and paid for by any address. The owner
    /// authorizes the exact request with an EIP-712 signature over `QuantumSend` (an ECDSA
    /// signature for an account without code, ERC-1271 otherwise), so a wallet whose balance is
    /// being drained can still act through a relayer. Both keys are still required.
    function quantumSendFor(
        address owner,
        Request calldata request,
        bytes calldata ownerSignature,
        bytes calldata signature
    ) external nonReentrant {
        bytes32 hash = sendTypedDataHash(owner, _openVault(owner).nonce, request);
        if (!SignatureChecker.isValidSignatureNowCalldata(owner, hash, ownerSignature)) {
            revert InvalidOwnerSignature();
        }
        _spend(owner, request, signature);
    }

    /// @notice Starts the classical exit of the caller's vault to `to`. A new request replaces a
    /// pending one and restarts the timelock.
    function requestClassicalExit(address to) external {
        Vault storage v = _openVault(msg.sender);
        if (to == address(0)) revert InvalidRecipient();
        uint256 executableAt = block.timestamp + EXIT_DELAY;
        v.exitTo = to;
        v.exitExecutableAt = uint64(executableAt);
        emit ClassicalExitRequested(msg.sender, to, executableAt);
    }

    /// @notice Sends the whole balance to the exit address and closes the vault. The nonce moves on,
    /// so a request signed before the exit can never run if the vault opens again.
    function executeClassicalExit() external nonReentrant {
        Vault storage v = _openVault(msg.sender);
        address to = v.exitTo;
        if (to == address(0)) revert NoExitPending();
        uint256 executableAt = v.exitExecutableAt;
        if (block.timestamp < executableAt) revert ExitNotReady(executableAt);
        if (block.timestamp > executableAt + EXIT_WINDOW) revert ExitExpired(executableAt + EXIT_WINDOW);

        uint256 amount = v.balance;
        v.keyHead = bytes32(0);
        v.keyTail = bytes8(0);
        v.balance = 0;
        v.nonce += 1;
        v.exitTo = address(0);
        v.exitExecutableAt = 0;
        emit ClassicalExitExecuted(msg.sender, to, amount);
        Address.sendValue(payable(to), amount);
    }

    /// @notice The 40 bytes a Quantum Key signs for a spend: `keccak256(0x00 ++ data)` followed by
    /// the first 8 bytes of `keccak256(0x01 ++ data)`, where `data` is `abi.encode(MESSAGE_TAG,
    /// chainId, vault, owner, nonce, action, to, amount, keccak256(newKey), expiry)`.
    function messageOf(address owner, uint256 nonce, Request calldata request)
        public
        view
        returns (bytes memory)
    {
        bytes memory data = bytes.concat(
            abi.encode(MESSAGE_TAG, block.chainid, address(this), owner, nonce),
            abi.encode(request.action, request.to, request.amount, keccak256(request.newKey), request.expiry)
        );
        return abi.encodePacked(
            keccak256(abi.encodePacked(uint8(0), data)), bytes8(keccak256(abi.encodePacked(uint8(1), data)))
        );
    }

    /// @notice The EIP-712 digest the owner's wallet signs to authorize a relayed spend.
    function sendTypedDataHash(address owner, uint256 nonce, Request calldata request)
        public
        view
        returns (bytes32)
    {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    QUANTUM_SEND_TYPEHASH,
                    owner,
                    nonce,
                    request.action,
                    request.to,
                    request.amount,
                    keccak256(request.newKey),
                    request.expiry
                )
            )
        );
    }

    /// @notice What a spend with these fields would do right now: 0 when the action would run,
    /// otherwise the skip reason. It runs every check of the spend except the signatures and
    /// reverts like the spend on malformed input or a missing vault. A WITHDRAW that returns 0 can
    /// still be skipped with PAYOUT_FAILED, because the recipient decides that during the call.
    function previewSend(address owner, Request calldata request) external view returns (uint8 reason) {
        return _skipReason(owner, _checkRequest(owner, request), request);
    }

    /// @notice A vault is open when its public key is not empty. `exitTo` is non-zero from an exit
    /// request until it is executed, cancelled or replaced, including after it expired; use
    /// `exitState` for whether it can still execute.
    function vaultOf(address owner) external view returns (VaultInfo memory) {
        Vault storage v = _vaults[owner];
        return VaultInfo({
            publicKey: _isOpen(v) ? _key(v) : bytes(""),
            nonce: v.nonce,
            balance: v.balance,
            exitTo: v.exitTo,
            exitExecutableAt: v.exitExecutableAt
        });
    }

    /// @notice EXIT_NONE, EXIT_WAITING (timelock running), EXIT_EXECUTABLE (inside the window) or
    /// EXIT_EXPIRED (the window passed; it can no longer execute).
    function exitState(address owner) external view returns (uint8) {
        return _exitState(_vaults[owner]);
    }

    function _spend(address owner, Request calldata request, bytes calldata signature) private {
        Vault storage v = _checkRequest(owner, request);
        uint64 nonce = v.nonce;
        // The verifier reverts on any other length; this keeps one error for every bad signature.
        if (signature.length != LeanSphincs.SIGNATURE_BYTES) revert InvalidSignature();
        if (!VERIFIER.verify(_key(v), messageOf(owner, nonce, request), signature)) {
            revert InvalidSignature();
        }

        // From here on nothing reverts except a starved payout, so the signed request is consumed.
        v.nonce = nonce + 1;
        emit SpendVerified(owner, nonce, request.action);

        uint8 action = request.action;
        uint8 reason = _skipReason(owner, v, request);
        if (reason != 0) {
            emit SpendSkipped(owner, nonce, reason);
        } else if (action == TRANSFER_TO_VAULT) {
            v.balance -= uint96(request.amount);
            _vaults[request.to].balance += uint96(request.amount);
            emit TransferredToVault(owner, request.to, request.amount);
        } else if (action == WITHDRAW) {
            _payOut(v, owner, nonce, request.to, request.amount);
        } else if (action == CANCEL_EXIT) {
            v.exitTo = address(0);
            v.exitExecutableAt = 0;
            emit ClassicalExitCancelled(owner);
        } else {
            _setKey(v, request.newKey);
            emit KeyRotated(owner, request.newKey);
        }
    }

    function _payOut(Vault storage v, address owner, uint64 nonce, address to, uint256 amount) private {
        v.balance -= uint96(amount);
        uint256 gasBefore = gasleft();
        if (LowLevelCall.callNoReturn(to, amount, "")) {
            emit Withdrawn(owner, to, amount);
            return;
        }
        // A callee that ran out of the gas it was given leaves about 1/64 behind. Then the
        // submitter, possibly a relayer, may have starved the call on purpose, so the whole spend
        // reverts and the identical request can be sent again.
        if (gasleft() <= gasBefore / 63) revert InsufficientGas();
        v.balance += uint96(amount);
        emit SpendSkipped(owner, nonce, PAYOUT_FAILED);
    }

    /// @dev Shared by `_spend` and `previewSend`, so the preview cannot disagree with the spend.
    function _skipReason(address owner, Vault storage v, Request calldata request)
        private
        view
        returns (uint8)
    {
        if (block.timestamp > request.expiry) return EXPIRED;
        uint8 action = request.action;
        if (action == TRANSFER_TO_VAULT) {
            if (request.amount > v.balance) return INSUFFICIENT_BALANCE;
            if (request.to == owner) return NO_RECEIVER;
            Vault storage receiver = _vaults[request.to];
            if (!_isOpen(receiver)) return NO_RECEIVER;
            if (_exitBlocksDeposits(receiver)) return RECEIVER_EXITING;
            if (request.amount > MAX_VAULT_BALANCE - receiver.balance) return RECEIVER_CAP;
        } else if (action == WITHDRAW) {
            if (request.amount > v.balance) return INSUFFICIENT_BALANCE;
        } else if (action == CANCEL_EXIT) {
            if (v.exitTo == address(0)) return NO_EXIT;
        }
        return 0;
    }

    /// @dev The checks that still revert, before the signature check. They depend only on the
    /// request and the owner's own vault, and `previewSend` runs them too, so a client never signs
    /// a request that would fail here.
    function _checkRequest(address owner, Request calldata request) private view returns (Vault storage v) {
        v = _openVault(owner);
        uint8 action = request.action;
        if (action == TRANSFER_TO_VAULT || action == WITHDRAW) {
            if (request.to == address(0)) revert InvalidRecipient();
            if (request.amount == 0) revert InvalidAmount();
        } else if (action == CANCEL_EXIT || action == ROTATE) {
            if (request.to != address(0) || request.amount != 0) revert InvalidAmount();
        } else {
            revert UnknownAction(action);
        }
        if (action == ROTATE) {
            (bytes32 head, bytes8 tail) = _splitKey(request.newKey);
            if (head == v.keyHead && tail == v.keyTail) revert InvalidKey();
        } else if (request.newKey.length != 0) {
            revert InvalidKey();
        }
    }

    function _deposit(address owner) private {
        if (msg.value == 0) revert ZeroValue();
        Vault storage v = _openVault(owner);
        if (_exitBlocksDeposits(v)) revert ExitPending();
        _credit(v, msg.value);
        emit Deposited(owner, msg.sender, msg.value);
    }

    function _exitState(Vault storage v) private view returns (uint8) {
        if (v.exitTo == address(0)) return EXIT_NONE;
        uint256 executableAt = v.exitExecutableAt;
        if (block.timestamp < executableAt) return EXIT_WAITING;
        if (block.timestamp <= executableAt + EXIT_WINDOW) return EXIT_EXECUTABLE;
        return EXIT_EXPIRED;
    }

    function _exitBlocksDeposits(Vault storage v) private view returns (bool) {
        uint8 state = _exitState(v);
        return state == EXIT_WAITING || state == EXIT_EXECUTABLE;
    }

    function _isOpen(Vault storage v) private view returns (bool) {
        return v.keyHead != bytes32(0);
    }

    function _key(Vault storage v) private view returns (bytes memory) {
        return abi.encodePacked(v.keyHead, v.keyTail);
    }

    function _setKey(Vault storage v, bytes calldata publicKey) private {
        (v.keyHead, v.keyTail) = _splitKey(publicKey);
    }

    /// @dev A zero head marks a closed vault, and no real key has one: its first 20 bytes are a hash.
    function _splitKey(bytes calldata publicKey) private pure returns (bytes32 head, bytes8 tail) {
        if (publicKey.length != LeanSphincs.PUBLIC_KEY_BYTES) revert InvalidKey();
        head = bytes32(publicKey[:32]);
        tail = bytes8(publicKey[32:]);
        if (head == bytes32(0)) revert InvalidKey();
    }

    function _openVault(address owner) private view returns (Vault storage v) {
        v = _vaults[owner];
        if (!_isOpen(v)) revert NoVault(owner);
    }

    // Every balance stays at or below MAX_VAULT_BALANCE, which the constructor bounds to uint96.
    function _credit(Vault storage v, uint256 amount) private {
        uint256 balance = v.balance + amount;
        if (balance > MAX_VAULT_BALANCE) revert CapExceeded(balance, MAX_VAULT_BALANCE);
        v.balance = uint96(balance);
    }
}
