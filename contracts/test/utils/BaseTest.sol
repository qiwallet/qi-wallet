// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {
    Execution,
    MODULE_TYPE_VALIDATOR,
    MODULE_TYPE_EXECUTOR,
    MODULE_TYPE_HOOK
} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {
    ERC7579Utils,
    Mode,
    CallType,
    ExecType,
    ModeSelector,
    ModePayload
} from "@openzeppelin/contracts/account/utils/draft-ERC7579Utils.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";

import {HybridPQValidator} from "../../src/modules/HybridPQValidator.sol";
import {PolicyGuard} from "../../src/modules/PolicyGuard.sol";
import {RecoveryEscapeHatch} from "../../src/modules/RecoveryEscapeHatch.sol";
import {SafeSwap} from "../../src/swap/SafeSwap.sol";
import {VerifiedRegistry} from "../../src/registry/VerifiedRegistry.sol";
import {AlgorithmRegistry} from "../../src/registry/AlgorithmRegistry.sol";
import {TestAccount} from "../harness/TestAccount.sol";
import {TestEntryPoint} from "../harness/TestEntryPoint.sol";
import {MockPQVerifier} from "../mocks/MockPQVerifier.sol";
import {MockERC20} from "../mocks/MockTokens.sol";

abstract contract BaseTest is Test {
    uint256 internal constant P256_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;
    uint256 internal constant START_TIME = 1_800_000_000;
    uint256 internal constant PQ_PUBLIC_KEY_LENGTH = 1952;
    uint256 internal constant PQ_SIGNATURE_LENGTH = 3309;

    address internal registryOwner = makeAddr("registryOwner");
    address internal recovery = makeAddr("recovery");
    address internal bundler = makeAddr("bundler");

    uint256 internal secondKeyPk;
    address internal secondKey;
    uint256 internal passkeyKey;
    bytes32 internal passkeyX;
    bytes32 internal passkeyY;
    uint256 internal pqKey;
    address internal pqSigner;
    uint256 internal attestorKey;
    address internal attestor;

    TestEntryPoint internal entryPoint;
    VerifiedRegistry internal registry;
    AlgorithmRegistry internal algorithms;
    MockPQVerifier internal pqVerifier;
    MockERC20 internal weth;
    MockERC20 internal usdg;
    MockERC20 internal token;
    SafeSwap internal safeSwap;
    RecoveryEscapeHatch internal escapeHatch;
    HybridPQValidator internal validator;
    PolicyGuard internal guard;
    TestAccount internal account;
    bytes32 internal mlDsa65;

    function setUp() public virtual {
        vm.warp(START_TIME);
        (secondKey, secondKeyPk) = makeAddrAndKey("second-key");
        (pqSigner, pqKey) = makeAddrAndKey("pq-key");
        (attestor, attestorKey) = makeAddrAndKey("attestor");
        passkeyKey = uint256(keccak256("passkey")) % P256_N;
        (passkeyX, passkeyY) = _p256PublicKey(passkeyKey);

        entryPoint = new TestEntryPoint();
        registry = new VerifiedRegistry(registryOwner);
        algorithms = new AlgorithmRegistry(registryOwner);
        pqVerifier = new MockPQVerifier();
        weth = new MockERC20("Wrapped Native", "WNAT", 18);
        usdg = new MockERC20("Stable", "STB", 6);
        token = new MockERC20("Token", "TKN", 18);
        safeSwap = new SafeSwap(registry, address(weth), address(usdg), attestor, registryOwner);
        escapeHatch = new RecoveryEscapeHatch();
        validator = new HybridPQValidator(algorithms, registry, address(safeSwap));
        guard = new PolicyGuard(registry, address(safeSwap), address(escapeHatch));
        mlDsa65 = algorithms.ML_DSA_65();
        _registerAlgorithm(mlDsa65, address(pqVerifier));

        account = _deployAccount(passkeyX, passkeyY, secondKey, recovery);
        vm.deal(address(account), 100 ether);
        token.mint(address(account), 1_000 ether);
    }

    function _deployAccount(bytes32 x, bytes32 y, address secondKey_, address recovery_)
        internal
        returns (TestAccount acct)
    {
        acct = new TestAccount(address(entryPoint));
        TestAccount.ModuleInit[] memory modules = new TestAccount.ModuleInit[](3);
        modules[0] = TestAccount.ModuleInit(
            MODULE_TYPE_VALIDATOR, address(validator), _validatorInit(x, y, secondKey_, recovery_)
        );
        modules[1] = TestAccount.ModuleInit(MODULE_TYPE_EXECUTOR, address(escapeHatch), abi.encode(recovery_));
        modules[2] = TestAccount.ModuleInit(MODULE_TYPE_HOOK, address(guard), "");
        acct.initialize(modules);
    }

    function _validatorInit(bytes32 x, bytes32 y, address secondKey_, address recovery_)
        internal
        view
        returns (bytes memory)
    {
        return abi.encode(
            HybridPQValidator.InstallParams({
                passkeyX: x,
                passkeyY: y,
                pqAlgorithm: mlDsa65,
                pqCommitment: validator.commitmentOf(mlDsa65, _pqPublicKey(pqSigner)),
                secondKey: secondKey_,
                recovery: recovery_
            })
        );
    }

    function _registerAlgorithm(bytes32 algorithm, address verifier) internal {
        vm.prank(registryOwner);
        algorithms.scheduleUpdate(algorithm, verifier, true);
        vm.warp(block.timestamp + algorithms.UPDATE_DELAY());
        algorithms.applyUpdate(algorithm);
    }

    function _verifyInRegistry(VerifiedRegistry.Kind kind, address target) internal {
        vm.prank(registryOwner);
        registry.scheduleAddition(kind, target, "test");
        vm.warp(block.timestamp + registry.ADDITION_DELAY());
    }

    function _p256PublicKey(uint256 key) internal pure returns (bytes32 x, bytes32 y) {
        (uint256 px, uint256 py) = vm.publicKeyP256(key);
        return (bytes32(px), bytes32(py));
    }

    function _passkeyAssertion(bytes32 challenge) internal pure returns (bytes memory) {
        return _passkeyAssertionWith(uint256(keccak256("passkey")) % P256_N, challenge);
    }

    /// @dev Builds a WebAuthn assertion the way an authenticator would: user present and verified
    /// flags, client data JSON carrying the base64url challenge, P-256 over the standard message.
    function _passkeyAssertionWith(uint256 key, bytes32 challenge) internal pure returns (bytes memory) {
        bytes memory authenticatorData =
            abi.encodePacked(keccak256("wallet.example"), bytes1(0x05), bytes4(0x00000001));
        string memory clientDataJSON = string.concat(
            '{"type":"webauthn.get","challenge":"',
            Base64.encodeURL(abi.encodePacked(challenge)),
            '","origin":"https://wallet.example","crossOrigin":false}'
        );
        bytes32 message = sha256(abi.encodePacked(authenticatorData, sha256(bytes(clientDataJSON))));
        (bytes32 r, bytes32 s) = vm.signP256(key, message);
        if (uint256(s) > P256_N / 2) s = bytes32(P256_N - uint256(s));
        return abi.encode(r, s, uint256(23), uint256(1), authenticatorData, clientDataJSON);
    }

    function _ecdsa(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _pqPublicKey(address signer) internal pure returns (bytes memory) {
        return bytes.concat(abi.encodePacked(signer), new bytes(PQ_PUBLIC_KEY_LENGTH - 20));
    }

    function _pqSign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked(digest)));
        return bytes.concat(abi.encodePacked(r, s, v), new bytes(PQ_SIGNATURE_LENGTH - 65));
    }

    function _pqPrimary(uint256 key, address signer, bytes32 digest) internal pure returns (bytes memory) {
        return abi.encode(_pqPublicKey(signer), _pqSign(key, digest));
    }

    function _op(TestAccount acct, bytes memory callData)
        internal
        view
        returns (PackedUserOperation memory op)
    {
        uint192 key = uint192(uint160(address(validator))) << 32;
        op.sender = address(acct);
        op.nonce = entryPoint.getNonce(address(acct), key);
        op.callData = callData;
    }

    function _userOpDigest(PackedUserOperation memory op, uint48 validUntil) internal view returns (bytes32) {
        return validator.userOpDigest(op.sender, entryPoint.getUserOpHash(op), validUntil);
    }

    function _signClassical(
        PackedUserOperation memory op,
        uint48 validUntil,
        bool withPasskey,
        bool withSecondKey
    ) internal view {
        bytes32 digest = _userOpDigest(op, validUntil);
        op.signature = abi.encode(
            validUntil,
            withPasskey ? _passkeyAssertion(digest) : bytes(""),
            withSecondKey ? _ecdsa(secondKeyPk, digest) : bytes("")
        );
    }

    function _signQuantum(PackedUserOperation memory op, uint48 validUntil, bool withSecondKey)
        internal
        view
    {
        bytes32 digest = _userOpDigest(op, validUntil);
        op.signature = abi.encode(
            validUntil,
            _pqPrimary(pqKey, pqSigner, digest),
            withSecondKey ? _ecdsa(secondKeyPk, digest) : bytes("")
        );
    }

    function _submit(PackedUserOperation memory op) internal {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(bundler);
        entryPoint.handleOps(ops, payable(bundler));
    }

    function _expectFailedOp(string memory reason) internal {
        vm.expectRevert(abi.encodeWithSelector(TestEntryPoint.FailedOp.selector, 0, reason));
    }

    function _validUntil() internal view returns (uint48) {
        return uint48(block.timestamp + 1 hours);
    }

    /// @dev Signs with passkey and Second Key and submits.
    function _runOp(bytes memory callData) internal {
        PackedUserOperation memory op = _op(account, callData);
        _signClassical(op, _validUntil(), true, true);
        _submit(op);
    }

    function _runQuantumOp(bytes memory callData) internal {
        PackedUserOperation memory op = _op(account, callData);
        _signQuantum(op, _validUntil(), true);
        _submit(op);
    }

    function _mode(CallType callType, ExecType execType) internal pure returns (bytes32) {
        return Mode.unwrap(
            ERC7579Utils.encodeMode(
                callType, execType, ModeSelector.wrap(bytes4(0)), ModePayload.wrap(bytes22(0))
            )
        );
    }

    function _singleMode() internal pure returns (bytes32) {
        return _mode(ERC7579Utils.CALLTYPE_SINGLE, ERC7579Utils.EXECTYPE_DEFAULT);
    }

    function _batchMode() internal pure returns (bytes32) {
        return _mode(ERC7579Utils.CALLTYPE_BATCH, ERC7579Utils.EXECTYPE_DEFAULT);
    }

    function _execData(address target, uint256 value, bytes memory data)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodeCall(TestAccount.execute, (_singleMode(), abi.encodePacked(target, value, data)));
    }

    function _execBatchData(Execution[] memory executions) internal pure returns (bytes memory) {
        return abi.encodeCall(TestAccount.execute, (_batchMode(), abi.encode(executions)));
    }

    /// @dev Calls `execute` as the EntryPoint after validation, so policy tests skip signing cost.
    function _direct(address target, uint256 value, bytes memory data) internal {
        vm.prank(address(entryPoint));
        account.execute(_singleMode(), abi.encodePacked(target, value, data));
    }

    function _directBatch(Execution[] memory executions) internal {
        vm.prank(address(entryPoint));
        account.execute(_batchMode(), abi.encode(executions));
    }

    function _addPayee(address payee) internal {
        _direct(address(guard), 0, abi.encodeCall(PolicyGuard.scheduleAddressBookEntry, (payee)));
        vm.warp(block.timestamp + guard.LIST_DELAY());
    }

    function _addContract(address target) internal {
        _direct(address(guard), 0, abi.encodeCall(PolicyGuard.scheduleContract, (target)));
        vm.warp(block.timestamp + guard.LIST_DELAY());
    }
}
