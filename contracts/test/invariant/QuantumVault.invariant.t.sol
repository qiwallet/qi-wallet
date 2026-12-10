// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";

import {QuantumVault} from "../../src/quantum/QuantumVault.sol";
import {LamportSigner} from "../utils/LamportSigner.sol";

contract QuantumVaultHandler is Test {
    uint256 internal constant OWNERS = 3;

    QuantumVault public immutable VAULT;
    address public immutable PAYEE = makeAddr("vault-payee");
    address internal immutable RELAYER = makeAddr("vault-relayer");

    struct Req {
        address owner;
        uint8 action;
        address to;
        uint256 amount;
        bytes32 next;
        uint64 expiry;
    }

    address[OWNERS] public owners;
    uint256[OWNERS] internal ownerKeys;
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
            (owners[i], ownerKeys[i]) = makeAddrAndKey(string.concat("vault-owner-", vm.toString(i)));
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
        uint8 exit = VAULT.exitState(owners[who]);
        if (exit == VAULT.EXIT_WAITING() || exit == VAULT.EXIT_EXECUTABLE()) return;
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
        _spend(who, VAULT.WITHDRAW(), PAYEE, amount, false);
        ghostOut += amount;
    }

    function relayWithdraw(uint256 who, uint256 amount) external {
        who = bound(who, 0, OWNERS - 1);
        QuantumVault.VaultInfo memory info = VAULT.vaultOf(owners[who]);
        if (info.commitment == bytes32(0) || info.balance == 0) return;
        amount = bound(amount, 1, info.balance);
        _spend(who, VAULT.WITHDRAW(), PAYEE, amount, true);
        ghostOut += amount;
    }

    function rotate(uint256 who) external {
        who = bound(who, 0, OWNERS - 1);
        if (VAULT.vaultOf(owners[who]).commitment == bytes32(0)) return;
        _spend(who, VAULT.ROTATE(), address(0), 0, false);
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
        _spend(who, VAULT.TRANSFER_TO_VAULT(), owners[to], bound(amount, 1, most), false);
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
        _spend(who, VAULT.CANCEL_EXIT(), address(0), 0, false);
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

    function _spend(uint256 who, uint8 action, address to, uint256 amount, bool relay) internal {
        uint32 next = nextKey[who]++;
        Req memory q = Req(
            owners[who],
            action,
            to,
            amount,
            LamportSigner.commitment(seeds[who], next),
            uint64(block.timestamp)
        );
        uint256 nonce = VAULT.vaultOf(q.owner).nonce;
        bytes32 digest = VAULT.messageHash(q.owner, nonce, q.action, q.to, q.amount, q.next, q.expiry);
        (bytes32[256] memory revealed, bytes32[256] memory others) =
            LamportSigner.sign(seeds[who], currentKey[who], digest);
        if (relay) {
            bytes memory ownerSig = _ownerSig(who, nonce, q);
            vm.prank(RELAYER);
            VAULT.quantumSendFor(
                q.owner, q.action, q.to, q.amount, q.next, q.expiry, ownerSig, revealed, others
            );
        } else {
            vm.prank(q.owner);
            VAULT.quantumSend(q.action, q.to, q.amount, q.next, q.expiry, revealed, others);
        }
        currentKey[who] = next;
        _track(who);
    }

    function _ownerSig(uint256 who, uint256 nonce, Req memory q) internal view returns (bytes memory) {
        bytes32 hash = VAULT.sendTypedDataHash(q.owner, nonce, q.action, q.to, q.amount, q.next, q.expiry);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKeys[who], hash);
        return abi.encodePacked(r, s, v);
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
        bytes4[] memory selectors = new bytes4[](10);
        selectors[0] = QuantumVaultHandler.open.selector;
        selectors[1] = QuantumVaultHandler.deposit.selector;
        selectors[2] = QuantumVaultHandler.withdraw.selector;
        selectors[3] = QuantumVaultHandler.transfer.selector;
        selectors[4] = QuantumVaultHandler.requestExit.selector;
        selectors[5] = QuantumVaultHandler.cancelExit.selector;
        selectors[6] = QuantumVaultHandler.executeExit.selector;
        selectors[7] = QuantumVaultHandler.warp.selector;
        selectors[8] = QuantumVaultHandler.relayWithdraw.selector;
        selectors[9] = QuantumVaultHandler.rotate.selector;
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
