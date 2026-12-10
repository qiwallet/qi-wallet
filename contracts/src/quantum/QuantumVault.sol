// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {LowLevelCall} from "@openzeppelin/contracts/utils/LowLevelCall.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

import {Lamport} from "./Lamport.sol";

/// @title Quantum Vault
/// @notice Holds ETH behind two independent keys, so a vault stays safe as long as either holds:
/// - the owner's ordinary wallet: it sends the call (`quantumSend`) or signs an EIP-712 request that
///   anyone may relay (`quantumSendFor`);
/// - a one-time Lamport key over keccak256: every spend must carry its signature (see `Lamport`).
/// A quantum attacker who derives the wallet's ECDSA key still lacks the one-time secret, and a
/// thief of the one-time secret still lacks the wallet.
///
/// Each spend reveals the key committed for the current nonce. Its signature covers
/// `keccak256(abi.encode(MESSAGE_TAG, chainId, vault, owner, nonce, action, to, amount,
/// nextCommitment, expiry))`, and the same call installs `nextCommitment` as the next key. A
/// commitment can be installed only once per owner, so no one-time key is ever accepted twice.
///
/// Once a one-time signature verifies, its key is consumed whatever happens next: an action that
/// cannot run (expired request, low balance, missing or full receiver, payout refused) is skipped
/// with `SpendSkipped` and the funds stay in the vault. So a published signature never leaves its
/// key current, and the owner never has to sign a second message with the same key.
///
/// Classical exit: if the one-time key backup is lost, the wallet alone can request an exit. After
/// `EXIT_DELAY` the owner can move the whole balance to the chosen address within `EXIT_WINDOW`,
/// which closes the vault. A Lamport-signed `CANCEL_EXIT` stops a pending exit, and a new request
/// from the wallet replaces it and restarts the timer. This path is classical: a quantum attacker
/// who derives the wallet key can request an exit too, so the owner must watch for
/// `ClassicalExitRequested` (every device should alert) and, after an exit they did not request,
/// move the funds out with the one-time key. Deposits are refused while an exit is waiting or
/// executable.
///
/// Honest limits:
/// - One-time keys. A key that signs two different messages leaks part of itself; clients sign one
///   message per key and resend that same request after any failure.
/// - The one-time key is as strong as keccak256 preimage resistance (about 2^128 work for a quantum
///   search). The wallet signature and the outer transaction remain ECDSA, and the sequencer of this
///   chain can filter transactions.
/// - ETH only, a per-vault cap for the beta, no admin, no upgrade, no fees. No external audit.
contract QuantumVault is ReentrancyGuard, EIP712 {
    struct Vault {
        bytes32 commitment;
        uint128 balance;
        uint64 nonce;
        uint64 exitExecutableAt;
        address exitTo;
    }

    struct VaultInfo {
        bytes32 commitment;
        uint256 nonce;
        uint256 balance;
        address exitTo;
        uint256 exitExecutableAt;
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

    bytes32 public constant MESSAGE_TAG = keccak256("QI_QUANTUM_VAULT_V1");
    bytes32 public constant QUANTUM_SEND_TYPEHASH = keccak256(
        "QuantumSend(address owner,uint256 nonce,uint8 action,address to,uint256 amount,bytes32 nextCommitment,uint64 expiry)"
    );

    uint256 public constant EXIT_WINDOW = 7 days;
    uint256 public constant MIN_EXIT_DELAY = 1 days;
    uint256 public constant MAX_EXIT_DELAY = 90 days;

    uint256 public immutable MAX_VAULT_BALANCE;
    uint256 public immutable EXIT_DELAY;

    mapping(address owner => Vault) private _vaults;
    mapping(address owner => mapping(bytes32 commitment => bool)) private _installed;

    event VaultOpened(address indexed owner, bytes32 commitment, uint256 nonce);
    event Deposited(address indexed owner, address indexed from, uint256 amount);
    event KeyRotated(address indexed owner, uint256 nonce, bytes32 commitment);
    event TransferredToVault(address indexed from, address indexed to, uint256 amount);
    event Withdrawn(address indexed owner, address indexed to, uint256 amount);
    event SpendSkipped(address indexed owner, uint256 nonce, uint8 reason);
    event ClassicalExitRequested(address indexed owner, address indexed to, uint256 executableAt);
    event ClassicalExitCancelled(address indexed owner);
    event ClassicalExitExecuted(address indexed owner, address indexed to, uint256 amount);

    error InvalidConfig();
    error VaultExists();
    error NoVault(address owner);
    error InvalidCommitment();
    error CommitmentReused();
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

    /// @param maxVaultBalance Beta cap on the balance of any single vault, in wei.
    /// @param exitDelay Timelock of the classical exit, in seconds.
    constructor(uint256 maxVaultBalance, uint256 exitDelay) EIP712("Qi Quantum Vault", "2") {
        if (maxVaultBalance == 0 || maxVaultBalance > type(uint128).max) revert InvalidConfig();
        if (exitDelay < MIN_EXIT_DELAY || exitDelay > MAX_EXIT_DELAY) revert InvalidConfig();
        MAX_VAULT_BALANCE = maxVaultBalance;
        EXIT_DELAY = exitDelay;
    }

    /// @notice Opens the caller's vault with its first one-time key commitment and an optional
    /// deposit. A closed vault can be opened again; its nonce continues (the classical exit skips
    /// the key that was current, so a re-open uses key index == nonce) and earlier commitments stay
    /// unusable.
    function open(bytes32 commitment) external payable {
        Vault storage v = _vaults[msg.sender];
        if (v.commitment != bytes32(0)) revert VaultExists();
        _install(msg.sender, commitment);
        v.commitment = commitment;
        emit VaultOpened(msg.sender, commitment, v.nonce);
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

    /// @notice Spends from the caller's vault with the one-time key committed for the current nonce
    /// and installs `nextCommitment` as the next key.
    /// @param action 1 TRANSFER_TO_VAULT (to `to`'s existing vault), 2 WITHDRAW (ETH to `to`),
    /// 3 CANCEL_EXIT and 4 ROTATE (`to` and `amount` must be zero).
    /// @param expiry Last timestamp at which the action runs; a later valid signature only rotates.
    /// @param revealed `sk[i][bit_i]` for each bit of the message hash, most significant first.
    /// @param others `pk[i][1 - bit_i]`, the public hash of each unrevealed secret.
    function quantumSend(
        uint8 action,
        address to,
        uint256 amount,
        bytes32 nextCommitment,
        uint64 expiry,
        bytes32[256] calldata revealed,
        bytes32[256] calldata others
    ) external nonReentrant {
        _spend(msg.sender, action, to, amount, nextCommitment, expiry, revealed, others);
    }

    /// @notice `quantumSend` for `owner`, submitted and paid for by any address. The owner
    /// authorizes the exact request with an EIP-712 signature over `QuantumSend` (an ECDSA
    /// signature for an account without code, ERC-1271 otherwise), so a wallet whose balance is
    /// being drained can still act through a relayer. Both keys are still required.
    function quantumSendFor(
        address owner,
        uint8 action,
        address to,
        uint256 amount,
        bytes32 nextCommitment,
        uint64 expiry,
        bytes calldata ownerSignature,
        bytes32[256] calldata revealed,
        bytes32[256] calldata others
    ) external nonReentrant {
        bytes32 hash = sendTypedDataHash(
            owner, _openVault(owner).nonce, action, to, amount, nextCommitment, expiry
        );
        if (!SignatureChecker.isValidSignatureNowCalldata(owner, hash, ownerSignature)) {
            revert InvalidOwnerSignature();
        }
        _spend(owner, action, to, amount, nextCommitment, expiry, revealed, others);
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

    /// @notice Sends the whole balance to the exit address and closes the vault. The nonce moves
    /// past the key that was current, which was never revealed and is retired with the vault.
    function executeClassicalExit() external nonReentrant {
        Vault storage v = _openVault(msg.sender);
        address to = v.exitTo;
        if (to == address(0)) revert NoExitPending();
        uint256 executableAt = v.exitExecutableAt;
        if (block.timestamp < executableAt) revert ExitNotReady(executableAt);
        if (block.timestamp > executableAt + EXIT_WINDOW) revert ExitExpired(executableAt + EXIT_WINDOW);

        uint256 amount = v.balance;
        v.commitment = bytes32(0);
        v.balance = 0;
        v.nonce += 1;
        v.exitTo = address(0);
        v.exitExecutableAt = 0;
        emit ClassicalExitExecuted(msg.sender, to, amount);
        Address.sendValue(payable(to), amount);
    }

    /// @notice The digest a one-time key signs for a spend.
    function messageHash(
        address owner,
        uint256 nonce,
        uint8 action,
        address to,
        uint256 amount,
        bytes32 nextCommitment,
        uint64 expiry
    ) public view returns (bytes32) {
        return keccak256(
            bytes.concat(
                abi.encode(MESSAGE_TAG, block.chainid, address(this), owner, nonce),
                abi.encode(action, to, amount, nextCommitment, expiry)
            )
        );
    }

    /// @notice The EIP-712 digest the owner's wallet signs to authorize a relayed spend.
    function sendTypedDataHash(
        address owner,
        uint256 nonce,
        uint8 action,
        address to,
        uint256 amount,
        bytes32 nextCommitment,
        uint64 expiry
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(QUANTUM_SEND_TYPEHASH, owner, nonce, action, to, amount, nextCommitment, expiry)
            )
        );
    }

    /// @notice What a spend with these fields would do right now: 0 when the action would run,
    /// otherwise the skip reason. It runs every check of the spend except the signatures and
    /// reverts like the spend on malformed input or a missing vault. A WITHDRAW that returns 0 can
    /// still be skipped with PAYOUT_FAILED, because the recipient decides that during the call.
    function previewSend(
        address owner,
        uint8 action,
        address to,
        uint256 amount,
        bytes32 nextCommitment,
        uint64 expiry
    ) external view returns (uint8 reason) {
        Vault storage v = _checkRequest(owner, action, to, amount, nextCommitment);
        return _skipReason(owner, v, action, to, amount, expiry);
    }

    /// @notice A vault is open when its commitment is non-zero. `exitTo` is non-zero from an exit
    /// request until it is executed, cancelled or replaced, including after it expired; use
    /// `exitState` for whether it can still execute.
    function vaultOf(address owner) external view returns (VaultInfo memory) {
        Vault storage v = _vaults[owner];
        return VaultInfo({
            commitment: v.commitment,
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

    /// @notice Whether `commitment` was ever installed for `owner`; such a commitment is refused.
    function isCommitmentUsed(address owner, bytes32 commitment) external view returns (bool) {
        return _installed[owner][commitment];
    }

    function _spend(
        address owner,
        uint8 action,
        address to,
        uint256 amount,
        bytes32 nextCommitment,
        uint64 expiry,
        bytes32[256] calldata revealed,
        bytes32[256] calldata others
    ) private {
        Vault storage v = _checkRequest(owner, action, to, amount, nextCommitment);
        uint64 nonce = v.nonce;
        bytes32 digest = messageHash(owner, nonce, action, to, amount, nextCommitment, expiry);
        if (!Lamport.verify(v.commitment, digest, revealed, others)) revert InvalidSignature();

        // From here on nothing reverts except a starved payout, so the revealed key is consumed.
        _installed[owner][nextCommitment] = true;
        v.commitment = nextCommitment;
        v.nonce = nonce + 1;
        emit KeyRotated(owner, nonce + 1, nextCommitment);

        uint8 reason = _skipReason(owner, v, action, to, amount, expiry);
        if (reason != 0) {
            emit SpendSkipped(owner, nonce, reason);
        } else if (action == TRANSFER_TO_VAULT) {
            Vault storage receiver = _vaults[to];
            v.balance -= uint128(amount);
            receiver.balance += uint128(amount);
            emit TransferredToVault(owner, to, amount);
        } else if (action == WITHDRAW) {
            _payOut(v, owner, nonce, to, amount);
        } else if (action == CANCEL_EXIT) {
            v.exitTo = address(0);
            v.exitExecutableAt = 0;
            emit ClassicalExitCancelled(owner);
        }
    }

    function _payOut(Vault storage v, address owner, uint64 nonce, address to, uint256 amount) private {
        v.balance -= uint128(amount);
        uint256 gasBefore = gasleft();
        if (LowLevelCall.callNoReturn(to, amount, "")) {
            emit Withdrawn(owner, to, amount);
            return;
        }
        // A callee that ran out of the gas it was given leaves about 1/64 behind. Then the
        // submitter, possibly a relayer, may have starved the call on purpose, so the whole spend
        // reverts and the identical request can be sent again.
        if (gasleft() <= gasBefore / 63) revert InsufficientGas();
        v.balance += uint128(amount);
        emit SpendSkipped(owner, nonce, PAYOUT_FAILED);
    }

    /// @dev Shared by `_spend` and `previewSend`, so the preview cannot disagree with the spend.
    /// Key rotation does not touch balances or exits, so the answer is the same before and after it.
    function _skipReason(
        address owner,
        Vault storage v,
        uint8 action,
        address to,
        uint256 amount,
        uint64 expiry
    ) private view returns (uint8) {
        if (block.timestamp > expiry) return EXPIRED;
        if (action == TRANSFER_TO_VAULT) {
            if (amount > v.balance) return INSUFFICIENT_BALANCE;
            if (to == owner) return NO_RECEIVER;
            Vault storage receiver = _vaults[to];
            if (receiver.commitment == bytes32(0)) return NO_RECEIVER;
            if (_exitBlocksDeposits(receiver)) return RECEIVER_EXITING;
            if (amount > MAX_VAULT_BALANCE - receiver.balance) return RECEIVER_CAP;
        } else if (action == WITHDRAW) {
            if (amount > v.balance) return INSUFFICIENT_BALANCE;
        } else if (action == CANCEL_EXIT) {
            if (v.exitTo == address(0)) return NO_EXIT;
        }
        return 0;
    }

    /// @dev The checks that still revert, before the signature check. They depend only on the
    /// request and the owner's own vault, and `previewSend` runs them too, so a client never signs
    /// a request that would fail here.
    function _checkRequest(address owner, uint8 action, address to, uint256 amount, bytes32 nextCommitment)
        private
        view
        returns (Vault storage v)
    {
        v = _openVault(owner);
        if (action == TRANSFER_TO_VAULT || action == WITHDRAW) {
            if (to == address(0)) revert InvalidRecipient();
            if (amount == 0) revert InvalidAmount();
        } else if (action == CANCEL_EXIT || action == ROTATE) {
            if (to != address(0) || amount != 0) revert InvalidAmount();
        } else {
            revert UnknownAction(action);
        }
        if (nextCommitment == bytes32(0)) revert InvalidCommitment();
        if (_installed[owner][nextCommitment]) revert CommitmentReused();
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

    function _install(address owner, bytes32 commitment) private {
        if (commitment == bytes32(0)) revert InvalidCommitment();
        if (_installed[owner][commitment]) revert CommitmentReused();
        _installed[owner][commitment] = true;
    }

    function _openVault(address owner) private view returns (Vault storage v) {
        v = _vaults[owner];
        if (v.commitment == bytes32(0)) revert NoVault(owner);
    }

    // Every balance stays at or below MAX_VAULT_BALANCE, which the constructor bounds to uint128.
    function _credit(Vault storage v, uint256 amount) private {
        uint256 balance = v.balance + amount;
        if (balance > MAX_VAULT_BALANCE) revert CapExceeded(balance, MAX_VAULT_BALANCE);
        v.balance = uint128(balance);
    }
}
