# Quantum Vault: internal audit

| | |
|---|---|
| Date | 2026-12-09 (manual review), 2026-12-10 (security patch check, vault v2 fix review) |
| Kind | Internal audit by the project's Security role: a manual line-by-line review by two reviewers who worked separately and then checked each other's findings, plus a check of the compiler and dependencies against the latest security patches and advisories. **It is not an external audit by an independent firm**, which is still required before any mainnet deployment. |
| Scope | `src/quantum/QuantumVault.sol` (283 lines) and `src/quantum/Lamport.sol` (38 lines). The web client and `@qi/pq-crypto` were read for context; client findings are marked as such. |
| Source | commit `03576fa`; sha256 `1a59f3626b8456bd040a0793f1ac3eb3dfd001ef73a48e053bfcbf671b41b966` (vault) and `ff56dc7929801124689be9a7b80809e271741e1535a3f791be3fbe975905d4ef` (library) |
| Deployed instance | v1 (reviewed): testnet 46630 only, `0x0b3e713f00Ef4c75dc87e7abD6a8Ac2D0DfcFb76`, retired on 2026-12-10 with no funds; v2 (fix review below): `0x8CC131857864c84b87300De4b711a4C7582585d4`. v1 code hash `0x7e59b66a4b205037b51bc2cc1fd98623b8a85b6303113955a28ff4a3cd6257c1`, cap 0.05 ETH per vault, exit delay 7 days ([address book](../../config/contracts/46630.json)). No mainnet vault exists. |
| Toolchain | solc 0.8.39, optimizer 200 runs, EVM Cancun, forge 1.8.3, OpenZeppelin Contracts 5.7.0 |

## Summary

| Severity | Count | Status |
|---|---|---|
| Critical | 0 | |
| High | 0 | |
| Medium | 2 | fixed in vault v2 (commit `2c4afce`, testnet); the client's "resend or rotate" flow is still to build |
| Low | 5 | contract side fixed in v2 (L-1, L-3, L-4, L-5); client side and L-2 open |
| Informational | 9, plus 4 from the v2 review | acknowledged; I-5 and I-8 resolved in v2 |

**The cryptography and the accounting hold.** The signed message is fully domain-separated, the
Lamport verifier is correct, a one-time key is never accepted twice for an owner, effects come
before every external call, balances cannot overflow the cap, and there is no admin, upgrade or fee
path. Nobody who lacks the wallet key can move funds, and nobody who lacks the one-time key can
move them faster than the 7 day classical exit.

**The weak spots are in how the vault behaves when something fails.** A signed spend that reverts
publishes its one-time signature without consuming the key (M-1), and every rescue needs gas from
the very wallet that may be compromised (M-2). Together they mean the promise "safe as long as
either key holds" can degrade to "safe as long as the wallet key holds, plus a 7 day delay" in
the situations the vault exists for. Both have concrete fixes, listed below.

No user is exposed today. The vault runs only on testnet with a 0.05 ETH cap, and the app does not
point at any vault (`QUANTUM_VAULT.address` is unset in `apps/web/src/lib/quantum.ts`); it runs
Quantum Transfer in rehearsal mode. The deployed testnet contract is the code in scope and is not
changed by this review.

