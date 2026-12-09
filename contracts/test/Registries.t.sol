// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {VerifiedRegistry} from "../src/registry/VerifiedRegistry.sol";
import {AlgorithmRegistry} from "../src/registry/AlgorithmRegistry.sol";

contract VerifiedRegistryTest is Test {
    VerifiedRegistry internal registry;
    address internal owner = makeAddr("multisig");
    address internal target = makeAddr("target");
    address internal account = makeAddr("account");

    function setUp() public {
        vm.warp(1_800_000_000);
        registry = new VerifiedRegistry(owner);
    }

    function test_additionWaitsForTimelock() public {
        vm.prank(owner);
        vm.expectEmit(address(registry));
        emit VerifiedRegistry.AdditionScheduled(
            VerifiedRegistry.Kind.CONTRACT, target, uint64(block.timestamp + 48 hours), "audit #1"
        );
        registry.scheduleAddition(VerifiedRegistry.Kind.CONTRACT, target, "audit #1");
        assertFalse(registry.isVerified(VerifiedRegistry.Kind.CONTRACT, target));
        assertEq(registry.entryActiveAt(VerifiedRegistry.Kind.CONTRACT, target), block.timestamp + 48 hours);

        vm.warp(block.timestamp + 48 hours - 1);
        assertFalse(registry.isVerified(VerifiedRegistry.Kind.CONTRACT, target));
        vm.warp(block.timestamp + 1);
        assertTrue(registry.isVerified(VerifiedRegistry.Kind.CONTRACT, target));
        assertTrue(registry.isVerifiedFor(account, VerifiedRegistry.Kind.CONTRACT, target));
        assertFalse(registry.isVerified(VerifiedRegistry.Kind.OPERATOR, target), "kinds are separate");
    }

    function test_cancelOnlyWhilePending() public {
        vm.startPrank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                VerifiedRegistry.NotPending.selector, VerifiedRegistry.Kind.CONTRACT, target
            )
        );
        registry.cancelAddition(VerifiedRegistry.Kind.CONTRACT, target);
        registry.scheduleAddition(VerifiedRegistry.Kind.CONTRACT, target, "");
        registry.cancelAddition(VerifiedRegistry.Kind.CONTRACT, target);
        assertEq(registry.entryActiveAt(VerifiedRegistry.Kind.CONTRACT, target), 0);

        registry.scheduleAddition(VerifiedRegistry.Kind.CONTRACT, target, "");
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(
            abi.encodeWithSelector(
                VerifiedRegistry.NotPending.selector, VerifiedRegistry.Kind.CONTRACT, target
            )
        );
        registry.cancelAddition(VerifiedRegistry.Kind.CONTRACT, target);
        vm.stopPrank();
    }

    function test_removalIsImmediate() public {
        vm.startPrank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                VerifiedRegistry.NotListed.selector, VerifiedRegistry.Kind.OPERATOR, target
            )
        );
        registry.remove(VerifiedRegistry.Kind.OPERATOR, target, "");
        registry.scheduleAddition(VerifiedRegistry.Kind.OPERATOR, target, "");
        vm.expectRevert(
            abi.encodeWithSelector(
                VerifiedRegistry.NotListed.selector, VerifiedRegistry.Kind.OPERATOR, target
            )
        );
        registry.remove(VerifiedRegistry.Kind.OPERATOR, target, "");
        vm.warp(block.timestamp + 48 hours);
        registry.remove(VerifiedRegistry.Kind.OPERATOR, target, "drainer reported");
        vm.stopPrank();
        assertFalse(registry.isVerified(VerifiedRegistry.Kind.OPERATOR, target));
    }

    function test_validationAndAccess() public {
        vm.startPrank(owner);
        vm.expectRevert(VerifiedRegistry.ZeroAddress.selector);
        registry.scheduleAddition(VerifiedRegistry.Kind.CONTRACT, address(0), "");
        registry.scheduleAddition(VerifiedRegistry.Kind.CONTRACT, target, "");
        vm.expectRevert(
            abi.encodeWithSelector(
                VerifiedRegistry.AlreadyListed.selector, VerifiedRegistry.Kind.CONTRACT, target
            )
        );
        registry.scheduleAddition(VerifiedRegistry.Kind.CONTRACT, target, "");
        vm.expectRevert(VerifiedRegistry.RenounceDisabled.selector);
        registry.renounceOwnership();
        vm.stopPrank();

        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, account));
        vm.prank(account);
        registry.scheduleAddition(VerifiedRegistry.Kind.CONTRACT, target, "");
    }

    function test_optOutAndBack() public {
        vm.prank(owner);
        registry.scheduleAddition(VerifiedRegistry.Kind.CONTRACT, target, "");
        vm.warp(block.timestamp + 48 hours);

        vm.prank(account);
        vm.expectRevert(abi.encodeWithSelector(VerifiedRegistry.NotOptedOut.selector, account));
        registry.requestOptIn();

        vm.prank(account);
        registry.optOut();
        assertFalse(registry.isOptedIn(account));
        assertFalse(registry.isVerifiedFor(account, VerifiedRegistry.Kind.CONTRACT, target));
        assertTrue(registry.isVerified(VerifiedRegistry.Kind.CONTRACT, target));

        vm.prank(account);
        registry.requestOptIn();
        vm.warp(block.timestamp + 48 hours - 1);
        assertFalse(registry.isVerifiedFor(account, VerifiedRegistry.Kind.CONTRACT, target));
        vm.warp(block.timestamp + 1);
        assertTrue(registry.isVerifiedFor(account, VerifiedRegistry.Kind.CONTRACT, target));
    }

    function testFuzz_neverVerifiedBeforeDelay(address entry, uint256 elapsed) public {
        vm.assume(entry != address(0));
        elapsed = bound(elapsed, 0, 48 hours - 1);
        vm.prank(owner);
        registry.scheduleAddition(VerifiedRegistry.Kind.VENUE_ADAPTER, entry, "");
        vm.warp(block.timestamp + elapsed);
        assertFalse(registry.isVerified(VerifiedRegistry.Kind.VENUE_ADAPTER, entry));
    }
}

