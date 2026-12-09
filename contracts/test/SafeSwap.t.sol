// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.28;

import {Execution} from "@openzeppelin/contracts/interfaces/draft-IERC7579.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {BaseTest} from "./utils/BaseTest.sol";
import {SafeSwap} from "../src/swap/SafeSwap.sol";
import {VerifiedRegistry} from "../src/registry/VerifiedRegistry.sol";
import {
    MockVenueAdapter,
    KeepFundsAdapter,
    RedirectAdapter,
    ShortchangeAdapter,
    ReentrantAdapter,
    PullingAdapter
} from "./mocks/MockAdapters.sol";
import {FeeOnTransferToken, NoopToken} from "./mocks/MockTokens.sol";

contract SafeSwapTest is BaseTest {
    address internal trader = makeAddr("trader");
    address internal thief = makeAddr("thief");
    MockVenueAdapter internal adapter;
    FeeOnTransferToken internal feeToken;
    uint256 internal nextNonce = 1;

    function setUp() public override {
        super.setUp();
        adapter = new MockVenueAdapter();
        feeToken = new FeeOnTransferToken();
        _verifyInRegistry(VerifiedRegistry.Kind.VENUE_ADAPTER, address(adapter));
        _fund(address(adapter));
        _fund(trader);
        vm.prank(trader);
        usdg.approve(address(safeSwap), type(uint256).max);
        vm.prank(trader);
        token.approve(address(safeSwap), type(uint256).max);
        vm.prank(trader);
        feeToken.approve(address(safeSwap), type(uint256).max);
    }

    function _fund(address who) internal {
        token.mint(who, 1_000 ether);
        usdg.mint(who, 1_000 ether);
        weth.mint(who, 1_000 ether);
        feeToken.mint(who, 1_000 ether);
        vm.deal(who, 1_000 ether);
    }

    function _req(address adapter_, address tokenIn, uint256 amountIn, address tokenOut, uint256 minOut)
        internal
        pure
        returns (SafeSwap.SwapRequest memory)
    {
        return SafeSwap.SwapRequest(adapter_, tokenIn, amountIn, tokenOut, minOut, "");
    }

    function _attest(
        address account_,
        address tokenOut,
        uint256 ruleVersion,
        uint256 nonce,
        uint64 expiry,
        uint256 key
    ) internal view returns (SafeSwap.Attestation memory) {
        bytes32 digest = safeSwap.attestationDigest(account_, tokenOut, ruleVersion, nonce, expiry);
        return SafeSwap.Attestation(ruleVersion, nonce, expiry, _ecdsa(key, digest));
    }

    function _freshAttest(address account_, address tokenOut) internal returns (SafeSwap.Attestation memory) {
        return _attest(account_, tokenOut, 1, nextNonce++, uint64(block.timestamp + 5 minutes), attestorKey);
    }

    function _none() internal pure returns (SafeSwap.Attestation memory a) {}

    function test_buy_withAttestation() public {
        SafeSwap.Attestation memory att = _freshAttest(trader, address(token));
        uint256 before = token.balanceOf(trader);
        vm.prank(trader);
        uint256 received =
            safeSwap.swap(_req(address(adapter), address(usdg), 10 ether, address(token), 10 ether), att);
        assertEq(received, 10 ether);
        assertEq(token.balanceOf(trader) - before, 10 ether);
        assertTrue(safeSwap.isNonceUsed(trader, att.nonce));
        assertEq(usdg.balanceOf(address(safeSwap)), 0);
        assertEq(token.balanceOf(address(safeSwap)), 0);
    }

    function test_buy_attestationChecks() public {
        SafeSwap.SwapRequest memory req = _req(address(adapter), address(usdg), 1 ether, address(token), 1);

        vm.prank(trader);
        vm.expectRevert(SafeSwap.AttestationRequired.selector);
        safeSwap.swap(req, _none());

        SafeSwap.Attestation memory expired =
            _attest(trader, address(token), 1, 50, uint64(block.timestamp - 1), attestorKey);
        vm.prank(trader);
        vm.expectRevert(SafeSwap.AttestationExpired.selector);
        safeSwap.swap(req, expired);

        SafeSwap.Attestation memory tooLong =
            _attest(trader, address(token), 1, 51, uint64(block.timestamp + 11 minutes), attestorKey);
        vm.prank(trader);
        vm.expectRevert(SafeSwap.AttestationTooLong.selector);
        safeSwap.swap(req, tooLong);

        (, uint256 otherKey) = makeAddrAndKey("not-the-attestor");
        SafeSwap.Attestation memory forged =
            _attest(trader, address(token), 1, 52, uint64(block.timestamp + 60), otherKey);
        vm.prank(trader);
        vm.expectRevert(SafeSwap.InvalidAttestation.selector);
        safeSwap.swap(req, forged);

        SafeSwap.Attestation memory otherAccount =
            _attest(thief, address(token), 1, 53, uint64(block.timestamp + 60), attestorKey);
        vm.prank(trader);
        vm.expectRevert(SafeSwap.InvalidAttestation.selector);
        safeSwap.swap(req, otherAccount);

        SafeSwap.Attestation memory otherToken =
            _attest(trader, address(feeToken), 1, 54, uint64(block.timestamp + 60), attestorKey);
        vm.prank(trader);
        vm.expectRevert(SafeSwap.InvalidAttestation.selector);
        safeSwap.swap(req, otherToken);
    }

    function test_buy_attestationReplayRefused() public {
        SafeSwap.Attestation memory att = _freshAttest(trader, address(token));
        SafeSwap.SwapRequest memory req = _req(address(adapter), address(usdg), 1 ether, address(token), 1);
        vm.prank(trader);
        safeSwap.swap(req, att);
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(SafeSwap.NonceUsed.selector, att.nonce));
        safeSwap.swap(req, att);
    }

    function test_buy_attestationBoundToChain() public {
        SafeSwap.Attestation memory att = _freshAttest(trader, address(token));
        vm.chainId(46630);
        vm.prank(trader);
        vm.expectRevert(SafeSwap.InvalidAttestation.selector);
        safeSwap.swap(_req(address(adapter), address(usdg), 1 ether, address(token), 1), att);
    }

    function test_buy_oldRuleVersionRefused() public {
        vm.prank(registryOwner);
        safeSwap.raiseMinRuleVersion(2);
        SafeSwap.Attestation memory att = _freshAttest(trader, address(token));
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(SafeSwap.RuleVersionTooOld.selector, 1));
        safeSwap.swap(_req(address(adapter), address(usdg), 1 ether, address(token), 1), att);
    }

    function test_sell_toMainAssetsNeedsNoAttestation() public {
        vm.startPrank(trader);
        safeSwap.swap(_req(address(adapter), address(token), 1 ether, address(usdg), 1 ether), _none());
        safeSwap.swap(_req(address(adapter), address(token), 1 ether, address(weth), 1 ether), _none());
        uint256 before = trader.balance;
        safeSwap.swap(_req(address(adapter), address(token), 1 ether, address(0), 1 ether), _none());
        assertEq(trader.balance - before, 1 ether);
        vm.stopPrank();
        assertTrue(safeSwap.isMainAsset(address(0)));
        assertTrue(safeSwap.isMainAsset(address(usdg)));
        assertFalse(safeSwap.isMainAsset(address(token)));
    }

    function test_sell_stillWorksAfterSignerRevoked() public {
        vm.prank(registryOwner);
        safeSwap.revokeSigner();
        assertEq(safeSwap.attestationSigner(), address(0));
        vm.prank(trader);
        safeSwap.swap(_req(address(adapter), address(token), 1 ether, address(usdg), 1), _none());

        SafeSwap.Attestation memory att = _freshAttest(trader, address(token));
        vm.prank(trader);
        vm.expectRevert(SafeSwap.AttestationRequired.selector);
        safeSwap.swap(_req(address(adapter), address(usdg), 1 ether, address(token), 1), att);
    }

    function test_nativeInput() public {
        uint256 before = usdg.balanceOf(trader);
        vm.prank(trader);
        safeSwap.swap{value: 2 ether}(
            _req(address(adapter), address(0), 2 ether, address(usdg), 2 ether), _none()
        );
        assertEq(usdg.balanceOf(trader) - before, 2 ether);
        assertEq(address(safeSwap).balance, 0);
    }

    function test_valueMustMatch() public {
        vm.startPrank(trader);
        vm.expectRevert(SafeSwap.WrongValue.selector);
        safeSwap.swap{value: 1 ether}(_req(address(adapter), address(0), 2 ether, address(usdg), 1), _none());
        vm.expectRevert(SafeSwap.WrongValue.selector);
        safeSwap.swap{value: 1}(_req(address(adapter), address(token), 2 ether, address(usdg), 1), _none());
        vm.stopPrank();
    }

    function test_requestValidation() public {
        vm.startPrank(trader);
        vm.expectRevert(SafeSwap.ZeroAmount.selector);
        safeSwap.swap(_req(address(adapter), address(token), 0, address(usdg), 1), _none());
        vm.expectRevert(SafeSwap.ZeroAmount.selector);
        safeSwap.swap(_req(address(adapter), address(token), 1, address(usdg), 0), _none());
        vm.expectRevert(SafeSwap.SameToken.selector);
        safeSwap.swap(_req(address(adapter), address(usdg), 1, address(usdg), 1), _none());
        address unlisted = address(new MockVenueAdapter());
        vm.expectRevert(abi.encodeWithSelector(SafeSwap.AdapterNotRegistered.selector, unlisted));
        safeSwap.swap(_req(unlisted, address(token), 1, address(usdg), 1), _none());
        vm.stopPrank();
    }

    function test_feeOnTransferInput() public {
        uint256 before = usdg.balanceOf(trader);
        vm.prank(trader);
        uint256 received =
            safeSwap.swap(_req(address(adapter), address(feeToken), 100 ether, address(usdg), 1), _none());
        assertEq(
            received, 99 ether, "the adapter is told the amount SafeSwap received, not the amount requested"
        );
        assertEq(usdg.balanceOf(trader) - before, received);
    }

    function test_feeOnTransferOutputMeasuredAtCaller() public {
        SafeSwap.Attestation memory att = _freshAttest(trader, address(feeToken));
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(SafeSwap.InsufficientOutput.selector, 98.01 ether, 100 ether));
        safeSwap.swap(_req(address(adapter), address(usdg), 100 ether, address(feeToken), 100 ether), att);

        att = _freshAttest(trader, address(feeToken));
        vm.prank(trader);
        uint256 received =
            safeSwap.swap(_req(address(adapter), address(usdg), 100 ether, address(feeToken), 98 ether), att);
        assertEq(received, 98.01 ether);
    }

    function test_partialFillRefundsInput() public {
        adapter.setRefundBps(5_000);
        uint256 before = token.balanceOf(trader);
        vm.prank(trader);
        uint256 received =
            safeSwap.swap(_req(address(adapter), address(token), 10 ether, address(usdg), 1), _none());
        assertEq(received, 5 ether);
        assertEq(before - token.balanceOf(trader), 5 ether);
        assertEq(token.balanceOf(address(safeSwap)), 0);
    }

    function test_maliciousAdapter_keepsFunds() public {
        KeepFundsAdapter bad = new KeepFundsAdapter();
        _verifyInRegistry(VerifiedRegistry.Kind.VENUE_ADAPTER, address(bad));
        uint256 before = token.balanceOf(trader);
        vm.prank(trader);
        vm.expectRevert(SafeSwap.NothingReceived.selector);
        safeSwap.swap(_req(address(bad), address(token), 10 ether, address(usdg), 1), _none());
        assertEq(token.balanceOf(trader), before);
    }

    function test_maliciousAdapter_redirectsOutput() public {
        RedirectAdapter bad = new RedirectAdapter(thief);
        _fund(address(bad));
        _verifyInRegistry(VerifiedRegistry.Kind.VENUE_ADAPTER, address(bad));
        vm.prank(trader);
        vm.expectRevert(SafeSwap.NothingReceived.selector);
        safeSwap.swap(_req(address(bad), address(token), 10 ether, address(usdg), 1), _none());
        assertEq(usdg.balanceOf(thief), 0);
    }

    function test_maliciousAdapter_shortchanges() public {
        ShortchangeAdapter bad = new ShortchangeAdapter();
        _fund(address(bad));
        _verifyInRegistry(VerifiedRegistry.Kind.VENUE_ADAPTER, address(bad));
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(SafeSwap.InsufficientOutput.selector, 10 ether - 1, 10 ether));
        safeSwap.swap(_req(address(bad), address(token), 10 ether, address(usdg), 10 ether), _none());
    }

    function test_maliciousAdapter_reenters() public {
        ReentrantAdapter bad = new ReentrantAdapter();
        _fund(address(bad));
        _verifyInRegistry(VerifiedRegistry.Kind.VENUE_ADAPTER, address(bad));
        vm.prank(trader);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        safeSwap.swap(_req(address(bad), address(token), 10 ether, address(usdg), 1), _none());
    }

    function test_maliciousAdapter_cannotPullMoreFromCaller() public {
        PullingAdapter bad = new PullingAdapter();
        _fund(address(bad));
        _verifyInRegistry(VerifiedRegistry.Kind.VENUE_ADAPTER, address(bad));
        SafeSwap.SwapRequest memory req = _req(address(bad), address(token), 10 ether, address(usdg), 1);
        req.adapterData = abi.encode(trader);
        uint256 before = token.balanceOf(trader);
        vm.prank(trader);
        vm.expectRevert();
        safeSwap.swap(req, _none());
        assertEq(token.balanceOf(trader), before);
    }

    function test_signerRotation() public {
        address newSigner = makeAddr("new-signer");
        vm.startPrank(registryOwner);
        vm.expectRevert(SafeSwap.ZeroAddress.selector);
        safeSwap.scheduleSignerRotation(address(0));
        vm.expectRevert(SafeSwap.NoRotation.selector);
        safeSwap.cancelSignerRotation();
        safeSwap.scheduleSignerRotation(newSigner);
        vm.expectRevert(SafeSwap.RotationPending.selector);
        safeSwap.scheduleSignerRotation(newSigner);
        vm.stopPrank();

        vm.expectRevert(
            abi.encodeWithSelector(SafeSwap.RotationNotReady.selector, uint48(block.timestamp + 48 hours))
        );
        safeSwap.applySignerRotation();
        vm.warp(block.timestamp + safeSwap.SIGNER_DELAY());
        safeSwap.applySignerRotation();
        assertEq(safeSwap.attestationSigner(), newSigner);
        vm.expectRevert(SafeSwap.NoRotation.selector);
        safeSwap.applySignerRotation();

        vm.startPrank(registryOwner);
        safeSwap.scheduleSignerRotation(attestor);
        safeSwap.cancelSignerRotation();
        vm.stopPrank();
        assertEq(safeSwap.pendingSignerAt(), 0);
    }

    function test_adminAccessAndVersion() public {
        vm.startPrank(thief);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, thief));
        safeSwap.revokeSigner();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, thief));
        safeSwap.scheduleSignerRotation(thief);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, thief));
        safeSwap.raiseMinRuleVersion(5);
        vm.stopPrank();

        vm.startPrank(registryOwner);
        safeSwap.raiseMinRuleVersion(3);
        vm.expectRevert(SafeSwap.VersionNotHigher.selector);
        safeSwap.raiseMinRuleVersion(3);
        vm.expectRevert(SafeSwap.RenounceDisabled.selector);
        safeSwap.renounceOwnership();
        vm.stopPrank();
        assertEq(safeSwap.minRuleVersion(), 3);
    }

    function test_constructorRejectsZeroAddresses() public {
        vm.expectRevert(SafeSwap.ZeroAddress.selector);
        new SafeSwap(registry, address(weth), address(usdg), address(0), registryOwner);
    }

    function test_accountSellsNativeThroughPolicyGuard() public {
        uint256 before = usdg.balanceOf(address(account));
        _direct(
            address(safeSwap),
            2 ether,
            abi.encodeCall(
                SafeSwap.swap, (_req(address(adapter), address(0), 2 ether, address(usdg), 2 ether), _none())
            )
        );
        assertEq(usdg.balanceOf(address(account)) - before, 2 ether);
    }

    function test_accountBuysThroughPolicyGuard() public {
        usdg.mint(address(account), 100 ether);
        SafeSwap.Attestation memory att = _freshAttest(address(account), address(token));
        Execution[] memory batch = new Execution[](2);
        batch[0] = Execution(address(usdg), 0, abi.encodeCall(IERC20.approve, (address(safeSwap), 10 ether)));
        batch[1] = Execution(
            address(safeSwap),
            0,
            abi.encodeCall(
                SafeSwap.swap,
                (_req(address(adapter), address(usdg), 10 ether, address(token), 10 ether), att)
            )
        );
        uint256 before = token.balanceOf(address(account));
        _directBatch(batch);
        assertEq(token.balanceOf(address(account)) - before, 10 ether);
        assertEq(usdg.allowance(address(account), address(safeSwap)), 0);
    }

    function testFuzz_minOutAlwaysEnforced(uint96 amountIn, uint64 rate, uint96 minOut) public {
        amountIn = uint96(bound(amountIn, 1, 100 ether));
        rate = uint64(bound(rate, 0, 2e18));
        minOut = uint96(bound(minOut, 1, 200 ether));
        adapter.setRate(rate);
        uint256 expected = (uint256(amountIn) * rate) / 1e18;
        vm.prank(trader);
        if (expected == 0) {
            vm.expectRevert(SafeSwap.NothingReceived.selector);
        } else if (expected < minOut) {
            vm.expectRevert(abi.encodeWithSelector(SafeSwap.InsufficientOutput.selector, expected, minOut));
        }
        safeSwap.swap(_req(address(adapter), address(token), amountIn, address(usdg), minOut), _none());
    }

    function test_inputThatMovesNothingIsRefused() public {
        NoopToken noop = new NoopToken();
        vm.prank(trader);
        vm.expectRevert(SafeSwap.NothingReceived.selector);
        safeSwap.swap(_req(address(adapter), address(noop), 1 ether, address(usdg), 1), _none());
    }
}
