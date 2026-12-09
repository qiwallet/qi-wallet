// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";

import {Lamport} from "./Lamport.sol";

/// @title Quantum Vault
/// @notice Holds ETH behind two independent keys, so a vault stays safe as long as either holds:
/// - the owner's ordinary wallet: every call must come from the owner address;
/// - a one-time Lamport key over keccak256: every spend must carry its signature (see `Lamport`).
/// A quantum attacker who derives the wallet's ECDSA key still lacks the one-time secret, and a
/// thief of the one-time secret still lacks the wallet.
///
/// Each spend reveals the key committed for the current nonce. Its signature covers
/// `keccak256(abi.encode(MESSAGE_TAG, chainId, vault, owner, nonce, action, to, amount,
/// nextCommitment, expiry))`, and the same call installs `nextCommitment` as the next key. A
/// commitment can be installed only once per owner, so no one-time key is ever accepted twice.
///
/// Classical exit: if the one-time key backup is lost, the wallet alone can request an exit. After
/// `EXIT_DELAY` the owner can move the whole balance to the chosen address within `EXIT_WINDOW`,
/// which closes the vault. Only a Lamport-signed `CANCEL_EXIT` stops a pending exit. This path is
/// classical: a quantum attacker who derives the wallet key can request an exit too, so the owner
/// must watch for `ClassicalExitRequested` (every device should alert) and cancel any exit they did
/// not request before it matures.
///
/// Honest limits:
/// - One-time keys. A key that signs two different messages leaks part of itself. A signed request
///   that reverts on chain makes its signature public, so the client simulates before sending and,
///   after a failure, resends the same signature while it is unexpired rather than signing again.
/// - The one-time key is as strong as keccak256 preimage resistance (about 2^128 work for a quantum
///   search). The wallet signature and the outer transaction remain ECDSA, and the sequencer of this
///   chain can filter transactions.
/// - ETH only, a per-vault cap for the beta, no admin, no upgrade, no fees. Not audited.
contract QuantumVault is ReentrancyGuard {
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

    bytes32 public constant MESSAGE_TAG = keccak256("QI_QUANTUM_VAULT_V1");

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
    error Expired(uint64 expiry);
    error UnknownAction(uint8 action);
    error InvalidSignature();
    error InvalidRecipient();
    error InvalidAmount();
    error InsufficientBalance(uint256 balance, uint256 amount);
    error NoExitPending();
    error ExitNotReady(uint256 executableAt);
    error ExitExpired(uint256 expiredAt);

    /// @param maxVaultBalance Beta cap on the balance of any single vault, in wei.
    /// @param exitDelay Timelock of the classical exit, in seconds.
    constructor(uint256 maxVaultBalance, uint256 exitDelay) {
        if (maxVaultBalance == 0 || maxVaultBalance > type(uint128).max) revert InvalidConfig();
        if (exitDelay < MIN_EXIT_DELAY || exitDelay > MAX_EXIT_DELAY) revert InvalidConfig();
        MAX_VAULT_BALANCE = maxVaultBalance;
        EXIT_DELAY = exitDelay;
    }

    /// @notice Opens the caller's vault with its first one-time key commitment and an optional
    /// deposit. A closed vault can be opened again; its nonce continues and earlier commitments
    /// stay unusable.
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

    /// @notice Funds an existing vault of `owner`. Anyone may call it.
    function depositTo(address owner) external payable {
        _deposit(owner);
    }

    /// @notice Spends from the caller's vault with the one-time key committed for the current nonce
    /// and installs `nextCommitment` as the next key.
    /// @param action 1 TRANSFER_TO_VAULT (to `to`'s existing vault), 2 WITHDRAW (ETH to `to`),
    /// 3 CANCEL_EXIT (`to` and `amount` must be zero).
    /// @param expiry Last timestamp at which the signature is accepted.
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
        Vault storage v = _openVault(msg.sender);
        if (block.timestamp > expiry) revert Expired(expiry);
        if (action == 0 || action > CANCEL_EXIT) revert UnknownAction(action);
        uint64 nonce = v.nonce;
        bytes32 digest = messageHash(msg.sender, nonce, action, to, amount, nextCommitment, expiry);
        if (!Lamport.verify(v.commitment, digest, revealed, others)) revert InvalidSignature();

        _install(msg.sender, nextCommitment);
        v.commitment = nextCommitment;
        v.nonce = nonce + 1;
        emit KeyRotated(msg.sender, nonce + 1, nextCommitment);

        if (action == TRANSFER_TO_VAULT) {
            _transferToVault(v, to, amount);
        } else if (action == WITHDRAW) {
            _withdraw(v, to, amount);
        } else {
            _cancelExit(v, to, amount);
        }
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

    /// @notice Sends the whole balance to the exit address and closes the vault.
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

    /// @notice A vault is open when its commitment is non-zero. `exitTo` is zero when no classical
    /// exit is pending.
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

    /// @notice Whether `commitment` was ever installed for `owner`; such a commitment is refused.
    function isCommitmentUsed(address owner, bytes32 commitment) external view returns (bool) {
        return _installed[owner][commitment];
    }

    function _deposit(address owner) private {
        if (msg.value == 0) revert ZeroValue();
        _credit(_openVault(owner), msg.value);
        emit Deposited(owner, msg.sender, msg.value);
    }

    function _transferToVault(Vault storage v, address to, uint256 amount) private {
        if (to == msg.sender) revert InvalidRecipient();
        Vault storage receiver = _openVault(to);
        _debit(v, amount);
        _credit(receiver, amount);
        emit TransferredToVault(msg.sender, to, amount);
    }

    function _withdraw(Vault storage v, address to, uint256 amount) private {
        if (to == address(0)) revert InvalidRecipient();
        _debit(v, amount);
        emit Withdrawn(msg.sender, to, amount);
        Address.sendValue(payable(to), amount);
    }

    function _cancelExit(Vault storage v, address to, uint256 amount) private {
        if (to != address(0) || amount != 0) revert InvalidAmount();
        if (v.exitTo == address(0)) revert NoExitPending();
        v.exitTo = address(0);
        v.exitExecutableAt = 0;
        emit ClassicalExitCancelled(msg.sender);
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

    function _debit(Vault storage v, uint256 amount) private {
        if (amount == 0) revert InvalidAmount();
        uint256 balance = v.balance;
        if (amount > balance) revert InsufficientBalance(balance, amount);
        v.balance = uint128(balance - amount);
    }
}
