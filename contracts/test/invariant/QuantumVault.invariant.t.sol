// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";

import {QuantumVault} from "../../src/quantum/QuantumVault.sol";
import {LamportSigner} from "../utils/LamportSigner.sol";

contract QuantumVaultHandler is Test {
    uint256 internal constant OWNERS = 3;

    QuantumVault public immutable VAULT;
    address public immutable PAYEE = makeAddr("vault-payee");

    address[OWNERS] public owners;
    bytes32[OWNERS] internal seeds;
    uint32[OWNERS] internal currentKey;
    uint32[OWNERS] internal nextKey;
    uint256[OWNERS] public highestNonce;

    uint256 public ghostIn;
    uint256 public ghostOut;
    bool public nonceWentBack;

    constructor(QuantumVault vault) {
        VAULT = vault;
        for (uint256 i; i < OWNERS; ++i) {
            owners[i] = makeAddr(string.concat("vault-owner-", vm.toString(i)));
            seeds[i] = keccak256(abi.encode("vault seed", i));
            vm.deal(owners[i], 100 ether);
        }
    }

    function open(uint256 who, uint256 amount) external {
        who = bound(who, 0, OWNERS - 1);
        address owner = owners[who];
        if (VAULT.vaultOf(owner).commitment != bytes32(0)) return;
        amount = bound(amount, 0, VAULT.MAX_VAULT_BALANCE());
        uint32 key = nextKey[who]++;
        vm.prank(owner);
        VAULT.open{value: amount}(LamportSigner.commitment(seeds[who], key));
        currentKey[who] = key;
        ghostIn += amount;
        _track(who);
    }

    function deposit(uint256 from, uint256 who, uint256 amount) external {
        from = bound(from, 0, OWNERS - 1);
        who = bound(who, 0, OWNERS - 1);
        QuantumVault.VaultInfo memory info = VAULT.vaultOf(owners[who]);
        if (info.commitment == bytes32(0) || info.balance == VAULT.MAX_VAULT_BALANCE()) return;
        amount = bound(amount, 1, VAULT.MAX_VAULT_BALANCE() - info.balance);
        vm.prank(owners[from]);
        if (from == who) VAULT.deposit{value: amount}();
        else VAULT.depositTo{value: amount}(owners[who]);
        ghostIn += amount;
    }

    function withdraw(uint256 who, uint256 amount) external {
        who = bound(who, 0, OWNERS - 1);
        QuantumVault.VaultInfo memory info = VAULT.vaultOf(owners[who]);
        if (info.commitment == bytes32(0) || info.balance == 0) return;
        amount = bound(amount, 1, info.balance);
        _spend(who, VAULT.WITHDRAW(), PAYEE, amount);
        ghostOut += amount;
    }

    function transfer(uint256 who, uint256 to, uint256 amount) external {
        who = bound(who, 0, OWNERS - 1);
        to = bound(to, 0, OWNERS - 1);
        if (who == to) return;
        QuantumVault.VaultInfo memory info = VAULT.vaultOf(owners[who]);
        QuantumVault.VaultInfo memory dest = VAULT.vaultOf(owners[to]);
        if (info.commitment == bytes32(0) || dest.commitment == bytes32(0)) return;
        uint256 room = VAULT.MAX_VAULT_BALANCE() - dest.balance;
        uint256 most = info.balance < room ? info.balance : room;
        if (most == 0) return;
        _spend(who, VAULT.TRANSFER_TO_VAULT(), owners[to], bound(amount, 1, most));
    }

    function requestExit(uint256 who) external {
        who = bound(who, 0, OWNERS - 1);
        if (VAULT.vaultOf(owners[who]).commitment == bytes32(0)) return;
        vm.prank(owners[who]);
        VAULT.requestClassicalExit(PAYEE);
    }

    function cancelExit(uint256 who) external {
        who = bound(who, 0, OWNERS - 1);
        QuantumVault.VaultInfo memory info = VAULT.vaultOf(owners[who]);
        if (info.commitment == bytes32(0) || info.exitTo == address(0)) return;
        _spend(who, VAULT.CANCEL_EXIT(), address(0), 0);
    }

    function executeExit(uint256 who) external {
        who = bound(who, 0, OWNERS - 1);
        QuantumVault.VaultInfo memory info = VAULT.vaultOf(owners[who]);
        if (info.exitTo == address(0)) return;
        if (
            block.timestamp < info.exitExecutableAt
                || block.timestamp > info.exitExecutableAt + VAULT.EXIT_WINDOW()
        ) {
            return;
        }
        vm.prank(owners[who]);
        VAULT.executeClassicalExit();
        ghostOut += info.balance;
        _track(who);
    }

    function warp(uint256 by) external {
        vm.warp(block.timestamp + bound(by, 1, 10 days));
    }

    function _spend(uint256 who, uint8 action, address to, uint256 amount) internal {
        address owner = owners[who];
        uint256 nonce = VAULT.vaultOf(owner).nonce;
        uint32 key = currentKey[who];
        uint32 next = nextKey[who]++;
        bytes32 nextCommitment = LamportSigner.commitment(seeds[who], next);
        uint64 expiry = uint64(block.timestamp);
        bytes32 digest = VAULT.messageHash(owner, nonce, action, to, amount, nextCommitment, expiry);
        (bytes32[256] memory revealed, bytes32[256] memory others) =
            LamportSigner.sign(seeds[who], key, digest);
        vm.prank(owner);
        VAULT.quantumSend(action, to, amount, nextCommitment, expiry, revealed, others);
        currentKey[who] = next;
        _track(who);
    }

    function _track(uint256 who) internal {
        uint256 nonce = VAULT.vaultOf(owners[who]).nonce;
        if (nonce < highestNonce[who]) nonceWentBack = true;
        highestNonce[who] = nonce;
    }
}

