// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {
    IERC7579Module,
    IERC7579Execution,
    Execution,
    MODULE_TYPE_EXECUTOR
} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {
    ERC7579Utils,
    Mode,
    ModeSelector,
    ModePayload
} from "@openzeppelin/contracts/account/utils/draft-ERC7579Utils.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";

/// @title Recovery escape hatch
/// @notice ERC-7579 executor that moves every listed asset to the account's recovery address. The
/// account requests it; after 72 hours anyone may execute it, with no Second Key, registry or other
/// service involved. The account can cancel during the timelock. Every step emits an event so all
/// devices can warn the owner.
/// @dev The destination is fixed when the escape is requested. Changing the recovery address waits
/// 72 hours as well, so redirecting funds always takes at least two full public timelocks.
contract RecoveryEscapeHatch is IERC7579Module {
    enum AssetKind {
        NATIVE,
        ERC20,
        ERC721,
        ERC1155
    }

    struct Asset {
        AssetKind kind;
        address token;
        uint256 id;
    }

    struct Escape {
        bytes32 assetsHash;
        address to;
        uint48 executableAt;
    }

    struct RecoveryChange {
        address newRecovery;
        uint48 activeAt;
    }

    uint256 public constant ESCAPE_DELAY = 72 hours;
    uint256 public constant RECOVERY_CHANGE_DELAY = 72 hours;
    uint256 public constant MAX_ASSETS = 64;

    /// @dev Bounds a hostile token's balance query so it cannot exhaust the escape's gas.
    uint256 private constant BALANCE_QUERY_GAS = 100_000;

    mapping(address account => address recovery) private _recovery;
    mapping(address account => Escape) private _escapes;
    mapping(address account => RecoveryChange) private _recoveryChanges;
    mapping(address account => uint48 uninstalledAt) private _uninstalledAt;

    event Installed(address indexed account, address recovery);
    event Uninstalled(address indexed account);
    event EscapeRequested(address indexed account, address indexed to, uint48 executableAt, Asset[] assets);
    event EscapeCancelled(address indexed account);
    event EscapeExecuted(address indexed account, address indexed to, uint256 transfers);
    event RecoveryChangeRequested(address indexed account, address indexed newRecovery, uint48 activeAt);
    event RecoveryChangeCancelled(address indexed account);
    event RecoveryChanged(address indexed account, address indexed newRecovery);

    error ZeroAddress();
    error AlreadyInstalled(address account);
    error NotInstalled(address account);
    error EscapePending(address account);
    error NoEscape(address account);
    error EscapeNotReady(uint48 executableAt);
    error AssetsMismatch();
    error InvalidAssetCount(uint256 count);
    error RecoveryChangePending(address account);
    error NoRecoveryChange(address account);
    error RecoveryChangeNotReady(uint48 activeAt);
    error ReinstallTooSoon(uint48 readyAt);

    modifier onlyInstalled() {
        if (_recovery[msg.sender] == address(0)) revert NotInstalled(msg.sender);
        _;
    }

    /// @param data `abi.encode(address recovery)`.
    /// @dev After an uninstall, reinstalling waits the recovery change delay, so a reinstall cannot
    /// redirect the escape destination faster than `requestRecoveryChange`.
    function onInstall(bytes calldata data) external {
        if (_recovery[msg.sender] != address(0)) revert AlreadyInstalled(msg.sender);
        uint48 uninstalledAt = _uninstalledAt[msg.sender];
        if (uninstalledAt != 0 && block.timestamp < uninstalledAt + RECOVERY_CHANGE_DELAY) {
            revert ReinstallTooSoon(uint48(uninstalledAt + RECOVERY_CHANGE_DELAY));
        }
        address recovery = abi.decode(data, (address));
        if (recovery == address(0)) revert ZeroAddress();
        _recovery[msg.sender] = recovery;
        emit Installed(msg.sender, recovery);
    }

    /// @notice Refuses while an escape is pending, so a requested escape cannot be removed from under
    /// the owner by uninstalling the module.
    function onUninstall(bytes calldata) external onlyInstalled {
        if (_escapes[msg.sender].executableAt != 0) revert EscapePending(msg.sender);
        delete _recovery[msg.sender];
        delete _recoveryChanges[msg.sender];
        _uninstalledAt[msg.sender] = uint48(block.timestamp);
        emit Uninstalled(msg.sender);
    }

    function isModuleType(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_EXECUTOR;
    }

    function isInitialized(address account) external view returns (bool) {
        return _recovery[account] != address(0);
    }

    /// @notice Requests moving `assets` to the current recovery address after the escape delay.
    /// A new request replaces a pending one and restarts the delay.
    function requestEscape(Asset[] calldata assets) external onlyInstalled {
        if (assets.length == 0 || assets.length > MAX_ASSETS) revert InvalidAssetCount(assets.length);
        address to = _recovery[msg.sender];
        uint48 executableAt = uint48(block.timestamp + ESCAPE_DELAY);
        _escapes[msg.sender] =
            Escape({assetsHash: keccak256(abi.encode(assets)), to: to, executableAt: executableAt});
        emit EscapeRequested(msg.sender, to, executableAt, assets);
    }

    function cancelEscape() external {
        if (_escapes[msg.sender].executableAt == 0) revert NoEscape(msg.sender);
        delete _escapes[msg.sender];
        emit EscapeCancelled(msg.sender);
    }

    /// @notice Executes a matured escape. Anyone may call it. Each transfer runs in try mode so one
    /// failing token cannot block the others.
    /// @param assets The exact list given to `requestEscape`.
    function executeEscape(address account, Asset[] calldata assets) external {
        Escape memory escape = _escapes[account];
        if (escape.executableAt == 0) revert NoEscape(account);
        if (block.timestamp < escape.executableAt) revert EscapeNotReady(escape.executableAt);
        if (keccak256(abi.encode(assets)) != escape.assetsHash) revert AssetsMismatch();
        delete _escapes[account];

        Execution[] memory batch = _buildTransfers(account, escape.to, assets);
        if (batch.length != 0) {
            IERC7579Execution(account)
                .executeFromExecutor(
                    Mode.unwrap(
                        ERC7579Utils.encodeMode(
                            ERC7579Utils.CALLTYPE_BATCH,
                            ERC7579Utils.EXECTYPE_TRY,
                            ModeSelector.wrap(bytes4(0)),
                            ModePayload.wrap(bytes22(0))
                        )
                    ),
                    ERC7579Utils.encodeBatch(batch)
                );
        }
        emit EscapeExecuted(account, escape.to, batch.length);
    }

    function requestRecoveryChange(address newRecovery) external onlyInstalled {
        if (newRecovery == address(0)) revert ZeroAddress();
        if (_recoveryChanges[msg.sender].activeAt != 0) revert RecoveryChangePending(msg.sender);
        uint48 activeAt = uint48(block.timestamp + RECOVERY_CHANGE_DELAY);
        _recoveryChanges[msg.sender] = RecoveryChange({newRecovery: newRecovery, activeAt: activeAt});
        emit RecoveryChangeRequested(msg.sender, newRecovery, activeAt);
    }

    function cancelRecoveryChange() external {
        if (_recoveryChanges[msg.sender].activeAt == 0) revert NoRecoveryChange(msg.sender);
        delete _recoveryChanges[msg.sender];
        emit RecoveryChangeCancelled(msg.sender);
    }

    /// @notice Applies a matured recovery address change. Anyone may call it.
    function applyRecoveryChange(address account) external {
        RecoveryChange memory change = _recoveryChanges[account];
        if (change.activeAt == 0) revert NoRecoveryChange(account);
        if (block.timestamp < change.activeAt) revert RecoveryChangeNotReady(change.activeAt);
        _recovery[account] = change.newRecovery;
        delete _recoveryChanges[account];
        emit RecoveryChanged(account, change.newRecovery);
    }

    function recoveryOf(address account) external view returns (address) {
        return _recovery[account];
    }

    function escapeOf(address account) external view returns (Escape memory) {
        return _escapes[account];
    }

    function recoveryChangeOf(address account) external view returns (RecoveryChange memory) {
        return _recoveryChanges[account];
    }

    function _buildTransfers(address account, address to, Asset[] calldata assets)
        private
        view
        returns (Execution[] memory batch)
    {
        Execution[] memory all = new Execution[](assets.length);
        uint256 count;
        for (uint256 i = 0; i < assets.length; ++i) {
            Asset calldata asset = assets[i];
            if (asset.kind == AssetKind.NATIVE) {
                uint256 balance = account.balance;
                if (balance != 0) all[count++] = Execution(to, balance, "");
            } else if (asset.kind == AssetKind.ERC20) {
                uint256 balance = _balance(asset.token, abi.encodeCall(IERC20.balanceOf, (account)));
                if (balance != 0) {
                    all[count++] = Execution(asset.token, 0, abi.encodeCall(IERC20.transfer, (to, balance)));
                }
            } else if (asset.kind == AssetKind.ERC721) {
                all[count++] =
                    Execution(asset.token, 0, abi.encodeCall(IERC721.transferFrom, (account, to, asset.id)));
            } else {
                uint256 balance =
                    _balance(asset.token, abi.encodeCall(IERC1155.balanceOf, (account, asset.id)));
                if (balance != 0) {
                    all[count++] = Execution(
                        asset.token,
                        0,
                        abi.encodeCall(IERC1155.safeTransferFrom, (account, to, asset.id, balance, ""))
                    );
                }
            }
        }
        batch = new Execution[](count);
        for (uint256 i = 0; i < count; ++i) {
            batch[i] = all[i];
        }
    }

    function _balance(address token, bytes memory query) private view returns (uint256) {
        (bool ok, bytes memory ret) = token.staticcall{gas: BALANCE_QUERY_GAS}(query);
        return ok && ret.length >= 32 ? uint256(bytes32(ret)) : 0;
    }
}
