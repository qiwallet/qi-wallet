# Self-review: phase 1 contracts

Internal security review written under the Security (red team) hat on 2026-12-08 and extended on
2026-12-09 with the Quantum Vault (see its own section below). The Quantum Vault also has a
dedicated internal audit (two-reviewer manual review, security patch check, reproduction tests):
[`reviews/2026-12-09-quantum-vault.md`](reviews/2026-12-09-quantum-vault.md). Neither is an
external audit, which is required before any mainnet deployment.

## Scope and build

| Item | Value |
|---|---|
| Contracts | `HybridPQValidator`, `PolicyGuard`, `RecoveryEscapeHatch`, `SafeSwap`, `VerifiedRegistry`, `AlgorithmRegistry`, `QuantumVault`, libraries `CalldataReader`, `TypedDataClassifier`, `Lamport`, interfaces `IPQVerifier`, `IVenueAdapter` |
| Commit | this review predates the repository; the Quantum Vault report names commit `03576fa` |
| Compiler | Solidity 0.8.39, optimizer 200 runs, `via_ir` off, EVM target Cancun |
| Toolchain | forge 1.8.3 |
| Dependencies | `@openzeppelin/contracts` 5.7.0 (npm, exact pin, lockfile in this folder); `forge-std` 1.17.0 vendored in `lib/` from the release archive (sha256 `f104cf27931254c647377aa46e308189a694dbd207f9af2e891c2547e8c03300`) |
| Runtime sizes | validator 18,888 B, policy hook 14,902 B, swap 7,588 B, escape hatch 6,142 B, Quantum Vault 4,816 B, registries 3,022 B and 2,373 B: all under the 24,576 B limit |

Notes on versions: 0.8.39 is the newest 0.8 release. Its two listed compiler bugs are
`ABIDecodeStaticArrayMemoryAliasing` (ABI coder v1 only, not used) and
`UnusedStoreEliminatorStaleOverlap` (low, disclosed after this review was first written, fixed only
in the unreleased 0.9.1); the Quantum Vault audit explains why the second is not triggered there
(finding I-9), and the account modules must be checked the same way before they are deployed. The npm
`latest` tag of the library still points at 5.6.1; 5.7.0 is the newest final release on the
project's release page (2026-07-29) and is pinned exactly.

## Results

- 283 tests, all passing: 47 validator, 19 ERC-1271 policy, 40 policy hook, 25 swap, 12 escape
  hatch, 10 registry, 6 library, 23 end-to-end attack tests, 57 Quantum Vault, 25 Quantum Vault v2,
  5 Quantum Vault vector tests, 11 Quantum Vault review regressions, and 3 invariant suites (strict
  mode and escape hatch with 3 invariants each, Quantum Vault with 5).
- Fuzz: 256 runs per fuzz test. Invariants: 64 runs at depth 48 (3,072 calls per suite).

Coverage (`forge coverage --ir-minimum --report summary`, tests, scripts and dependencies
excluded):

```
| File                                  | % Lines           | % Statements       | % Branches       | % Funcs           |
| src/libraries/CalldataReader.sol      | 100.00% (16/16)   | 100.00% (30/30)    | 100.00% (5/5)    | 100.00% (3/3)     |
| src/libraries/TypedDataClassifier.sol | 100.00% (22/22)   | 100.00% (34/34)    | 100.00% (14/14)  | 100.00% (1/1)     |
| src/modules/HybridPQValidator.sol     | 100.00% (245/245) | 100.00% (343/343)  | 100.00% (68/68)  | 100.00% (39/39)   |
| src/modules/PolicyGuard.sol           | 99.70% (337/338)  | 99.54% (437/439)   | 98.84% (85/86)   | 100.00% (65/65)   |
| src/modules/RecoveryEscapeHatch.sol   | 100.00% (82/82)   | 100.00% (99/99)    | 100.00% (25/25)  | 100.00% (16/16)   |
| src/quantum/Lamport.sol               | 100.00% (8/8)     | 100.00% (13/13)    | N/A (0/0)        | 100.00% (1/1)     |
| src/quantum/QuantumVault.sol          | 100.00% (99/99)   | 100.00% (118/118)  | 100.00% (26/26)  | 100.00% (18/18)   |
| src/registry/AlgorithmRegistry.sol    | 100.00% (25/25)   | 100.00% (23/23)    | 100.00% (5/5)    | 100.00% (8/8)     |
| src/registry/VerifiedRegistry.sol     | 100.00% (34/34)   | 100.00% (39/39)    | 100.00% (5/5)    | 100.00% (11/11)   |
| src/swap/SafeSwap.sol                 | 98.88% (88/89)    | 99.20% (124/125)   | 100.00% (28/28)  | 100.00% (16/16)   |
| Total                                 | 99.79% (956/958)  | 99.76% (1260/1263) | 99.62% (261/262) | 100.00% (178/178) |
```

