// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {
    IERC7579Hook,
    IERC7579Module,
    IERC7579Execution,
    IERC7579ModuleConfig,
    Execution,
    MODULE_TYPE_HOOK,
    MODULE_TYPE_VALIDATOR,
    MODULE_TYPE_EXECUTOR
} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {
    ERC7579Utils,
    Mode,
    CallType,
    ExecType,
    ModeSelector
} from "@openzeppelin/contracts/account/utils/draft-ERC7579Utils.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IERC1155Receiver} from "@openzeppelin/contracts/token/ERC1155/IERC1155Receiver.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

import {VerifiedRegistry} from "../registry/VerifiedRegistry.sol";
import {CalldataReader} from "../libraries/CalldataReader.sol";
import {SafeSwap} from "../swap/SafeSwap.sol";

/// @title Policy guard
/// @notice ERC-7579 hook that decodes every execution of the account and refuses anything outside
/// the account's policy. Deny by default:
/// - delegatecall, unknown call types, unknown mode selectors and unknown account entry points are
///   refused;
/// - `approve` and `increaseAllowance` go only to SafeSwap or trusted contracts, never for the
///   maximum amount; approving zero is always allowed;
/// - `setApprovalForAll(operator, true)` needs the operator in the account's own operator list
///   (24 hour timelock) and, unless the account opted out of the registry, verified there too;
/// - ERC-20 transfers and native value go only to address-book entries older than 24 hours; strict
///   mode (the default) allows zero to anyone else, normal mode a small daily budget;
/// - `transferFrom` that moves the account's own tokens is refused;
/// - calls with unknown selectors go only to registry-verified or user-added contracts; SafeSwap
///   accepts only `swap`;
/// - per-asset daily outflow caps, measured by balance delta over the whole execution;
/// - module installs and uninstalls wait 48 hours.
/// Loosening a setting waits 24 hours; tightening, removals and revokes apply at once.
/// @dev The escape hatch executor is trusted: it enforces its own 72 hour timelock and fixed
/// destination, and must keep working even if the registry is gone.
contract PolicyGuard is IERC7579Hook {
    using CalldataReader for bytes;
    using EnumerableSet for EnumerableSet.AddressSet;

    struct Cap {
        uint128 limit;
        uint128 pendingLimit;
        uint48 pendingAt;
        bool enabled;
        bool pendingEnabled;
    }

    struct Allowance {
        uint128 current;
        uint128 pending;
        uint48 pendingAt;
    }

    struct Spend {
        uint64 day;
        uint192 amount;
    }

    struct AccountState {
        bool installed;
        bool normalMode;
        uint48 normalModeAt;
    }

    address public constant NATIVE = address(0);
    uint256 public constant LIST_DELAY = 24 hours;
    uint256 public constant MODULE_DELAY = 48 hours;
    uint256 public constant MODULE_WINDOW = 7 days;
    uint256 public constant MAX_CAPPED_ASSETS = 16;

    /// @dev Bounds a capped token's balance query, so a hostile or upgraded token cannot exhaust the
    /// gas of every execution while its cap removal waits out the delay.
    uint256 private constant BALANCE_QUERY_GAS = 100_000;

    bytes4 private constant APPROVE = IERC20.approve.selector;
    bytes4 private constant TRANSFER = IERC20.transfer.selector;
    bytes4 private constant TRANSFER_FROM = IERC20.transferFrom.selector;
    bytes4 private constant SET_APPROVAL_FOR_ALL = IERC721.setApprovalForAll.selector;
    bytes4 private constant INCREASE_ALLOWANCE = bytes4(keccak256("increaseAllowance(address,uint256)"));
    bytes4 private constant DECREASE_ALLOWANCE = bytes4(keccak256("decreaseAllowance(address,uint256)"));
    bytes4 private constant ALLOWANCE_APPROVE = bytes4(keccak256("approve(address,address,uint160,uint48)"));
    bytes4 private constant SAFE_TRANSFER_FROM =
        bytes4(keccak256("safeTransferFrom(address,address,uint256)"));
    bytes4 private constant SAFE_TRANSFER_FROM_DATA =
        bytes4(keccak256("safeTransferFrom(address,address,uint256,bytes)"));
    bytes4 private constant MULTI_TOKEN_TRANSFER =
        bytes4(keccak256("safeTransferFrom(address,address,uint256,uint256,bytes)"));
    bytes4 private constant MULTI_TOKEN_BATCH_TRANSFER =
        bytes4(keccak256("safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)"));

    VerifiedRegistry public immutable REGISTRY;
    address public immutable SAFE_SWAP;
    address public immutable ESCAPE_HATCH;

    mapping(address account => AccountState) private _state;
    mapping(address account => mapping(address payee => uint48 activeAt)) private _payeeAt;
    mapping(address account => mapping(address target => uint48 activeAt)) private _contractAt;
    mapping(address account => mapping(address operator => uint48 activeAt)) private _operatorAt;
    mapping(address account => mapping(bytes32 changeKey => uint48 activeAt)) private _moduleChangeAt;
    mapping(address account => mapping(address asset => Cap)) private _caps;
    mapping(address account => mapping(address asset => Allowance)) private _newRecipientLimits;
    mapping(address account => mapping(address asset => Spend)) private _capSpend;
    mapping(address account => mapping(address asset => Spend)) private _newRecipientSpend;
    mapping(address account => EnumerableSet.AddressSet) private _cappedAssets;

    event Installed(address indexed account);
    event Uninstalled(address indexed account);
    event AddressBookEntryScheduled(address indexed account, address indexed payee, uint48 activeAt);
    event AddressBookEntryRemoved(address indexed account, address indexed payee);
    event ContractScheduled(address indexed account, address indexed target, uint48 activeAt);
    event ContractRemoved(address indexed account, address indexed target);
    event OperatorScheduled(address indexed account, address indexed operator, uint48 activeAt);
    event OperatorRemoved(address indexed account, address indexed operator);
    event ModuleChangeScheduled(
        address indexed account, bool install, uint256 moduleTypeId, address indexed module, uint48 activeAt
    );
    event ModuleChangeCancelled(
        address indexed account, bool install, uint256 moduleTypeId, address indexed module
    );
    event DailyCapSet(
        address indexed account, address indexed asset, bool enabled, uint128 limit, uint48 activeAt
    );
    event NewRecipientLimitSet(
        address indexed account, address indexed asset, uint128 limit, uint48 activeAt
    );
    event NormalModeScheduled(address indexed account, uint48 activeAt);
    event StrictModeSet(address indexed account);

    error ZeroAddress();
    error AlreadyInstalled(address account);
    error NotInstalled(address account);
    error UnsupportedEntry(bytes4 selector);
    error UnsupportedMode(bytes32 mode);
    error MalformedCall();
    error DelegateCallRefused();
    error ExecutorNotAllowed(address executor);
    error SelfCallRefused();
    error ModuleInternalCallRefused(address module, bytes4 selector);
    error ValueToModuleRefused(address module);
    error ModuleChangeNotScheduled(bool install, uint256 moduleTypeId, address module);
    error ModuleChangeAlreadyScheduled();
    error ContractNotAllowed(address target);
    error SpenderNotAllowed(address spender);
    error UnlimitedApproval();
    error OperatorNotAllowed(address operator);
    error OwnTokensTransferFrom();
    error RecipientNotInAddressBook(address recipient);
    error NewRecipientLimitExceeded(address asset);
    error DailyCapExceeded(address asset);
    error AlreadyListed(address item);
    error NotListed(address item);
    error TooManyCappedAssets();
    error CapStillActive(address asset);
    error AlreadyNormalMode();

    modifier onlyInstalled() {
        if (!_state[msg.sender].installed) revert NotInstalled(msg.sender);
        _;
    }

    constructor(VerifiedRegistry registry, address safeSwap, address escapeHatch) {
        if (address(registry) == address(0) || safeSwap == address(0) || escapeHatch == address(0)) {
            revert ZeroAddress();
        }
        REGISTRY = registry;
        SAFE_SWAP = safeSwap;
        ESCAPE_HATCH = escapeHatch;
    }

    function onInstall(bytes calldata) external {
        if (_state[msg.sender].installed) revert AlreadyInstalled(msg.sender);
        _state[msg.sender].installed = true;
        emit Installed(msg.sender);
    }

    /// @notice Requires a live uninstall schedule even if the account did not route the uninstall
    /// through this hook first.
    function onUninstall(bytes calldata) external onlyInstalled {
        bytes32 key = _moduleChangeKey(false, MODULE_TYPE_HOOK, address(this));
        if (!_isLiveChange(_moduleChangeAt[msg.sender][key])) {
            revert ModuleChangeNotScheduled(false, MODULE_TYPE_HOOK, address(this));
        }
        delete _moduleChangeAt[msg.sender][key];
        delete _state[msg.sender];
        emit Uninstalled(msg.sender);
    }

    function isModuleType(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_HOOK;
    }

    function isInitialized(address account) external view returns (bool) {
        return _state[account].installed;
    }

    /// @inheritdoc IERC7579Hook
    function preCheck(address msgSender, uint256 msgValue, bytes calldata msgData)
        external
        returns (bytes memory hookData)
    {
        if (msgData.length < 4) revert UnsupportedEntry(bytes4(0));
        bytes4 selector = bytes4(msgData[0:4]);
        if (selector == IERC7579Execution.executeFromExecutor.selector) {
            if (msgSender != ESCAPE_HATCH) revert ExecutorNotAllowed(msgSender);
            return "";
        }
        if (!_state[msg.sender].installed) revert NotInstalled(msg.sender);
        if (selector == IERC7579Execution.execute.selector) return _checkExecute(msg.sender, msgData);
        if (selector == IERC7579ModuleConfig.installModule.selector) {
            _requireModuleChange(msg.sender, true, msgData);
            return "";
        }
        if (selector == IERC7579ModuleConfig.uninstallModule.selector) {
            _requireModuleChange(msg.sender, false, msgData);
            return "";
        }
        if (
            msgValue == 0
                && (selector == IERC721Receiver.onERC721Received.selector
                    || selector == IERC1155Receiver.onERC1155Received.selector
                    || selector == IERC1155Receiver.onERC1155BatchReceived.selector)
        ) return "";
        revert UnsupportedEntry(selector);
    }

    /// @inheritdoc IERC7579Hook
    function postCheck(bytes calldata hookData) external {
        if (hookData.length == 0) return;
        (address[] memory assets, uint256[] memory balancesBefore) =
            abi.decode(hookData, (address[], uint256[]));
        for (uint256 i = 0; i < assets.length; ++i) {
            uint256 balanceAfter = _balanceOf(assets[i], msg.sender);
            if (balanceAfter < balancesBefore[i]) {
                _consumeCap(msg.sender, assets[i], balancesBefore[i] - balanceAfter);
            }
        }
    }

    function scheduleAddressBookEntry(address payee) external onlyInstalled {
        emit AddressBookEntryScheduled(msg.sender, payee, _schedule(_payeeAt[msg.sender], payee));
    }

    function removeAddressBookEntry(address payee) external {
        _unlist(_payeeAt[msg.sender], payee);
        emit AddressBookEntryRemoved(msg.sender, payee);
    }

    function scheduleContract(address target) external onlyInstalled {
        emit ContractScheduled(msg.sender, target, _schedule(_contractAt[msg.sender], target));
    }

    function removeContract(address target) external {
        _unlist(_contractAt[msg.sender], target);
        emit ContractRemoved(msg.sender, target);
    }

    function scheduleOperator(address operator) external onlyInstalled {
        emit OperatorScheduled(msg.sender, operator, _schedule(_operatorAt[msg.sender], operator));
    }

    function removeOperator(address operator) external {
        _unlist(_operatorAt[msg.sender], operator);
        emit OperatorRemoved(msg.sender, operator);
    }

    function scheduleModuleChange(bool install, uint256 moduleTypeId, address module) external onlyInstalled {
        bytes32 key = _moduleChangeKey(install, moduleTypeId, module);
        uint48 existing = _moduleChangeAt[msg.sender][key];
        if (existing != 0 && block.timestamp <= existing + MODULE_WINDOW) {
            revert ModuleChangeAlreadyScheduled();
        }
        uint48 activeAt = uint48(block.timestamp + MODULE_DELAY);
        _moduleChangeAt[msg.sender][key] = activeAt;
        emit ModuleChangeScheduled(msg.sender, install, moduleTypeId, module, activeAt);
    }

    function cancelModuleChange(bool install, uint256 moduleTypeId, address module) external {
        delete _moduleChangeAt[msg.sender][_moduleChangeKey(install, moduleTypeId, module)];
        emit ModuleChangeCancelled(msg.sender, install, moduleTypeId, module);
    }

    /// @notice Sets the daily outflow cap for `asset` (`NATIVE` for the gas asset). A lower or new
    /// cap applies at once; a higher cap or removing the cap waits 24 hours.
    function setDailyCap(address asset, bool enabled, uint128 limit) external onlyInstalled {
        Cap storage cap = _caps[msg.sender][asset];
        _settleCap(cap);
        if (enabled && (!cap.enabled || limit <= cap.limit)) {
            EnumerableSet.AddressSet storage assets = _cappedAssets[msg.sender];
            if (!assets.contains(asset)) {
                if (assets.length() >= MAX_CAPPED_ASSETS) revert TooManyCappedAssets();
                assets.add(asset);
            }
            cap.enabled = true;
            cap.limit = limit;
            cap.pendingAt = 0;
            emit DailyCapSet(msg.sender, asset, true, limit, uint48(block.timestamp));
        } else {
            cap.pendingEnabled = enabled;
            cap.pendingLimit = limit;
            cap.pendingAt = uint48(block.timestamp + LIST_DELAY);
            emit DailyCapSet(msg.sender, asset, enabled, limit, cap.pendingAt);
        }
    }

    /// @notice Drops an asset whose cap removal has taken effect from the per-execution snapshot.
    function pruneCappedAsset(address asset) external {
        Cap storage cap = _caps[msg.sender][asset];
        _settleCap(cap);
        if (cap.enabled || cap.pendingAt != 0) revert CapStillActive(asset);
        _cappedAssets[msg.sender].remove(asset);
    }

    /// @notice Daily budget for transfers to addresses outside the address book in normal mode.
    function setNewRecipientLimit(address asset, uint128 limit) external onlyInstalled {
        Allowance storage allowance = _newRecipientLimits[msg.sender][asset];
        _settleAllowance(allowance);
        if (limit <= allowance.current) {
            allowance.current = limit;
            allowance.pendingAt = 0;
            emit NewRecipientLimitSet(msg.sender, asset, limit, uint48(block.timestamp));
        } else {
            allowance.pending = limit;
            allowance.pendingAt = uint48(block.timestamp + LIST_DELAY);
            emit NewRecipientLimitSet(msg.sender, asset, limit, allowance.pendingAt);
        }
    }

    function requestNormalMode() external onlyInstalled {
        if (_isNormalMode(msg.sender)) revert AlreadyNormalMode();
        uint48 activeAt = uint48(block.timestamp + LIST_DELAY);
        _state[msg.sender].normalModeAt = activeAt;
        emit NormalModeScheduled(msg.sender, activeAt);
    }

    function useStrictMode() external onlyInstalled {
        AccountState storage s = _state[msg.sender];
        s.normalMode = false;
        s.normalModeAt = 0;
        emit StrictModeSet(msg.sender);
    }

    function isPayee(address account, address payee) external view returns (bool) {
        return _isActive(_payeeAt[account][payee]);
    }

    function payeeActiveAt(address account, address payee) external view returns (uint48) {
        return _payeeAt[account][payee];
    }

    function contractActiveAt(address account, address target) external view returns (uint48) {
        return _contractAt[account][target];
    }

    function operatorActiveAt(address account, address operator) external view returns (uint48) {
        return _operatorAt[account][operator];
    }

    function moduleChangeActiveAt(address account, bool install, uint256 moduleTypeId, address module)
        external
        view
        returns (uint48)
    {
        return _moduleChangeAt[account][_moduleChangeKey(install, moduleTypeId, module)];
    }

    function isTrustedContract(address account, address target) external view returns (bool) {
        return _isTrustedContract(account, target);
    }

    function isNormalMode(address account) external view returns (bool) {
        return _isNormalMode(account);
    }

    /// @return enabled Whether a cap is in force now.
    /// @return limit The cap in token units.
    /// @return spentToday Outflow already counted in the current UTC day.
    function dailyCapOf(address account, address asset)
        external
        view
        returns (bool enabled, uint256 limit, uint256 spentToday)
    {
        (enabled, limit) = _effectiveCap(_caps[account][asset]);
        spentToday = _spentToday(_capSpend[account][asset]);
    }

    function newRecipientLimitOf(address account, address asset)
        external
        view
        returns (uint256 limit, uint256 spentToday)
    {
        limit = _effectiveAllowance(_newRecipientLimits[account][asset]);
        spentToday = _spentToday(_newRecipientSpend[account][asset]);
    }

    function cappedAssets(address account) external view returns (address[] memory) {
        return _cappedAssets[account].values();
    }

    function _checkExecute(address account, bytes calldata msgData) private returns (bytes memory) {
        if (msgData.length < 36) revert MalformedCall();
        bytes32 mode = bytes32(msgData[4:36]);
        (bool ok, bytes calldata executionCalldata) = CalldataReader.bytesAt(msgData[4:], 1);
        if (!ok) revert MalformedCall();

        (CallType callType, ExecType execType, ModeSelector modeSelector,) =
            ERC7579Utils.decodeMode(Mode.wrap(mode));
        if (
            !(modeSelector == ModeSelector.wrap(bytes4(0)))
                || !(execType == ERC7579Utils.EXECTYPE_DEFAULT || execType == ERC7579Utils.EXECTYPE_TRY)
        ) revert UnsupportedMode(mode);

        if (callType == ERC7579Utils.CALLTYPE_SINGLE) {
            (address target, uint256 value, bytes calldata callData) =
                ERC7579Utils.decodeSingle(executionCalldata);
            _checkCall(account, target, value, callData);
        } else if (callType == ERC7579Utils.CALLTYPE_BATCH) {
            Execution[] calldata batch = ERC7579Utils.decodeBatch(executionCalldata);
            for (uint256 i = 0; i < batch.length; ++i) {
                _checkCall(account, batch[i].target, batch[i].value, batch[i].callData);
            }
        } else if (callType == ERC7579Utils.CALLTYPE_DELEGATECALL) {
            revert DelegateCallRefused();
        } else {
            revert UnsupportedMode(mode);
        }
        return _snapshot(account);
    }

    /// @dev Standard ERC-7579 execution helpers treat a zero target as the account itself, so a zero
    /// target gets the self-call rules.
    function _checkCall(address account, address target, uint256 value, bytes calldata data) private {
        if (target == account || target == address(0)) {
            _checkSelfCall(account, value, data);
            return;
        }
        if (
            target == address(this) || target == address(REGISTRY) || target == ESCAPE_HATCH
                || _isInstalledModule(account, target)
        ) {
            if (value != 0) revert ValueToModuleRefused(target);
            _refuseModuleInternals(target, data);
            return;
        }
        if (target == SAFE_SWAP) {
            if (data.length < 4 || bytes4(data[0:4]) != SafeSwap.swap.selector) {
                revert ContractNotAllowed(target);
            }
            return;
        }
        if (data.length >= 4 && _checkTokenCall(account, target, bytes4(data[0:4]), data)) {
            _checkNativeOut(account, target, value);
            return;
        }
        if (data.length != 0 && !_isTrustedContract(account, target)) revert ContractNotAllowed(target);
        _checkNativeOut(account, target, value);
    }

    /// @dev The only calls an account may make to itself are module changes, which the nested hook
    /// call checks again when the account routes them through this hook.
    function _checkSelfCall(address account, uint256 value, bytes calldata data) private view {
        if (value != 0 || data.length < 4) revert SelfCallRefused();
        bytes4 selector = bytes4(data[0:4]);
        if (selector == IERC7579ModuleConfig.installModule.selector) {
            _requireModuleChange(account, true, data);
        } else if (selector == IERC7579ModuleConfig.uninstallModule.selector) {
            _requireModuleChange(account, false, data);
        } else {
            revert SelfCallRefused();
        }
    }

    /// @dev Lifecycle and hook entry points must only be reached through the account's own module
    /// management; calling them directly could desynchronise a module from the account.
    function _refuseModuleInternals(address target, bytes calldata data) private pure {
        if (data.length < 4) return;
        bytes4 selector = bytes4(data[0:4]);
        if (
            selector == IERC7579Module.onInstall.selector || selector == IERC7579Module.onUninstall.selector
                || selector == IERC7579Hook.preCheck.selector || selector == IERC7579Hook.postCheck.selector
        ) revert ModuleInternalCallRefused(target, selector);
    }

    /// @return handled True when `selector` is a token-standard function this hook polices; the call
    /// reverts here if the policy refuses it.
    function _checkTokenCall(address account, address target, bytes4 selector, bytes calldata data)
        private
        returns (bool handled)
    {
        if (selector == APPROVE) {
            address spender = _addressArg(data, 0);
            uint256 amount = _wordArg(data, 1);
            if (spender == address(0) || (amount == 0 && !_isNft(target))) return true;
            if (amount == type(uint256).max) revert UnlimitedApproval();
            _requireTrustedSpender(account, spender);
            return true;
        }
        if (selector == INCREASE_ALLOWANCE) {
            uint256 added = _wordArg(data, 1);
            address spender = _addressArg(data, 0);
            if (added == 0) return true;
            if (added == type(uint256).max) revert UnlimitedApproval();
            _requireTrustedSpender(account, spender);
            return true;
        }
        if (selector == DECREASE_ALLOWANCE) return true;
        if (selector == ALLOWANCE_APPROVE) {
            address spender = _addressArg(data, 1);
            uint256 amount = _wordArg(data, 2);
            if (amount == 0) return true;
            if (amount >= type(uint160).max) revert UnlimitedApproval();
            _requireTrustedSpender(account, spender);
            return true;
        }
        if (selector == SET_APPROVAL_FOR_ALL) {
            address operator = _addressArg(data, 0);
            if (_wordArg(data, 1) != 0) _requireOperator(account, operator);
            return true;
        }
        if (selector == TRANSFER) {
            _checkPayout(account, target, _addressArg(data, 0), _wordArg(data, 1));
            return true;
        }
        if (selector == TRANSFER_FROM) {
            if (_addressArg(data, 0) == account) revert OwnTokensTransferFrom();
            return true;
        }
        if (
            selector == SAFE_TRANSFER_FROM || selector == SAFE_TRANSFER_FROM_DATA
                || selector == MULTI_TOKEN_BATCH_TRANSFER
        ) {
            if (_addressArg(data, 0) == account) _requirePayee(account, _addressArg(data, 1));
            return true;
        }
        if (selector == MULTI_TOKEN_TRANSFER) {
            if (_addressArg(data, 0) == account && _wordArg(data, 3) != 0) {
                _requirePayee(account, _addressArg(data, 1));
            }
            return true;
        }
        return false;
    }

    function _checkNativeOut(address account, address recipient, uint256 value) private {
        if (value != 0) _checkPayout(account, NATIVE, recipient, value);
    }

    function _checkPayout(address account, address asset, address recipient, uint256 amount) private {
        if (amount == 0 || _isActive(_payeeAt[account][recipient])) return;
        if (!_isNormalMode(account)) revert RecipientNotInAddressBook(recipient);
        uint256 limit = _effectiveAllowance(_newRecipientLimits[account][asset]);
        if (!_spend(_newRecipientSpend[account][asset], amount, limit)) {
            revert NewRecipientLimitExceeded(asset);
        }
    }

    function _requirePayee(address account, address recipient) private view {
        if (!_isActive(_payeeAt[account][recipient])) revert RecipientNotInAddressBook(recipient);
    }

    function _requireTrustedSpender(address account, address spender) private view {
        if (!_isTrustedContract(account, spender)) revert SpenderNotAllowed(spender);
    }

    function _requireOperator(address account, address operator) private view {
        bool userApproved = _isActive(_operatorAt[account][operator]);
        bool registryOk = _registryOptedOut(account)
            || _registryCall(
                abi.encodeCall(VerifiedRegistry.isVerified, (VerifiedRegistry.Kind.OPERATOR, operator))
            );
        if (!userApproved || !registryOk) revert OperatorNotAllowed(operator);
    }

    function _requireModuleChange(address account, bool install, bytes calldata callData) private view {
        uint256 moduleTypeId = _wordArg(callData, 0);
        address module = _addressArg(callData, 1);
        if (!_isLiveChange(_moduleChangeAt[account][_moduleChangeKey(install, moduleTypeId, module)])) {
            revert ModuleChangeNotScheduled(install, moduleTypeId, module);
        }
    }

    function _isTrustedContract(address account, address target) private view returns (bool) {
        return target == SAFE_SWAP || _isActive(_contractAt[account][target])
            || _registryCall(
            abi.encodeCall(VerifiedRegistry.isVerifiedFor, (account, VerifiedRegistry.Kind.CONTRACT, target))
        );
    }

    /// @dev A registry that cannot answer counts as "not opted out", so the caller then also needs a
    /// registry verification, which fails too: fail closed.
    function _registryOptedOut(address account) private view returns (bool) {
        (bool ok, bytes memory ret) =
            address(REGISTRY).staticcall(abi.encodeCall(VerifiedRegistry.isOptedIn, (account)));
        return ok && ret.length == 32 && uint256(bytes32(ret)) == 0;
    }

    function _registryCall(bytes memory callData) private view returns (bool) {
        return _boolCall(address(REGISTRY), callData);
    }

    function _isInstalledModule(address account, address target) private view returns (bool) {
        return _boolCall(
            account,
            abi.encodeCall(IERC7579ModuleConfig.isModuleInstalled, (MODULE_TYPE_VALIDATOR, target, ""))
        )
            || _boolCall(
            account,
            abi.encodeCall(IERC7579ModuleConfig.isModuleInstalled, (MODULE_TYPE_EXECUTOR, target, ""))
        );
    }

    /// @dev ERC-721 shares `approve(address,uint256)` with ERC-20, where a zero second argument is a
    /// token id, not a revoke. The gas cap keeps a hostile token from burning the execution's gas.
    function _isNft(address token) private view returns (bool) {
        (bool ok, bytes memory ret) = token.staticcall{gas: 30_000}(
            abi.encodeCall(IERC165.supportsInterface, (type(IERC721).interfaceId))
        );
        return ok && ret.length == 32 && uint256(bytes32(ret)) == 1;
    }

    function _boolCall(address target, bytes memory callData) private view returns (bool) {
        (bool ok, bytes memory ret) = target.staticcall(callData);
        return ok && ret.length == 32 && uint256(bytes32(ret)) == 1;
    }

    function _snapshot(address account) private view returns (bytes memory) {
        address[] memory assets = _cappedAssets[account].values();
        if (assets.length == 0) return "";
        uint256[] memory balances = new uint256[](assets.length);
        for (uint256 i = 0; i < assets.length; ++i) {
            balances[i] = _balanceOf(assets[i], account);
        }
        return abi.encode(assets, balances);
    }

    function _balanceOf(address asset, address account) private view returns (uint256) {
        if (asset == NATIVE) return account.balance;
        (bool ok, bytes memory ret) =
            asset.staticcall{gas: BALANCE_QUERY_GAS}(abi.encodeCall(IERC20.balanceOf, (account)));
        return ok && ret.length >= 32 ? uint256(bytes32(ret)) : 0;
    }

    function _consumeCap(address account, address asset, uint256 amount) private {
        (bool enabled, uint256 limit) = _effectiveCap(_caps[account][asset]);
        if (enabled && !_spend(_capSpend[account][asset], amount, limit)) revert DailyCapExceeded(asset);
    }

    function _spend(Spend storage spend, uint256 amount, uint256 limit) private returns (bool) {
        uint256 spent = _spentToday(spend);
        if (amount > limit || spent > limit - amount) return false;
        spend.day = uint64(block.timestamp / 1 days);
        spend.amount = uint192(spent + amount);
        return true;
    }

    function _spentToday(Spend storage spend) private view returns (uint256) {
        return spend.day == block.timestamp / 1 days ? spend.amount : 0;
    }

    function _settleCap(Cap storage cap) private {
        if (cap.pendingAt != 0 && block.timestamp >= cap.pendingAt) {
            cap.enabled = cap.pendingEnabled;
            cap.limit = cap.pendingLimit;
            cap.pendingAt = 0;
        }
    }

    function _effectiveCap(Cap storage cap) private view returns (bool enabled, uint256 limit) {
        if (cap.pendingAt != 0 && block.timestamp >= cap.pendingAt) {
            return (cap.pendingEnabled, cap.pendingLimit);
        }
        return (cap.enabled, cap.limit);
    }

    function _settleAllowance(Allowance storage allowance) private {
        if (allowance.pendingAt != 0 && block.timestamp >= allowance.pendingAt) {
            allowance.current = allowance.pending;
            allowance.pendingAt = 0;
        }
    }

    function _effectiveAllowance(Allowance storage allowance) private view returns (uint256) {
        if (allowance.pendingAt != 0 && block.timestamp >= allowance.pendingAt) return allowance.pending;
        return allowance.current;
    }

    function _isNormalMode(address account) private view returns (bool) {
        AccountState storage s = _state[account];
        return s.normalMode || (s.normalModeAt != 0 && block.timestamp >= s.normalModeAt);
    }

    function _schedule(mapping(address => uint48) storage list, address item)
        private
        returns (uint48 activeAt)
    {
        if (item == address(0)) revert ZeroAddress();
        if (list[item] != 0) revert AlreadyListed(item);
        activeAt = uint48(block.timestamp + LIST_DELAY);
        list[item] = activeAt;
    }

    function _unlist(mapping(address => uint48) storage list, address item) private {
        if (list[item] == 0) revert NotListed(item);
        delete list[item];
    }

    function _isActive(uint48 activeAt) private view returns (bool) {
        return activeAt != 0 && block.timestamp >= activeAt;
    }

    function _isLiveChange(uint48 activeAt) private view returns (bool) {
        return activeAt != 0 && block.timestamp >= activeAt && block.timestamp <= activeAt + MODULE_WINDOW;
    }

    function _moduleChangeKey(bool install, uint256 moduleTypeId, address module)
        private
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(install, moduleTypeId, module));
    }

    /// @dev Arguments start after the 4-byte selector.
    function _wordArg(bytes calldata data, uint256 index) private pure returns (uint256) {
        (bool ok, bytes32 value) = CalldataReader.word(data[4:], index);
        if (!ok) revert MalformedCall();
        return uint256(value);
    }

    function _addressArg(bytes calldata data, uint256 index) private pure returns (address) {
        (bool ok, address value) = CalldataReader.addressAt(data[4:], index);
        if (!ok) revert MalformedCall();
        return value;
    }
}