contract AlgorithmRegistryTest is Test {
    AlgorithmRegistry internal algorithms;
    address internal owner = makeAddr("multisig");
    address internal verifier = makeAddr("verifier");
    bytes32 internal mlDsa65;

    function setUp() public {
        vm.warp(1_800_000_000);
        algorithms = new AlgorithmRegistry(owner);
        mlDsa65 = algorithms.ML_DSA_65();
    }

    function test_identifiersAreReadableNames() public view {
        assertEq(algorithms.ML_DSA_65(), bytes32("ML_DSA_65"));
        assertEq(algorithms.ML_DSA_44(), bytes32("ML_DSA_44"));
        assertEq(algorithms.SLH_DSA_128S(), bytes32("SLH_DSA_128S"));
        assertEq(algorithms.P256_PASSKEY(), bytes32("P256_PASSKEY"));
        assertEq(algorithms.SECP256K1(), bytes32("SECP256K1"));
    }

    function test_listReplaceAndRetireThroughTimelock() public {
        vm.prank(owner);
        algorithms.scheduleUpdate(mlDsa65, verifier, true);
        assertEq(algorithms.verifierOf(mlDsa65), address(0));
        assertEq(algorithms.pendingOf(mlDsa65).verifier, verifier);

        vm.expectRevert(
            abi.encodeWithSelector(
                AlgorithmRegistry.TimelockActive.selector, mlDsa65, uint64(block.timestamp + 48 hours)
            )
        );
        algorithms.applyUpdate(mlDsa65);
        vm.warp(block.timestamp + 48 hours);
        algorithms.applyUpdate(mlDsa65);
        assertEq(algorithms.verifierOf(mlDsa65), verifier);
        assertTrue(algorithms.entryOf(mlDsa65).active);

        vm.prank(owner);
        algorithms.scheduleUpdate(mlDsa65, verifier, false);
        assertEq(algorithms.verifierOf(mlDsa65), verifier, "retirement waits");
        vm.warp(block.timestamp + 48 hours);
        algorithms.applyUpdate(mlDsa65);
        assertEq(algorithms.verifierOf(mlDsa65), address(0));
    }

    function test_cancelAndValidation() public {
        vm.startPrank(owner);
        vm.expectRevert(AlgorithmRegistry.ZeroAlgorithm.selector);
        algorithms.scheduleUpdate(bytes32(0), verifier, true);
        vm.expectRevert(abi.encodeWithSelector(AlgorithmRegistry.NoPendingUpdate.selector, mlDsa65));
        algorithms.cancelUpdate(mlDsa65);
        algorithms.scheduleUpdate(mlDsa65, verifier, true);
        vm.expectRevert(abi.encodeWithSelector(AlgorithmRegistry.UpdatePending.selector, mlDsa65));
        algorithms.scheduleUpdate(mlDsa65, verifier, true);
        algorithms.cancelUpdate(mlDsa65);
        vm.expectRevert(AlgorithmRegistry.RenounceDisabled.selector);
        algorithms.renounceOwnership();
        vm.stopPrank();

        vm.expectRevert(abi.encodeWithSelector(AlgorithmRegistry.NoPendingUpdate.selector, mlDsa65));
        algorithms.applyUpdate(mlDsa65);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        algorithms.scheduleUpdate(mlDsa65, verifier, true);
    }

    function testFuzz_noUpdateBeforeDelay(uint256 elapsed) public {
        elapsed = bound(elapsed, 0, 48 hours - 1);
        vm.prank(owner);
        algorithms.scheduleUpdate(mlDsa65, verifier, true);
        vm.warp(block.timestamp + elapsed);
        vm.expectRevert();
        algorithms.applyUpdate(mlDsa65);
        assertEq(algorithms.verifierOf(mlDsa65), address(0));
    }
}
