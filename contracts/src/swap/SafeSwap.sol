// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";

import {IVenueAdapter} from "../interfaces/IVenueAdapter.sol";
import {VerifiedRegistry} from "../registry/VerifiedRegistry.sol";

/// @title SafeSwap
/// @notice Swap gate for accounts. Buying a token needs a short-lived Second Key attestation that the
/// token passed the risk checks; selling into a main asset (the native asset, wrapped native or
/// the stablecoin) needs none, so a token judged risky later can always be sold. Every swap runs
/// through a venue adapter listed in the verified registry, enforces `minOut` on what the caller
/// actually received, and pays only the caller.
/// @dev SafeSwap is not meant to hold balances between calls. All amounts are balance deltas, so
/// stray balances, fee-on-transfer tokens and adapters that misreport are handled without trusting
/// any return value.
contract SafeSwap is EIP712, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct SwapRequest {
        address adapter;
        address tokenIn;
        uint256 amountIn;
        address tokenOut;
        uint256 minOut;
        bytes adapterData;
    }

    struct Attestation {
        uint256 ruleVersion;
        uint256 nonce;
        uint64 expiry;
        bytes signature;
    }

    address public constant NATIVE = address(0);
    uint256 public constant MAX_ATTESTATION_TTL = 10 minutes;
    uint256 public constant SIGNER_DELAY = 48 hours;

    bytes32 public constant ATTESTATION_TYPEHASH = keccak256(
        "SwapAttestation(address account,address tokenOut,uint256 ruleVersion,uint256 nonce,uint64 expiry)"
    );

    VerifiedRegistry public immutable REGISTRY;
    address public immutable WRAPPED_NATIVE;
    address public immutable STABLECOIN;

    address public attestationSigner;
    address public pendingSigner;
    uint48 public pendingSignerAt;
    uint256 public minRuleVersion;

    mapping(address account => mapping(uint256 nonce => bool)) private _usedNonces;

    event Swapped(
        address indexed account,
        address indexed adapter,
        address tokenIn,
        uint256 amountIn,
        address tokenOut,
        uint256 amountOut,
        uint256 ruleVersion
    );
    event SignerRotationScheduled(address indexed newSigner, uint48 activeAt);
    event SignerRotationCancelled();
    event SignerRotated(address indexed newSigner);
    event SignerRevoked();
    event MinRuleVersionRaised(uint256 minRuleVersion);

    error ZeroAddress();
    error ZeroAmount();
    error SameToken();
    error AdapterNotRegistered(address adapter);
    error WrongValue();
    error NothingReceived();
    error InsufficientOutput(uint256 received, uint256 minOut);
    error AttestationRequired();
    error AttestationExpired();
    error AttestationTooLong();
    error RuleVersionTooOld(uint256 ruleVersion);
    error NonceUsed(uint256 nonce);
    error InvalidAttestation();
    error RotationPending();
    error NoRotation();
    error RotationNotReady(uint48 activeAt);
    error VersionNotHigher();
    error RenounceDisabled();

    constructor(
        VerifiedRegistry registry,
        address wrappedNative,
        address stablecoin,
        address initialSigner,
        address initialOwner
    ) EIP712("SafeSwap", "1") Ownable(initialOwner) {
        if (
            address(registry) == address(0) || wrappedNative == address(0) || stablecoin == address(0)
                || initialSigner == address(0)
        ) revert ZeroAddress();
        REGISTRY = registry;
        WRAPPED_NATIVE = wrappedNative;
        STABLECOIN = stablecoin;
        attestationSigner = initialSigner;
    }

    /// @dev Adapters return native output here.
    receive() external payable {}

    /// @notice Swaps `req.amountIn` of `req.tokenIn` for at least `req.minOut` of `req.tokenOut` and
    /// sends the output to the caller. `attestation` is ignored when `tokenOut` is a main asset.
    /// @return received The output the caller actually received.
    function swap(SwapRequest calldata req, Attestation calldata attestation)
        external
        payable
        nonReentrant
        returns (uint256 received)
    {
        if (req.amountIn == 0 || req.minOut == 0) revert ZeroAmount();
        if (req.tokenIn == req.tokenOut) revert SameToken();
        if (!REGISTRY.isVerified(VerifiedRegistry.Kind.VENUE_ADAPTER, req.adapter)) {
            revert AdapterNotRegistered(req.adapter);
        }
        uint256 ruleVersion;
        if (!isMainAsset(req.tokenOut)) {
            ruleVersion = _consumeAttestation(msg.sender, req.tokenOut, attestation);
        }

        uint256 inBefore = _balanceOf(req.tokenIn, address(this)) - (req.tokenIn == NATIVE ? msg.value : 0);
        uint256 amountIn = _pullInput(req.tokenIn, req.amountIn);
        uint256 outBefore = _balanceOf(req.tokenOut, address(this));

        if (req.tokenIn == NATIVE) {
            IVenueAdapter(req.adapter).swap{value: amountIn}(
                NATIVE, amountIn, req.tokenOut, req.minOut, address(this), req.adapterData
            );
        } else {
            IERC20(req.tokenIn).safeTransfer(req.adapter, amountIn);
            IVenueAdapter(req.adapter)
                .swap(req.tokenIn, amountIn, req.tokenOut, req.minOut, address(this), req.adapterData);
        }

        uint256 output = _balanceOf(req.tokenOut, address(this)) - outBefore;
        if (output == 0) revert NothingReceived();
        uint256 leftover = _balanceOf(req.tokenIn, address(this)) - inBefore;
        if (leftover != 0) _send(req.tokenIn, msg.sender, leftover);

        uint256 callerBefore = _balanceOf(req.tokenOut, msg.sender);
        _send(req.tokenOut, msg.sender, output);
        received = _balanceOf(req.tokenOut, msg.sender) - callerBefore;
        if (received < req.minOut) revert InsufficientOutput(received, req.minOut);

        emit Swapped(msg.sender, req.adapter, req.tokenIn, amountIn, req.tokenOut, received, ruleVersion);
    }

    function scheduleSignerRotation(address newSigner) external onlyOwner {
        if (newSigner == address(0)) revert ZeroAddress();
        if (pendingSignerAt != 0) revert RotationPending();
        pendingSigner = newSigner;
        pendingSignerAt = uint48(block.timestamp + SIGNER_DELAY);
        emit SignerRotationScheduled(newSigner, pendingSignerAt);
    }

    function cancelSignerRotation() external onlyOwner {
        if (pendingSignerAt == 0) revert NoRotation();
        delete pendingSigner;
        delete pendingSignerAt;
        emit SignerRotationCancelled();
    }

    /// @notice Applies a matured signer rotation. Anyone may call it.
    function applySignerRotation() external {
        if (pendingSignerAt == 0) revert NoRotation();
        if (block.timestamp < pendingSignerAt) revert RotationNotReady(pendingSignerAt);
        attestationSigner = pendingSigner;
        delete pendingSigner;
        delete pendingSignerAt;
        emit SignerRotated(attestationSigner);
    }

    /// @notice Stops all buys at once. Sells into main assets keep working.
    function revokeSigner() external onlyOwner {
        delete attestationSigner;
        delete pendingSigner;
        delete pendingSignerAt;
        emit SignerRevoked();
    }

    /// @notice Invalidates attestations issued under older risk rules. The version can only rise.
    function raiseMinRuleVersion(uint256 newMinRuleVersion) external onlyOwner {
        if (newMinRuleVersion <= minRuleVersion) revert VersionNotHigher();
        minRuleVersion = newMinRuleVersion;
        emit MinRuleVersionRaised(newMinRuleVersion);
    }

    /// @dev Renouncing would make it impossible to revoke a compromised attestation signer.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    function isMainAsset(address token) public view returns (bool) {
        return token == NATIVE || token == WRAPPED_NATIVE || token == STABLECOIN;
    }

    function isNonceUsed(address account, uint256 nonce) external view returns (bool) {
        return _usedNonces[account][nonce];
    }

    function attestationDigest(
        address account,
        address tokenOut,
        uint256 ruleVersion,
        uint256 nonce,
        uint64 expiry
    ) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(ATTESTATION_TYPEHASH, account, tokenOut, ruleVersion, nonce, expiry))
        );
    }

    function _consumeAttestation(address account, address tokenOut, Attestation calldata attestation)
        private
        returns (uint256 ruleVersion)
    {
        address signer = attestationSigner;
        if (signer == address(0) || attestation.signature.length == 0) revert AttestationRequired();
        if (block.timestamp > attestation.expiry) revert AttestationExpired();
        if (attestation.expiry > block.timestamp + MAX_ATTESTATION_TTL) revert AttestationTooLong();
        if (attestation.ruleVersion < minRuleVersion) revert RuleVersionTooOld(attestation.ruleVersion);
        if (_usedNonces[account][attestation.nonce]) revert NonceUsed(attestation.nonce);
        bytes32 digest = attestationDigest(
            account, tokenOut, attestation.ruleVersion, attestation.nonce, attestation.expiry
        );
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecoverCalldata(digest, attestation.signature);
        if (err != ECDSA.RecoverError.NoError || recovered != signer) revert InvalidAttestation();
        _usedNonces[account][attestation.nonce] = true;
        return attestation.ruleVersion;
    }

    function _pullInput(address tokenIn, uint256 amountIn) private returns (uint256) {
        if (tokenIn == NATIVE) {
            if (msg.value != amountIn) revert WrongValue();
            return amountIn;
        }
        if (msg.value != 0) revert WrongValue();
        uint256 before = IERC20(tokenIn).balanceOf(address(this));
        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        uint256 received = IERC20(tokenIn).balanceOf(address(this)) - before;
        if (received == 0) revert NothingReceived();
        return received;
    }

    function _send(address token, address to, uint256 amount) private {
        if (token == NATIVE) Address.sendValue(payable(to), amount);
        else IERC20(token).safeTransfer(to, amount);
    }

    function _balanceOf(address token, address holder) private view returns (uint256) {
        return token == NATIVE ? holder.balance : IERC20(token).balanceOf(holder);
    }
}