The one branch reported as missed is the revert in `PolicyGuard`'s `onlyInstalled` modifier. A test
does hit it (`test_module_typeAndInstallState`), so this is most likely how coverage attributes an
inlined modifier under `--ir-minimum`; the number is reported as measured. `--ir-minimum` is needed
because the P-256 library does not compile with the optimizer off, and it makes source mapping less
precise than a plain build.

## Threat-model checklist

### Security hat checklist

| Item | Status |
|---|---|
| Reentrancy | `SafeSwap.swap` is `nonReentrant` and measures balances after the adapter call; a re-entering adapter is tested. The escape hatch deletes the pending escape before calling the account. Validator and registries make only static calls. Policy hook state written during execution is per account and only by the account. |
| Signature replay | Every signature is EIP-712 with the chain id and the verifying contract in the domain, and the account and an expiry in the struct. User operations also bind the user operation hash (nonce, EntryPoint, chain id). Override requests carry a per-account nonce; swap attestations a per-account single-use nonce; post-quantum possession proofs an epoch. Tested across chain id, account, nonce, validator and expiry. |
| Access control | Every module keys state by `msg.sender` (the account). Registry and swap admin is `Ownable2Step` with renounce disabled. Recovery may only request key rotations. Executors other than the escape hatch are refused by the hook. Direct calls to module lifecycle and hook entry points through `execute` are refused. |
| Upgrades | No contract here is upgradeable. Registry and verifier changes are timelocked, and accounts pin the post-quantum verifier at adoption. The host account's own upgrade path is outside these contracts: see "Requirements for the account framework". |
| Griefing | A compromised recovery address can keep requesting key rotations; the owner must cancel each within 48 hours and replace the recovery address. A hostile token can waste at most a capped amount of gas in balance queries. A token that burns all gas in `transfer` can make an escape run out of gas: leave it out of the list. |
| Denial of service | Loops are bounded: 16 capped assets, 64 escape assets. Registry outages fail closed for trust decisions and never block the escape hatch (tested with the registry replaced by reverting code). Second Key outages are covered by the override and the escape hatch. |
| Front-running | Chain 4663 has no public mempool and orders first come first served. `minOut` and attestation expiry still apply. Permissionless steps (executing a matured change or escape) only do what the owner already requested. |
| Oracle manipulation | No price oracle in phase 1. Daily caps are in token units. |
| Static analysis, fuzz, invariants | See "Static analysis" below for the gap; fuzz and invariant results above. |

### Threat model (brief section 11)

