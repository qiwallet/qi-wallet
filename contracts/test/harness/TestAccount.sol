// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {IAccount, PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {
    IERC7579Execution,
    IERC7579AccountConfig,
    IERC7579ModuleConfig,
    IERC7579Module,
    IERC7579Validator,
    IERC7579Hook,
    MODULE_TYPE_VALIDATOR,
    MODULE_TYPE_EXECUTOR,
    MODULE_TYPE_HOOK
} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {
    ERC7579Utils,
    Mode,
    CallType,
    ExecType
} from "@openzeppelin/contracts/account/utils/draft-ERC7579Utils.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @notice Minimal ERC-4337 and ERC-7579 account for exercising the modules end to end before the
/// production framework is chosen. It routes validation by the validator address in the nonce key,
/// wraps execution and module management in the hook (pre and post checks), runs executor calls,
/// and bubbles module lifecycle reverts. It is not a production account.
contract TestAccount is
    IAccount,
    IERC1271,
    IERC7579Execution,
    IERC7579AccountConfig,
    IERC7579ModuleConfig,
    IERC721Receiver,
    IERC1155Receiver
{
    struct ModuleInit {
        uint256 moduleTypeId;
        address module;
        bytes data;
    }

    address public immutable entryPoint;
    address public hook;
    bool private _initialized;
    mapping(address module => bool) private _validators;
    mapping(address module => bool) private _executors;

    error Unauthorized(address caller);
    error AlreadyInitialized();

    modifier onlyEntryPoint() {
        if (msg.sender != entryPoint) revert Unauthorized(msg.sender);
        _;
    }

    modifier onlyEntryPointOrSelf() {
        if (msg.sender != entryPoint && msg.sender != address(this)) revert Unauthorized(msg.sender);
        _;
    }

    modifier onlyExecutor() {
        if (!_executors[msg.sender]) revert Unauthorized(msg.sender);
        _;
    }

    modifier withHook() {
        address hook_ = hook;
        bytes memory hookData;
        if (hook_ != address(0)) hookData = IERC7579Hook(hook_).preCheck(msg.sender, msg.value, msg.data);
        _;
        if (hook_ != address(0)) IERC7579Hook(hook_).postCheck(hookData);
    }

    constructor(address entryPoint_) {
        entryPoint = entryPoint_;
    }

    receive() external payable {}

    /// @notice One-time setup, as a factory would do at deployment; no hook runs yet.
    function initialize(ModuleInit[] calldata modules) external {
        if (_initialized) revert AlreadyInitialized();
        _initialized = true;
        for (uint256 i = 0; i < modules.length; ++i) {
            _installModule(modules[i].moduleTypeId, modules[i].module, modules[i].data);
        }
    }

    /// @dev The test EntryPoint does no gas accounting and always passes zero missing funds.
    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, uint256)
        external
        onlyEntryPoint
        returns (uint256 validationData)
    {
        address validator = address(bytes20(bytes32(userOp.nonce)));
        validationData = _validators[validator]
            ? IERC7579Validator(validator).validateUserOp(userOp, userOpHash)
            : uint256(1);
    }

    /// @notice The first 20 bytes of `signature` select the validator.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        if (signature.length < 20) return bytes4(0xffffffff);
        address validator = address(bytes20(signature[0:20]));
        if (!_validators[validator]) return bytes4(0xffffffff);
        return IERC7579Validator(validator).isValidSignatureWithSender(msg.sender, hash, signature[20:]);
    }

    function execute(bytes32 mode, bytes calldata executionCalldata)
        external
        payable
        onlyEntryPointOrSelf
        withHook
    {
        _execute(Mode.wrap(mode), executionCalldata);
    }

    function executeFromExecutor(bytes32 mode, bytes calldata executionCalldata)
        external
        payable
        onlyExecutor
        withHook
        returns (bytes[] memory)
    {
        return _execute(Mode.wrap(mode), executionCalldata);
    }

    function installModule(uint256 moduleTypeId, address module, bytes calldata initData)
        external
        onlyEntryPointOrSelf
    {
        _installModuleHooked(moduleTypeId, module, initData);
    }

    function uninstallModule(uint256 moduleTypeId, address module, bytes calldata deInitData)
        external
        onlyEntryPointOrSelf
    {
        _uninstallModuleHooked(moduleTypeId, module, deInitData);
    }

    function _uninstallModuleHooked(uint256 moduleTypeId, address module, bytes calldata deInitData)
        private
        withHook
    {
        if (moduleTypeId == MODULE_TYPE_VALIDATOR && _validators[module]) {
            delete _validators[module];
        } else if (moduleTypeId == MODULE_TYPE_EXECUTOR && _executors[module]) {
            delete _executors[module];
        } else if (moduleTypeId == MODULE_TYPE_HOOK && hook == module && module != address(0)) {
            delete hook;
        } else {
            revert ERC7579Utils.ERC7579UninstalledModule(moduleTypeId, module);
        }
        IERC7579Module(module).onUninstall(deInitData);
        emit ModuleUninstalled(moduleTypeId, module);
    }

    function isModuleInstalled(uint256 moduleTypeId, address module, bytes calldata)
        external
        view
        returns (bool)
    {
        if (moduleTypeId == MODULE_TYPE_VALIDATOR) return _validators[module];
        if (moduleTypeId == MODULE_TYPE_EXECUTOR) return _executors[module];
        if (moduleTypeId == MODULE_TYPE_HOOK) return module != address(0) && hook == module;
        return false;
    }

    function accountId() external pure returns (string memory) {
        return "test.harness.account.v1";
    }

    function supportsExecutionMode(bytes32 encodedMode) external pure returns (bool) {
        (CallType callType, ExecType execType,,) = ERC7579Utils.decodeMode(Mode.wrap(encodedMode));
        bool knownCall = callType == ERC7579Utils.CALLTYPE_SINGLE || callType == ERC7579Utils.CALLTYPE_BATCH
            || callType == ERC7579Utils.CALLTYPE_DELEGATECALL;
        bool knownExec = execType == ERC7579Utils.EXECTYPE_DEFAULT || execType == ERC7579Utils.EXECTYPE_TRY;
        return knownCall && knownExec;
    }

    function supportsModule(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_VALIDATOR || moduleTypeId == MODULE_TYPE_EXECUTOR
            || moduleTypeId == MODULE_TYPE_HOOK;
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }

    function onERC1155Received(address, address, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return IERC1155Receiver.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return IERC1155Receiver.onERC1155BatchReceived.selector;
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IERC1155Receiver).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

    function _execute(Mode mode, bytes calldata executionCalldata) private returns (bytes[] memory) {
        (CallType callType, ExecType execType,,) = ERC7579Utils.decodeMode(mode);
        if (callType == ERC7579Utils.CALLTYPE_SINGLE) {
            return ERC7579Utils.execSingle(executionCalldata, execType);
        }
        if (callType == ERC7579Utils.CALLTYPE_BATCH) {
            return ERC7579Utils.execBatch(executionCalldata, execType);
        }
        if (callType == ERC7579Utils.CALLTYPE_DELEGATECALL) {
            return ERC7579Utils.execDelegateCall(executionCalldata, execType);
        }
        revert ERC7579Utils.ERC7579UnsupportedCallType(callType);
    }

    function _installModuleHooked(uint256 moduleTypeId, address module, bytes calldata initData)
        private
        withHook
    {
        _installModule(moduleTypeId, module, initData);
    }

    function _installModule(uint256 moduleTypeId, address module, bytes memory initData) private {
        if (!IERC7579Module(module).isModuleType(moduleTypeId)) {
            revert ERC7579Utils.ERC7579MismatchedModuleTypeId(moduleTypeId, module);
        }
        if (moduleTypeId == MODULE_TYPE_VALIDATOR && !_validators[module]) {
            _validators[module] = true;
        } else if (moduleTypeId == MODULE_TYPE_EXECUTOR && !_executors[module]) {
            _executors[module] = true;
        } else if (moduleTypeId == MODULE_TYPE_HOOK && hook == address(0)) {
            hook = module;
        } else {
            revert ERC7579Utils.ERC7579AlreadyInstalledModule(moduleTypeId, module);
        }
        IERC7579Module(module).onInstall(initData);
        emit ModuleInstalled(moduleTypeId, module);
    }
}