contract QuantumVaultInvariantTest is Test {
    QuantumVault internal vault;
    QuantumVaultHandler internal handler;

    function setUp() public {
        vm.warp(1_800_000_000);
        vault = new QuantumVault(1 ether, 7 days);
        handler = new QuantumVaultHandler(vault);
        bytes4[] memory selectors = new bytes4[](8);
        selectors[0] = QuantumVaultHandler.open.selector;
        selectors[1] = QuantumVaultHandler.deposit.selector;
        selectors[2] = QuantumVaultHandler.withdraw.selector;
        selectors[3] = QuantumVaultHandler.transfer.selector;
        selectors[4] = QuantumVaultHandler.requestExit.selector;
        selectors[5] = QuantumVaultHandler.cancelExit.selector;
        selectors[6] = QuantumVaultHandler.executeExit.selector;
        selectors[7] = QuantumVaultHandler.warp.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function _sumOfBalances() internal view returns (uint256 sum) {
        for (uint256 i; i < 3; ++i) {
            sum += vault.vaultOf(handler.owners(i)).balance;
        }
    }

    function invariant_contractBalanceEqualsSumOfVaults() public view {
        assertEq(address(vault).balance, _sumOfBalances());
    }

    function invariant_contractBalanceEqualsFlows() public view {
        assertEq(address(vault).balance, handler.ghostIn() - handler.ghostOut());
        assertEq(handler.PAYEE().balance, handler.ghostOut());
    }

    function invariant_everyVaultWithinCap() public view {
        for (uint256 i; i < 3; ++i) {
            assertLe(vault.vaultOf(handler.owners(i)).balance, vault.MAX_VAULT_BALANCE());
        }
    }

    function invariant_noncesNeverGoBack() public view {
        assertFalse(handler.nonceWentBack());
    }

    function invariant_pendingExitOnlyOnOpenVault() public view {
        for (uint256 i; i < 3; ++i) {
            QuantumVault.VaultInfo memory info = vault.vaultOf(handler.owners(i));
            if (info.exitTo != address(0)) assertTrue(info.commitment != bytes32(0));
            if (info.commitment == bytes32(0)) assertEq(info.balance, 0);
        }
    }
}