| Threat | Mitigation in these contracts | Tests |
|---|---|---|
| Phishing dApp | Policy hook rules; ERC-1271 permit policy with re-hashed preimages | `test_attack_unlimitedApprove`, `test_attack_setApprovalForAllToUnknownOperator`, `test_attack_allowancePermitPhishingThroughERC1271`, `test_attack_tokenPermitSignature`, `test_attack_drainHiddenInsideBatch`, `test_permit_everyVariantToUnknownSpenderIsRefused` |
| User key stolen | 2-of-2 with the Second Key; policy hook; timelocks | `test_attack_passkeyOnlyWithoutOverride`, `test_attack_bothKeysStolenStillCannotDrainQuickly` |
| Second Key compromised | Second Key alone signs nothing; Second Key rotation 48 h; caps | `test_attack_secondKeyOnlySignature`, `test_change_setSecondKeyAndRecovery` |
| Second Key down or censoring | Override after 48 h; escape after 72 h without any service | `test_override_allowsPasskeyOnlyAfterDelay`, `test_attack_escapeHatchWorksWithSecondKeyOffline` |
| Registry compromised | 48 h public window; opt-out; pinned verifiers | `test_attack_registryCompromiseHasPublicWindowAndOptOut`, `test_switch_pinnedVerifierSurvivesRegistryCompromise` |
| Signature replay | See checklist | `test_attack_replayAcrossChainAccountAndNonce`, `test_attack_expiredSignature`, `test_buy_attestationReplayRefused` |
| Address poisoning | Only exact, matured address-book entries receive value | `test_attack_addressPoisoningLookalike` |
| EIP-7702 abuse | Not applicable to a smart account; handled by the client firewall and the radar | none here |
| Quantum computer | Quantum Switch; classical keys removed from every path | `test_attack_classicalSignatureAfterQuantumSwitch`, `test_switch_*`, `test_quantum_*` |
| Session credential theft | No session keys in phase 1; executors other than the escape hatch are refused | `test_entry_onlyEscapeHatchMayUseExecutorPath` |
| Sequencer filtering | Disclosed; no safety path depends on forced inclusion. The escape hatch needs ordinary inclusion of one transaction from anyone. | none here |
| Supply chain | Exact pins, lockfile, vendored archive hash | none here |

### Attack tests required by the brief

All in `test/Attacks.t.sol` unless noted, each run through a signed user operation and the
EntryPoint: unlimited approve; `setApprovalForAll` to an unknown operator; allowance-permit phishing
via ERC-1271; EIP-2612 permit; transfer to a fresh address in strict mode; address-book entry
younger than 24 hours; `transferFrom` of own tokens; delegatecall; replay across chain id, account
and nonce; expired signature; signature by the Second Key alone; passkey-only without override;
classical signature after the Quantum Switch; timelock skipping (validator change, hook uninstall,
cap removal, registry addition); malicious SafeSwap adapter (`test/SafeSwap.t.sol` adds keep,
redirect, shortchange, re-enter and pull variants); SafeSwap attestation replay and expiry; escape
hatch executed early; escape hatch with the Second Key offline.

### Invariants

- Strict mode: a recipient never receives tokens or native value unless it was a matured
  address-book entry at the time; no untrusted address ever holds an allowance from the account;
  token supply is conserved across the account, the payee and the strangers.
- Escape hatch: whenever an escape is pending and matured, executing it succeeds and moves every
  listed balance to the stored destination (checked on a state snapshot); it never executes early;
  an attacker never receives funds, even with the registry replaced by reverting code.

## Static analysis

**Gap: the planned Python-based static analyzer was not run, because Python is not installed on
this machine.** It must run in CI or on another machine before the first audit, with every high or
medium finding explained.

As a partial substitute, forge's built-in linter (`forge lint src`) was run and triaged:

