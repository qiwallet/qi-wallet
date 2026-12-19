// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";

import {QuantumVaultV3} from "../../src/quantum/QuantumVaultV3.sol";
import {StandInVerifier, TestKey, VerifierFixture} from "../utils/QuantumVaultV3Base.sol";

contract QuantumVaultV3Handler is Test {
    uint256 internal constant OWNERS = 3;

    QuantumVaultV3 public immutable VAULT;
    address public immutable PAYEE = makeAddr("vault-payee");

    address[OWNERS] public owners;
    uint256[OWNERS] internal ownerKeys;
    bytes32[OWNERS] internal seeds;
    uint256[OWNERS] public highestNonce;

    uint256 public ghostIn;
    uint256 public ghostOut;
    uint256 public spends;
    bool public nonceWentBack;
    bool public forgeryAccepted;

    constructor(QuantumVaultV3 vault) {
        VAULT = vault;
        for (uint256 i; i < OWNERS; ++i) {
            (owners[i], ownerKeys[i]) = makeAddrAndKey(string.concat("vault-owner-", vm.toString(i)));
            seeds[i] = keccak256(abi.encode("vault seed", i));
            vm.deal(owners[i], 100 ether);
        }
    }

    function open(uint256 who, uint256 amount) external {
        who = bound(who, 0, OWNERS - 1);
        if (_isOpen(who)) return;
        amount = bound(amount, 0, VAULT.MAX_VAULT_BALANCE());
        vm.prank(owners[who]);
        VAULT.open{value: amount}(TestKey.publicKey(seeds[who]));
        ghostIn += amount;
        _track(who);
    }

    function deposit(uint256 from, uint256 who, uint256 amount) external {
        from = bound(from, 0, OWNERS - 1);
        who = bound(who, 0, OWNERS - 1);
        uint256 balance = VAULT.vaultOf(owners[who]).balance;
        if (!_isOpen(who) || balance == VAULT.MAX_VAULT_BALANCE()) return;
        uint8 exit = VAULT.exitState(owners[who]);
        if (exit == VAULT.EXIT_WAITING() || exit == VAULT.EXIT_EXECUTABLE()) return;
        amount = bound(amount, 1, VAULT.MAX_VAULT_BALANCE() - balance);
        vm.prank(owners[from]);
        VAULT.depositTo{value: amount}(owners[who]);
        ghostIn += amount;
    }

    /// @dev Any amount, so overdrafts and full receivers are skipped along the way.
    function spend(uint256 who, uint256 to, uint256 amount, uint8 action, bool relay) external {
        who = bound(who, 0, OWNERS - 1);
        if (!_isOpen(who)) return;
        QuantumVaultV3.Request memory r =
            QuantumVaultV3.Request(uint8(bound(action, 1, 4)), address(0), 0, "", uint64(block.timestamp));
        if (r.action <= 2) {
            r.to = r.action == 2 ? PAYEE : owners[bound(to, 0, OWNERS - 1)];
            r.amount = bound(amount, 1, VAULT.MAX_VAULT_BALANCE());
        }
        bytes32 next = keccak256(abi.encode(seeds[who], spends));
        if (r.action == 4) r.newKey = TestKey.publicKey(next);

        uint256 paid = PAYEE.balance;
        _send(who, r, relay);
        ghostOut += PAYEE.balance - paid;
        if (r.action == 4) seeds[who] = next;
        ++spends;
        _track(who);
    }

    function _send(uint256 who, QuantumVaultV3.Request memory r, bool relay) internal {
        address owner = owners[who];
        uint256 nonce = VAULT.vaultOf(owner).nonce;
        bytes memory s = TestKey.sign(TestKey.publicKey(seeds[who]), VAULT.messageOf(owner, nonce, r));
        if (relay) {
            (uint8 v, bytes32 rr, bytes32 ss) =
                vm.sign(ownerKeys[who], VAULT.sendTypedDataHash(owner, nonce, r));
            VAULT.quantumSendFor(owner, r, abi.encodePacked(rr, ss, v), s);
        } else {
            vm.prank(owner);
            VAULT.quantumSend(r, s);
        }
    }

    function forge(uint256 who, uint256 amount, bytes32 word) external {
        who = bound(who, 0, OWNERS - 1);
        if (!_isOpen(who)) return;
        QuantumVaultV3.Request memory r = QuantumVaultV3.Request(
            2, PAYEE, bound(amount, 1, VAULT.MAX_VAULT_BALANCE()), "", uint64(block.timestamp)
        );
        bytes memory s = TestKey.sign(abi.encodePacked(word), "");
        vm.prank(owners[who]);
        try VAULT.quantumSend(r, s) {
            forgeryAccepted = true;
        } catch {}
    }

    function requestExit(uint256 who) external {
        who = bound(who, 0, OWNERS - 1);
        if (!_isOpen(who)) return;
        vm.prank(owners[who]);
        VAULT.requestClassicalExit(PAYEE);
    }

    function executeExit(uint256 who) external {
        who = bound(who, 0, OWNERS - 1);
        if (VAULT.exitState(owners[who]) != VAULT.EXIT_EXECUTABLE()) return;
        uint256 balance = VAULT.vaultOf(owners[who]).balance;
        vm.prank(owners[who]);
        VAULT.executeClassicalExit();
        ghostOut += balance;
        _track(who);
    }

    function warp(uint256 by) external {
        vm.warp(block.timestamp + bound(by, 1, 10 days));
    }

    function _isOpen(uint256 who) internal view returns (bool) {
        return VAULT.vaultOf(owners[who]).publicKey.length != 0;
    }

    function _track(uint256 who) internal {
        uint256 nonce = VAULT.vaultOf(owners[who]).nonce;
        if (nonce < highestNonce[who]) nonceWentBack = true;
        highestNonce[who] = nonce;
    }
}

contract QuantumVaultV3InvariantTest is VerifierFixture {
    QuantumVaultV3 internal vault;
    QuantumVaultV3Handler internal handler;

    function setUp() public {
        vm.warp(1_800_000_000);
        address verifier = _deployVerifier();
        vault = new QuantumVaultV3(verifier, 1 ether, 7 days);
        vm.etch(verifier, address(new StandInVerifier()).code);
        handler = new QuantumVaultV3Handler(vault);
        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = QuantumVaultV3Handler.open.selector;
        selectors[1] = QuantumVaultV3Handler.deposit.selector;
        selectors[2] = QuantumVaultV3Handler.spend.selector;
        selectors[3] = QuantumVaultV3Handler.forge.selector;
        selectors[4] = QuantumVaultV3Handler.requestExit.selector;
        selectors[5] = QuantumVaultV3Handler.executeExit.selector;
        selectors[6] = QuantumVaultV3Handler.warp.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_balancesMatch() public view {
        uint256 sum;
        for (uint256 i; i < 3; ++i) {
            QuantumVaultV3.VaultInfo memory info = vault.vaultOf(handler.owners(i));
            sum += info.balance;
            assertLe(info.balance, vault.MAX_VAULT_BALANCE());
            if (info.publicKey.length == 0) {
                assertEq(info.balance, 0);
                assertEq(info.exitTo, address(0));
            }
        }
        assertEq(address(vault).balance, sum);
        assertEq(address(vault).balance, handler.ghostIn() - handler.ghostOut());
        assertEq(handler.PAYEE().balance, handler.ghostOut());
    }

    function invariant_noncesNeverGoBackAndNoForgeryPasses() public view {
        assertFalse(handler.nonceWentBack());
        assertFalse(handler.forgeryAccepted());
    }
}