**Update 2026-12-10:** vault v2 fixes both medium findings and the contract side of L-1, L-3, L-4 and
L-5. It runs on testnet 46630 at `0x8CC131857864c84b87300De4b711a4C7582585d4`; see
[Fix review: vault v2](#fix-review-vault-v2-2026-12-10). The app still points at no vault.

Reproduction tests for every finding with on-chain behavior are in
[`test/QuantumVaultReview.t.sol`](../test/QuantumVaultReview.t.sol). They pass against the code in
scope and are written to fail once a fix lands.

## Severity scale

| Severity | Meaning |
|---|---|
| Critical | Funds can be taken or frozen by someone who holds neither key, with no precondition. |
| High | Funds can be taken by someone who holds only one key, without the owner being able to stop it, or a core property breaks for every user. |
| Medium | A core property holds only if the owner wins a race or the client behaves in a specific way, or funds can be lost under unusual conditions. |
| Low | A sharp edge that costs funds or a one-time key only together with another failure, or a client gap with no current exposure. |
| Informational | Design limits, hardening and documentation. |

## Method

1. Line-by-line reading of both files by each reviewer, against the threat model in
   [`AUDIT.md`](../AUDIT.md#quantum-vault-added-2026-12-09). The second reviewer did not see the
   first reviewer's notes.
2. The two lists were merged; each finding was checked against the code. Where the reviewers rated
   a finding differently, the higher rating is used.
3. A reproduction test for each finding with observable on-chain behavior.
4. The existing suites: 57 unit, attack and fuzz tests, 5 vector tests that tie the contract to the
   TypeScript signer, and 5 invariants (64 runs, 3,072 calls). All pass, as do the 8 new
   reproduction tests.
5. `forge lint src/quantum`: 3 block-timestamp, 3 unsafe-typecast, 2 arbitrary-send-eth, all
   triaged in `AUDIT.md`. Nothing new.
6. A security patch check of the compiler and every dependency in the deployed code, below.

Not done, and needed before mainnet: the Python-based static analyzer (not installed on the review
machine), formal verification, a cryptographer's review of `Lamport.sol`, and an external audit.

## Security patch check (2026-12-10)

| Component | In use | Newest available | Advisories and known bugs for the version in use | Result |
|---|---|---|---|---|
| Solidity compiler | 0.8.39, the newest 0.8 release (2026-11-19) | 0.9.0, a breaking release; 0.9.1 is not released yet | SOL-2026-10 `UnusedStoreEliminatorStaleOverlap` (low, fixed only in the unreleased 0.9.1); SOL-2026-9 `ABIDecodeStaticArrayMemoryAliasing` (very low, ABI coder v1 only) | Not triggered, see I-9. SOL-2026-9 does not apply: ABI coder v2 is used. |
| OpenZeppelin Contracts | 5.7.0, exact pin and lockfile | 5.7.0 is the newest final release; 5.8.0-rc.0 (2026-12-07) is a release candidate, not for production | none: the GitHub advisory database lists no advisory that affects 5.7.0; the most recent advisory for the package was fixed in 5.4.0 | Current |
| npm dependencies of `contracts/` | lockfile | | `npm audit --omit=dev`: 0 vulnerabilities | Current |
| forge-std | 1.17.0, vendored | | test-only, not part of any deployed bytecode | Not in scope |

The vault reaches these OpenZeppelin files: `ReentrancyGuard` (with `StorageSlot`), `Address.sendValue`
(with `LowLevelCall`) and `Errors`. Sources: the compiler's published release list and bug list,
the package registry and the GitHub advisory database, read on 2026-12-10.

## Findings

### M-1. A signed spend can revert after signing, publishing its one-time signature while the key stays current

**Where:** `quantumSend` (lines 145 to 162): the expiry check runs first and reverts; the key
rotation and the action are all-or-nothing. Revert sources after the signature check:
`_transferToVault` (lines 237, 238), `_credit` (line 273), `_debit` (line 280), `_withdraw`
(lines 245, 248, including a withdrawal to the vault itself, which has no `receive`), `_cancelExit`
(line 253).

**What:** a reverted transaction is still included on this chain, with its calldata. The 256
revealed secrets become public, but the nonce and the commitment do not move. The owner can resend
the identical request while it is unexpired, which is safe. After expiry, or if the failure
persists, the only way forward is to sign a different message with the same key, because rotating
a key needs a successful spend (see I-5). Two signatures from one key leave about 128 bit
positions fixed, so forging a third message costs about 2^128 classically and 2^64 with Grover's
algorithm; three signatures bring it to about 2^64 classically. The forger still needs the wallet
key to submit, which is exactly the half the vault says is not enough on its own.

Ways a spend can fail after the owner signed it, none of which the owner controls:

- anyone tops up the receiving vault with `depositTo` until the transfer would cross the cap;
- the receiver closes its vault with a classical exit;
- the recipient contract starts refusing ETH after the client simulated the call;
- the transaction is delayed past its expiry (the client signs with a 10 minute expiry).

**Client effect:** the web client avoids a second signature by refusing to sign again with a key
whose broadcast did not land, once it expires (`key_spent` in `apps/web/src/lib/quantum.ts`). That
leaves the vault with no usable one-time path in the client, `CANCEL_EXIT` included, so a later
compromise of the wallet key leads to a classical exit nobody can cancel from the app.

**Reproduced by:** `test_review_M1_thirdPartyFillsTheReceiverToTheCap`,
`test_review_M1_receiverClosesItsVault`, `test_review_M1_twoSignaturesFromOneKeySignAThirdDigest`
(signs a third digest from two public signatures alone, without the seed), and the existing
`test_send_withdrawToContractWithoutReceiveReverts`.

**Recommendation:** once a signature verifies, always consume the key. Check expiry after the
signature; then install `nextCommitment` and raise the nonce; then never revert. If the action
cannot run (expired, receiver missing or full, balance too low, no exit pending, recipient refuses
ETH), skip it, keep the funds in the vault and emit an event such as
`SpendSkipped(owner, nonce, reason)`. Keep reverts only for input the owner checks before signing
(zero or reused next commitment, unknown action). The minimum fix is a `ROTATE` action with zero
recipient and amount that cannot fail after the signature check, which the client sends right after
any failure.

**Status:** fixed in v2 (contract). The client must still offer "resend or
rotate" instead of `key_spent` before it points at a vault.

### M-2. Every rescue needs gas from the owner's wallet, which a wallet-key thief can drain

**Where:** `quantumSend`, `requestClassicalExit` and `executeClassicalExit` all act for
`msg.sender` (lines 144, 168, 178).

**What:** the cancel path exists for the case where the wallet key is compromised. In that case the
attacker can request an exit to themselves and run a sweeper that empties every wei arriving at the
owner's address, a common drainer pattern. To cancel, or to rescue the funds with a one-time-key
withdrawal, the owner must send a 16.5 KB transaction (677,880 gas measured on 46630) from that same
address. The owner has to fund it and get the cancel sequenced before the sweeper spends the funding.
A person confirming in a wallet dialog is likely to lose that race against a bot. The attacker then
waits out the 7 days and executes the exit. The one-time key still holds, but the owner cannot use
it.

**Reproduced by:** `test_attack_nonOwnerWithAValidSignature` in `test/QuantumVault.t.sol` shows that a valid
one-time signature submitted from any other address is refused, so no one else can pay for the
rescue.

**Recommendation:** a relayable entry point, for example `quantumSendFor(owner, ..., ownerSig)`,
that checks an owner ECDSA or ERC-1271 signature over the Lamport digest under a separate tag, so
any address can submit and pay gas while both keys are still required. If M-1's "skip on failure"
fix is adopted, add a minimum-gas check so a relayer cannot starve the inner call and consume the
key without paying out.

**Status:** fixed in v2 (`quantumSendFor`).

### L-1. Deposits are accepted while a classical exit is pending, and leave with the exit

**Where:** `deposit`, `depositTo`, `_deposit` (lines 119 to 126, 230 to 234), `_transferToVault`
(line 238), `executeClassicalExit` (line 185).

**What:** an exit pays the balance at execution time, not at request time, and deposits and
incoming transfers stay open during the timelock. If someone who derived the wallet key requested
the exit, anything that arrives in the next 7 days (the owner's top-ups, a third party's
`depositTo`, a transfer from another vault) goes to them unless the owner cancels in time.

**Reproduced by:** `test_review_L1_depositDuringPendingExitLeavesWithTheExit`.

**Recommendation:** refuse deposits and incoming transfers while an exit is pending, or cap the exit
at the balance recorded when it was requested. The client must refuse to deposit into a vault with
a pending exit, and must not show the deposit link for it.

**Status:** fixed in v2 (contract); client rule before the app points at
a vault.

### L-2. Client: every vault's keys come from one seed, with no chain, vault or owner input

**Where:** `@qi/pq-crypto` derives `sk = keccak256(seed, keyIndex, i, b)`; the web client keeps one
seed per browser and uses key index = vault nonce; the contract's used-commitment list is per owner
(line 67).

**What:** two accounts opened from the same browser, or the same seed used on testnet and later on
mainnet, use the same key at the same nonce over different messages. That is the two-signature case
of M-1 without any failure at all. The library's own comment says "one seed per vault"; the client
does not enforce it. The client's key-reuse guard is keyed by index only, which happens to block the
second account after the first broadcasts, and disables its one-time path.

**Recommendation:** derive a sub-seed per chain id, vault address and owner, and key the reuse guard
by all four values. A global used-commitment list on chain is possible later, but only after M-1 is
fixed.

**Status:** open. Client fix before the app points at a vault (v2 does not change it).

### L-3. A spend can only be simulated with the real signature

**Where:** `quantumSend` checks the signature (line 149) before any precondition of the action; the
client simulates with `eth_call` and the full signature, then allows a different message for the
same key if the earlier one was never broadcast.

**What:** every failed simulation followed by an edited retry hands another signature from the same
key to the injected wallet and its RPC provider. A compromised wallet extension holds the wallet key
and sees these payloads, so a few retries give it what M-1's forgery needs.

**Recommendation:** a `previewSend(owner, action, to, amount, nextCommitment, expiry)` view that
runs every check except the signature, used by the client before signing; and a client rule never to
sign a second message for a key index whose signature has left the device.

**Status:** fixed in v2 (`previewSend`); client rule before the app points at a vault.

### L-4. An expired exit still looks pending

**Where:** `executeClassicalExit` (line 183), `vaultOf` and its comment (lines 212 to 214),
`_cancelExit` (line 253).

**What:** after `EXIT_WINDOW` the exit can no longer execute, but `exitTo` and `exitExecutableAt`
stay set until the owner cancels or replaces it, and the comment on `vaultOf` says `exitTo` is zero
when no exit is pending. Monitors would keep alarming, and the owner may spend a one-time key and
about 680,000 gas cancelling an exit that can no longer run.

**Reproduced by:** `test_review_L4_expiredExitStillShowsAsPending`.

**Recommendation:** an `exitState(owner)` view (none, waiting, executable, expired) and a corrected
comment. Clients compare the time with `exitExecutableAt + EXIT_WINDOW`.

**Status:** fixed in v2 (`exitState`); client still to read it.

### L-5. Client: a closed vault cannot be re-opened

**Where:** the client opens every vault with key 0 and assumes key index = nonce; the contract keeps
the nonce across a close and refuses commitments it has seen (lines 104 to 117, 185 to 189).

**What:** after a classical exit, re-opening with the same seed reverts (`CommitmentReused`), and
re-opening with another seed breaks the key-index rule, so the client finds no usable key. No funds
are at risk: a closed vault holds nothing.

**Recommendation:** in the contract, raise the nonce on exit so the never-used key is skipped and a
re-open uses key `nonce`; in the client, open with `lamportKey(seed, nonce)`.

**Status:** contract side fixed in v2 (the exit raises the nonce); client still open.

### I-1. The classical exit is the quantum-weak path

`requestClassicalExit` (lines 167 to 174) needs only the wallet key. Someone who derives it can
request an exit at any time and request again after each cancel, and each cancel consumes a
one-time key and must be included within `EXIT_DELAY` on a chain whose sequencer can filter
transactions. A new request also replaces a pending one and restarts its timer, so the wallet alone
can postpone or redirect an exit; the contract comment says only a Lamport cancel stops one. This is
the documented design (`AUDIT.md`, design decision 2). The client must alert on every
`ClassicalExitRequested`, and after the first unexpected one the safe response is a one-time-key
withdrawal of the whole balance to a fresh wallet, not repeated cancels.

### I-2. Timelocks rely on the sequencer's timestamps

The sequencer sets `block.timestamp` within bounds the chain's inbox contract enforces, so a block
can carry a time that lags or slightly leads real time. Against a 7 day delay and window this is
small; an expiry of a few minutes can fail unexpectedly (see M-1). The bounds of chain 4663 were not
read for this review. Expiries of an hour or more are recommended.

### I-3. The cap is per vault, and anyone can fill a vault to it

`MAX_VAULT_BALANCE` (line 63) limits each vault, not the contract, so it is not a global exposure
limit for the beta. Anyone can fill another vault to the cap with `depositTo` at the cost of the
gift, which blocks the owner's top-ups and incoming transfers and is one trigger of M-1.

### I-4. ETH forced into the contract is stuck

ETH sent by `selfdestruct` or similar bypasses the deposit checks. It is credited to no vault and
nothing can move it. Per-vault accounting is not affected. Reproduced by
`test_review_I4_forcedEthIsStuckButHarmless`.

### I-5. Rotating a key needs a spend of at least 1 wei

`_debit` refuses zero (line 278) and `CANCEL_EXIT` needs a pending exit, so there is no rotate-only
action; an owner who suspects their backup must withdraw at least 1 wei to rotate. Reproduced by
`test_review_I5_rotationNeedsASpendOfOneWei`. The `ROTATE` action from M-1 resolves it.

### I-6. A wallet-key holder can re-open a closed vault with their own one-time key

After an exit, `open` (line 107) accepts any fresh commitment from the wallet. Later deposits to that
owner, including through a saved deposit link, then fund a vault whose one-time key belongs to
whoever re-opened it. Reproduced by `test_review_I6_walletKeyHolderReopensAClosedVault`. Before showing a
deposit link, the client should check that the vault's commitment comes from its own key.

### I-7. Lamport public keys have no per-key tweak

`pk = keccak256(sk)` (`Lamport.sol` line 32) puts every revealed public hash from every user into
one pool of preimage targets, which speeds up a multi-target search by the logarithm of the pool
size: negligible at 256 bits. Tweakable hashes that bind owner, key index and position would remove
it; to be raised in the cryptographer review. Gas only: `abi.encodePacked(publicKey)` (line 36)
copies 16 KB in memory before hashing.

### I-8. Housekeeping

- Floating `pragma solidity ^0.8.28` in both files; the build pins 0.8.39 in `foundry.toml`. Pin
  the pragma in the next version.
- The TypeScript `vaultMessageHash` does not refuse a withdrawal to the vault itself, which always
  reverts (an M-1 trigger).
- `AUDIT.md` still said nothing was deployed, although the testnet deployment is recorded in the
  address book. Fixed with this review.

### I-9. Compiler optimizer bug with no released fix

SOL-2026-10 (`UnusedStoreEliminatorStaleOverlap`, low) affects every compiler from 0.8.13 to 0.9.0
when the Yul optimizer runs, which it does in this build. The bug can drop a storage or memory write
that depends on a reassigned variable or on a variable declared inside a loop. With the legacy
pipeline used here, the Yul optimizer only touches inline assembly and generated helpers, not the
vault's Solidity code. The vault has no inline assembly; the assembly it reaches in OpenZeppelin is
single-statement blocks (`call`, `returndatasize`, `returndatacopy` with `revert`, one storage
slot read or write) with no loops and no reassigned variables, so the trigger pattern is absent. As
a differential check, the 70 functional vault tests were also run on a build with the optimizer
turned off: all pass (only the gas-budget test fails, as expected without the optimizer).

**Recommendation:** compile the next vault version with 0.9.1 or later once released, or with the
Yul optimizer turned off.

## Checked and found sound

- **Domain separation.** The digest is two `abi.encode` blocks of static words, equal to one
  ten-field encoding with no ambiguity. It binds `MESSAGE_TAG`, the runtime `block.chainid`, the
  vault address, the owner, the nonce, the action, the recipient, the amount, the next commitment and
  the expiry, and matches the TypeScript encoder through the vector tests.
- **Replay.** Rotation in the same transaction plus a per-owner list of installed commitments stop
  replay after rotation, after a close and re-open, across chains, across vaults and across owners. A
  thief of the one-time secret alone cannot submit anything.
- **Lamport verification.** Bits are read most significant first, matching the client. `shownAt ^ 1`
  is the other slot of each pair; indexes stay in 0 to 511 and fixed-array bounds checks still apply
  inside `unchecked`; every one of the 512 slots is written once; the commitment hashes exactly
  16,384 bytes. Fixed-size calldata arrays leave no length tricks, and the ABI decoder rejects dirty
  narrow types.
- **Order of effects.** Signature, rotation and nonce, balance changes, then the external call, under
  `nonReentrant` for spends and exits. Re-entering the unguarded functions only sees consistent
  state. OpenZeppelin `sendValue` checks the result.
- **Exit timelock.** The delay is bounded to 1 to 90 days, `executableAt` is only ever set later, the
  window is inclusive at both ends, and execution clears all state before paying.
- **Arithmetic.** Balances stay at or below a cap the constructor bounds to `uint128`; the `uint64`
  casts and the nonce increment cannot overflow in practice.
- **Access control.** Every state change acts for `msg.sender`; `depositTo` only adds funds to an
  open vault; plain ETH transfers revert. No owner, admin, pause, upgrade, `delegatecall`,
  `selfdestruct` or fee path exists.
- **Front-running.** The chain has no public mempool and orders first come, first served; signatures
  are bound to the sender, so the sequencer or an RPC provider can delay or filter, not redirect.

## Fix review: vault v2 (2026-12-10)

| | |
|---|---|
| Kind | Manual review of the whole v2 contract by the Security role, plus the reproduction tests above turned into regression tests and new tests for every fix. Not an external audit. |
| Source | commit `2c4afce` (`QuantumVault.sol` v2; `Lamport.sol` pragma only), tests `0f90c3f` and the exact-bytes ERC-1271 test added with this review |
| Deployed instance | testnet 46630 only, `0x8CC131857864c84b87300De4b711a4C7582585d4`, deploy tx `0xd17f70ce5c4eb0b0b29b03bb7812e76bd6e053ef7f63bfa9e95d4bab5eeec0fb`, block 163,217,699. Runtime code (8,595 bytes) equals the build artifact with the 13 immutable slots masked; source verified on the testnet explorer (partial match, expected with `bytecode_hash = "none"`) |
| Tests | forge: vault suites 98 (incl. 11 review regressions and 25 v2 tests), invariant suite 5 invariants, 283 in total; `@qi/pq-crypto` 28, `@qi/core` 80; an end-to-end run on testnet with 40 checks ([address book](../../config/contracts/46630.json)) |

| Finding | Change in v2 | Status |
|---|---|---|
| M-1 | Once the one-time signature verifies, the key is consumed whatever happens next. An action that cannot run (expired, low balance, no receiver, receiver exiting or full, no exit, payout refused) emits `SpendSkipped(owner, nonce, reason)` and the ETH stays. Expiry is checked after verification. The reverts left before verification depend only on the request and the owner's own vault, and `previewSend` runs the same checks. | Fixed (contract). Client "resend or rotate" to build. |
| M-2 | `quantumSendFor` lets any address submit a spend the owner authorized with an EIP-712 signature (ECDSA, or ERC-1271 for a contract account). Both keys are still required; the nonce in the typed data stops replay after rotation. | Fixed. The testnet run relayed a withdraw with no gas from the owner. |
| L-1 | Deposits revert with `ExitPending` while an exit is waiting or executable; transfers in are skipped with `RECEIVER_EXITING`. | Fixed (contract). |
| L-3 | `previewSend` runs every check of the spend except the signatures. | Fixed (contract); the client must call it before signing. |
| L-4 | `exitState` returns none, waiting, executable or expired. | Fixed (contract). |
| L-5 | The exit raises the nonce, so a re-open uses key index equal to the nonce. | Fixed (contract); client open. |
| I-5 | `ROTATE` (action 4) changes only the key. | Resolved. |
| I-8 | Pragma pinned to `0.8.39`; the TypeScript signer refuses a withdrawal to the vault. | Resolved. A transfer to the owner's own vault is still signable and is skipped on chain (`NO_RECEIVER`). |
| I-9 | Still solc 0.8.39 with the optimizer (0.9.1 is not released). See below. | Acknowledged; not triggered in the deployed code. |

**I-9 in v2.** v2 reaches more OpenZeppelin assembly. The blocks in `ECDSA`, `MessageHashUtils`,
`LowLevelCall` and `ShortStrings` have no loops and assign each variable once. The ERC-1271 block
in `SignatureChecker` (calldata variant) writes memory that depends on `length` and then reassigns
`length`, which is the textual trigger pattern of SOL-2026-10. It was checked on the optimized
build, the same settings as the deployed code: `test_relay_erc1271ReceivesTheExactSignatureBytes`
sends signatures of 65, 97 and 128 bytes through a contract owner that accepts only the exact bytes,
and a one-bit change is refused. All three pass, so the copy and its padding survive optimization.
The functional vault tests also pass with the optimizer turned off. Only contract-account owners
use that path; the app's owners are ordinary wallets (the ECDSA path, with no memory writes).

**New observations in v2.**

- **V2-1 (informational). Relayed spends take the account's word for the wallet half.** For an
  ERC-1271 owner or an EIP-7702 delegated wallet, the wallet half of a relayed spend is whatever
  the account's `isValidSignature` accepts, which can be looser than what the account allows for
  its own transactions (session keys, for example). The one-time key is still required.
- **V2-2 (informational). A failed payout restores the balance after the external call.** This
  departs from "external call last". It is safe because a failed call is rolled back entirely and
  spends run under `nonReentrant`; a reentrant spend during a payout becomes a `PAYOUT_FAILED`
  skip.
- **V2-3 (informational). The submitter picks the gas.** A payout starved directly reverts with
  `InsufficientGas` so the same request can be resent. A gas-sensitive recipient that fails inside
  its own calls under a chosen gas limit is skipped instead: the key is consumed and nothing moves.
  That is griefing, not theft; the owner signs again with the next key. A recipient that burns all
  gas blocks the request until it expires, after which it only rotates the key.
- **V2-4 (informational). Replays and pre-checks.** A replayed signature now reverts with
  `CommitmentReused`, because commitments are checked before verification. A request that fails a
  pre-verification check still publishes its signature without consuming the key, which is why
  `previewSend` covers those checks and the client must call it.

`MESSAGE_TAG` stays `QI_QUANTUM_VAULT_V1`: every digest also binds the vault address, so a v1
signature cannot be replayed on v2. Keys must still be derived per vault in the client (L-2).

## Next steps

1. Done 2026-12-10: vault v2 with the contract fixes, regression tests and a testnet deployment
   (see the fix review). Compile with solc 0.9.1 or later once released (I-9).
2. Client fixes before the app points at the v2 vault: per-vault key derivation (L-2), `previewSend`
   before signing (L-3), `exitState` (L-4), open with `lamportKey(seed, nonce)` (L-5), no deposit
   link during an exit (L-1), the "resend or rotate" flow and an optional relayer.
3. Cryptographer review of `Lamport.sol`, the Python-based static analyzer in CI, then an external
   audit before any mainnet deployment.