| Finding | Count | Triage |
|---|---|---|
| block-timestamp | 31 | By design: timelocks and signature expiry must use timestamps on chain 4663. Validation itself never reads the clock. |
| unsafe-typecast | 41 | Timestamps cast to `uint48`/`uint64` (safe for millions of years), `bytes32(ret)` after a length check, and Quantum Vault balances cast to `uint128` after a cap check (the constructor bounds the cap to `uint128`). |
| boolean-cst | 25 | Style: tuple returns with literal booleans in the non-reverting readers. |
| require-revert-in-loop | 19 | By design: one refused item refuses the whole batch. |
| missing-events-access-control | 6 | False positives: each flagged write is followed by an event in the same function. |
| reentrancy-events | 5 | Events after static calls, after `nonReentrant` swaps, or after a state-deleting escape; no state-changing reentry path. |
| calls-loop | 5 | Bounded loops (16 assets, 64 escape items, batch length chosen by the owner). |
| uninitialized-local | 3 | Zero is the intended default (`validAfter`, the sell rule version, a counter). |
| unused-return | 3 | Adapter return values and executor results are ignored on purpose; balances are measured instead. |
| arbitrary-send-eth | 4 | Native value goes only to a registered adapter or to `msg.sender`; the Quantum Vault pays only a destination its owner signed with a one-time key, or one the owner named in a classical exit after its timelock. |
| reentrancy-balance | 2 | Balances read after the adapter call are the point (delta measurement) under `nonReentrant`. |
| return-bomb | 3 | All three calls are gas-capped (30,000 and 100,000), which bounds the return data the callee can pay for. |

Fixes made during this review: zero execution targets now get the self-call rules (standard
execution helpers treat a zero target as the account itself); SafeSwap accepts only `swap` through
the hook, so a phishing request cannot strand native value in it; the escape hatch waits 72 hours
before a reinstall, so uninstall plus reinstall cannot redirect funds faster than a recovery change;
the capped-asset balance query is gas-capped.

## Typed-data constants checked against deployed code

On 2026-12-08, through a public RPC for chain 4663:

- The canonical permit contract at `0x000000000022D473030F116dDEE9F6B43aC78BA3` contains the
  typehashes for `PermitDetails`, `PermitSingle`, `PermitBatch`, `TokenPermissions`,
  `PermitTransferFrom` and `PermitBatchTransferFrom`, and the selector of the four-argument
  `approve(address,address,uint160,uint48)`.
- The marketplace contracts at `0x0000000000000068F116a894984e2DB1123eB395` and
  `0x00000000000000ADc04C56Bf30aC9d3c0aAF14dC` contain the `OrderComponents` typehash (same
  addresses and bytecode size on Ethereum mainnet).
- The older boolean permit typehash matches the `PERMIT_TYPEHASH()` of a deployed Ethereum mainnet
  token; the EIP-2612 typehash matches the reference library.

These addresses should be recorded in `config/contracts/` with this date and method.

## Requirements for the account framework (input to ADR-0001)

The modules assume the following of the host account. Each must be confirmed for the chosen
framework, and the tests rerun against it:

1. **Every privileged entry point goes through the hook or does not exist.** The hook must wrap
   `execute`, `executeFromExecutor`, `installModule`, `uninstallModule` and fallback calls, passing
   the original `msg.data`. Any other self-administration function (implementation upgrade,
   fallback handler or owner management, a native batch path) that the EntryPoint could call
   directly would bypass the policy entirely. This is the single most important item.
2. Module `onUninstall` reverts must bubble. A framework that swallows them defeats the validator's
   uninstall timelock and the escape hatch's "no uninstall while pending" rule (the hook's 48 hour
   schedule still applies if item 1 holds).
3. Standard ERC-7579 encodings: single execution `abi.encodePacked(target, value, callData)`, batch
   `abi.encode(Execution[])`, mode byte layout as in the standard. A zero target treated as the
   account itself is handled.
4. User operations must arrive through `execute`; an `executeUserOp` style entry point is refused
   by the hook (fail closed).
5. ERC-1271 must forward the original caller as `sender`; the marketplace-order rule depends on it.
6. Validator selection must not let an operation pick a validator the owner did not install.
7. Only one hook, or a multiplexer that always calls this hook.
8. Bundler rules (ERC-7562): validator storage is keyed by the account; the post-quantum verifier
   must be stateless; the P-256 precompile at `0x100` must be accepted by the bundler on chain 4663.

## Design decisions to record

1. The Quantum Switch is a 48 hour timelocked change (matching the public "deliberate, timelocked
   step"), cancellable by the classical keys only while they are still the active scheme. The
   verifier is pinned in the request and becomes the account's verifier.
2. Any change to signing key material (passkey rotation, new commitment, Quantum Switch,
   post-quantum rotation) bumps an epoch that voids every other pending request and clears any
   Second Key override.
3. ERC-1271 always needs the Second Key. The override for a Second Key that is down covers
   operations, not off-chain signatures.
4. Both ERC-1271 signatures cover the request kind and the preimage hash, so a hash-only request
   cannot be passed off for a typed one.
5. Permit-type spenders are checked against SafeSwap and the registry only. An account that opted
   out of the registry can grant permits only to SafeSwap.
6. The policy hook trusts the escape hatch executor by immutable address; the escape hatch has no
   dependency on the Second Key, the registry or the hook.
7. Two recovery roles: the validator's recovery address may start key rotations; the escape hatch
   holds its own destination address. They can be the same address at account creation; a smart
   account with a post-quantum path is recommended for both.
8. Daily caps are per asset in token units, measured by balance change, in fixed UTC days. The USD
   oracle cap is deferred and no oracle interface ships yet.
9. Native value goes only to address-book entries, plus `swap` calls to SafeSwap. Paying a contract
   (for example wrapping the native asset directly) needs that contract in the address book.
10. Module installs and uninstalls need a 48 hour schedule in the hook, usable for 7 days after it
    matures.
11. Retiring a scheme in the algorithm registry stops new adoption; existing accounts keep working
    and must request their own rotation.
12. SafeSwap attestations are per token, not per amount. Adapters are listed in the shared registry
    as `VENUE_ADAPTER`. Fees are not implemented.
13. EIP-712 domain names are module names, so no contract hard-codes the product name.
14. `SPDX-License-Identifier: UNLICENSED` is a placeholder until the owner picks a license.

## Known limitations

- Not audited. Only the test account harness has been exercised; no production framework.
- No post-quantum verifier: the interface is in place, the tests use a mock with ML-DSA-65 sizes
  that is not post-quantum. Gas for the post-quantum path is unmeasured; benchmark on the testnet
  (46630) before choosing mode B.
- The test EVM lacks the P-256 precompile, so tests use the library's Solidity fallback. Validation
  gas on chain 4663 must be measured on the testnet.
- Normal mode's new-recipient budget counts the transfer argument (checked before execution); the
  daily caps count balance changes.
- The fixed-day cap window allows up to twice the cap across midnight UTC.
- NFT `approve(spender, 0)` is recognised as a grant only for collections that report ERC-721
  through ERC-165.
- Unknown typed data, witness permits, bulk orders and hash-only requests rely on the Second Key. A
  compromised client and a compromised Second Key together can authorise a hash-only permit; that is
  the 2-of-2 limit.
- The Second Key and the recovery address are classical keys. After the switch the Second Key
  alone has no power; the recovery address can start a rotation the post-quantum key must cancel.
- WebAuthn origin, RP ID and signature counter are not checked on-chain (authenticator duty); user
  verification is required.
- Removing a hook and installing it again keeps its earlier lists.
- Losing every owner key means the recovery address first rotates a key (48 hours), then the escape
  is requested (72 hours).
- The test EntryPoint is simplified: v0.7 hash, no gas accounting, and it bubbles execution
  reverts. Real EntryPoint behaviour (v0.7, v0.8, v0.9) needs a fork or testnet run.

## Quantum Vault (added 2026-12-09)

Standalone contract `src/quantum/QuantumVault.sol` with the library `src/quantum/Lamport.sol`. It
mirrors the December 2026 approach of pairing a hash-based one-time signature with an ordinary
ECDSA signature, so funds stay safe as long as either key holds. Users opt in by moving ETH into a
vault. No owner, no admin, no upgrade, no fees. Findings of the internal audit (0 critical, 0
high, 2 medium, 5 low, 9 informational) are in
[`reviews/2026-12-09-quantum-vault.md`](reviews/2026-12-09-quantum-vault.md).

### Scheme

Textbook Lamport over keccak256 for a 256-bit digest; the encoding is in `README.md` and in
`@qi/pq-crypto`. Every spend needs `msg.sender == owner` and a Lamport signature by the key
committed for the current nonce, over a message that binds the chain id, the vault contract, the
owner, the nonce, the action, the recipient, the amount, the next commitment and the expiry. The
next commitment is installed and the nonce increased before any external call. A commitment can be
installed once per owner, ever, so a one-time key is never accepted twice; the per-owner scope means
nobody else can block a commitment by registering it first.

### Threat model and tests (`test/QuantumVault.t.sol` unless noted)

| Threat | Mitigation | Tests |
|---|---|---|
| Forged one-time signature | 512 public hashes rebuilt and checked against the commitment | `test_attack_wrongBit`, `test_attack_tamperedOthers`, `test_attack_tamperedRevealed`, `test_attack_signatureFromAnotherSeed`, `testFuzz_lamport_roundTripAndBitFlip`, `testFuzz_lamport_anyChangedWordFails` |
| Replay after rotation | Commitment rotates and nonce rises on every spend | `test_attack_replayAfterRotation` |
| Reuse of a one-time key | Next commitment non-zero and never installed before for the owner, also across a close and re-open | `test_attack_reuseOfTheSameKey`, `test_exit_reopenKeepsTheNonceAndRefusesOldCommitments` |
| Cross-chain, cross-vault, cross-owner replay | Chain id, vault address and owner in the message | `test_attack_crossChainReplay`, `test_attack_crossVaultReplay`, `test_attack_crossOwnerReplay` |
| Stale signature | Expiry checked against the block timestamp | `test_attack_expiredSignature`, `test_send_expiryBoundary`, `testFuzz_send_expiry` |
| Thief of the one-time secret | Every call must come from the owner | `test_attack_nonOwnerWithAValidSignature` |
| Changed recipient, amount, next key, expiry or action | All bound in the message | `test_attack_changedFieldsWithAnOldSignature` |
| Reentrancy | Checks, effects, interactions, plus the dependency's `nonReentrant` guard on spends and exits | `test_attack_reentrancyOnWithdraw`, `test_attack_reentrancyOnClassicalExit`, `test_send_updatesStateBeforePaying`, `test_send_receiverMayRedepositDuringWithdraw` |
| Wallet key derived by a quantum computer | Spends need the one-time key; the classical exit waits `EXIT_DELAY` and a Lamport-signed cancel stops it | `test_attack_walletKeyAloneCannotMoveFundsQuickly`, `test_exit_*` |
| Beta exposure | Per-vault cap on open, deposit and incoming transfers | `test_open_refusesSecondOpenZeroCommitmentAndCap`, `test_deposit_refusesZeroValueAndCap`, `test_send_transferRefusesMissingReceiverSelfAndReceiverCap`, `testFuzz_deposit_capHolds` |
| Funds sent to a missing vault | Deposits and transfers need an open vault; plain ETH transfers revert | `test_deposit_toMissingVaultsIsRefused`, `test_plainEthTransferIsRefused` |
| Client and contract disagree on encoding | Vectors produced by the TypeScript package, checked here end to end | `test/QuantumVaultVectors.t.sol` (3 vectors: withdraw with key 0, transfer with key 1, cancel exit with key 2) |

Invariants (`test/invariant/QuantumVault.invariant.t.sol`, three owners, every action including
re-opening after an exit): the contract balance equals the sum of vault balances; it equals
deposits minus payouts, and the payee holds exactly the payouts; no vault exceeds the cap; nonces
never go back; a pending exit exists only on an open vault and a closed vault holds nothing.

### Gas

Measured by `test_gas_quantumSend` with the Cancun schedule. Tests run isolated, so the total is a
whole transaction under Ethereum rules.

| Action | Execution | Base plus calldata (16,548 bytes) | Total |
|---|---|---|---|
| WITHDRAW to an existing account | 211,208 | 283,920 | 495,128 |
| TRANSFER_TO_VAULT | 226,403 | 283,704 | 510,107 |
| CANCEL_EXIT | 205,911 | 283,488 | 489,399 |

About 157,000 of the execution is the Lamport check in plain Solidity; most of the rest is the
new storage slot that marks the next commitment as used. An inline-assembly verifier measured
about 62,000 for the check, but the project rules ask for a written reason before assembly, and
the saving is small at this chain's gas price, so the plain version ships. How chain 4663 prices
the 16 KB of calldata (L2 intrinsic gas and the L1 data component) must be measured on the testnet
(46630) before any number is published.

### Static analysis

`forge lint src/quantum`: 3 block-timestamp (expiry and exit timelock, by design), 3
unsafe-typecast (balances bounded by a cap that fits `uint128`, timestamps to `uint64`), 2
arbitrary-send-eth (destinations chosen by the owner). Included in the table above.

### Design decisions to record

1. The vault is keyed by `msg.sender`, which is the wallet half of the hybrid; the one-time key is
   the other half.
2. A new classical exit request replaces a pending one and restarts the timer. If the wallet key
   and the one-time backup are both lost to an attacker the funds are lost either way; replacing
   at least lets an owner who lost only the backup keep pushing a thief's request back.
3. A matured classical exit must be executed within `EXIT_WINDOW` (7 days), matching the 7 day
   window for matured changes in the account modules, so a stale request cannot be used later.
4. `EXIT_DELAY` is bounded to 1 to 90 days and the cap to `uint128` in the constructor.
5. CANCEL_EXIT needs a zero recipient as well as a zero amount, a stricter rule than the brief.
6. TRANSFER_TO_VAULT to yourself and zero amounts are refused.
7. A closed vault keeps its nonce and its list of used commitments, so an old signature can never
   match again even if the owner re-opens with the same seed.
8. `vaultMessageHash` in the TypeScript package refuses requests the contract would refuse,
   because a request that reverts on chain publishes its one-time signature.

### Known limitations

- Lamport keys are one-time. Two signatures from one key over different messages reveal both
  secrets for every bit where the hashes differ, which lets anyone holding both sign some other
  messages with that key (the wallet key is still needed to submit). A signed request that reverts
  on chain makes its signature public; clients must simulate first and resend the same signature
  rather than sign a new message with the same key.
- Post-quantum strength is keccak256 preimage resistance (about 2^128 work against a quantum
  search). The wallet signature, the outer transaction and the classical exit are ECDSA.
- A quantum attacker who derives the wallet key can request classical exits repeatedly. Each must
  be cancelled with a one-time key inside `EXIT_DELAY`; the owner should then move the funds to a
  vault owned by a fresh wallet.
- The sequencer can filter transactions; a cancel that is not included before the exit matures
  does not protect the funds. No safety path relies on forced inclusion.
- Review findings M-1 (a reverted signed spend left its key current) and M-2 (every rescue needed
  gas from the owner's wallet) are fixed in vault v2: a verified key is always consumed, and spends
  can be relayed with the owner's EIP-712 signature. The client changes listed in the review are
  still needed before the app points at a vault.
- ETH only. No external audit. The Lamport verifier is code written in this repository and needs review
  by a cryptographer before it holds user funds (rules section 3).

## Not done yet

- The Python-based static analyzer and the other planned analyzers.
- Tests against the chosen account framework and a real EntryPoint, on a fork or the testnet.
- Gas benchmarks on chain 4663 for passkey and post-quantum validation.
- Session-key executor (phase 2) and an oracle-based USD cap.
- Deploy scripts for the account modules. The Quantum Vault is deployed on testnet 46630 only,
  with source verified on the testnet explorer (`config/contracts/46630.json`).
- Cryptographer review of `Lamport.sol` and testnet gas measurements for the Quantum Vault.
- Confirmation of the chain's EVM version before targeting anything newer than Cancun, and of its
  contract size limit (every contract here is under 24 KB).
