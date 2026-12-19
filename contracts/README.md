# Qi Wallet contracts

On-chain modules for the Qi account: a crypto-agile signature validator, a deny-by-default policy
hook, a verified contracts registry, a swap gate and an owner escape hatch. They follow ERC-4337
(account abstraction) and ERC-7579 (modular accounts), so they install on an audited modular
account rather than on an account written from zero.

Beside the account modules sits the Quantum Vault, a standalone contract that holds ETH behind the
owner's wallet plus a hash-based signature. Every spend needs both; the one backup path
that needs only the wallet (the classical exit) is timelocked and can be cancelled with the
Quantum Key.

## Status

Phase 1. **No external audit.** Quantum Vault v3 is on mainnet with a cap of 0.05 ETH per vault, by the owner's
exception to the audit rule (2026-12-19); nothing else here is. `AUDIT.md` is an
internal self-review of the account modules. The Quantum Vault has an internal audit (manual review
and security patch check, commit `03576fa`) in
[`reviews/2026-12-09-quantum-vault.md`](reviews/2026-12-09-quantum-vault.md), with reproduction
tests in `test/QuantumVaultReview.t.sol`.

| Contract | Where it runs |
|---|---|
| `QuantumVaultV3` | Chain 4663 at `0x9192B9Eb5336DD8FEeb965a083e7DF2aFd76dfd6` and testnet 46630 at `0x8fEF00A27736528381F22C27BA4336E7872763C9`, source verified; the app does not open deposits |
| leanSPHINCS verifier | `0x65af858d458f0ddD3191473930570205fA8c065F` on both chains, the authors' reference contract unchanged, code hash `0x7f4f01064748f915da5d2761162d0899c90e50e4071630be24cde7e2200375ba` |
| `QuantumVault` | v2, replaced by v3; on testnet 46630 only, at `0x8CC131857864c84b87300De4b711a4C7582585d4`, source verified on the testnet explorer (record in `config/contracts/46630.json`; v1 at `0x0b3e713f00Ef4c75dc87e7abD6a8Ac2D0DfcFb76` is retired) |
| Account modules, registries, `SafeSwap` | Nowhere; built and tested only |

The account framework that will host the modules is still being chosen; until then the tests run
against a minimal test account in `test/harness/`, which is not a production account. Post-quantum
verification is wired through an interface only: no audited on-chain ML-DSA verifier exists yet, so
none ships here and the tests use a mock. The Quantum Vault's Lamport verifier is written in this
repository and has had no review by a cryptographer, which the project rules require before any
deployment that holds user funds. This folder is under the security veto: every change carries a
risk summary.

## Scripts

| Command | What it does |
|---|---|
| `npm ci` | Installs the pinned Solidity library from `package-lock.json` |
| `npm run build` (`forge build`) | Compiles with Solidity 0.8.39, Cancun target |
| `npm test` (`forge test`) | Unit, fuzz, invariant and attack tests |
| `npm run coverage` | Coverage summary (see the full command below) |

This folder is not an npm workspace of the monorepo; run these inside `contracts/`.

## What each contract enforces

### `HybridPQValidator` (ERC-7579 validator)

Per account it stores a passkey public key (P-256), a hash commitment to an ML-DSA public key that
is never revealed until needed, the Second Key co-signer address, a recovery address and the
current signature scheme.

- **Classical scheme (mode A).** An operation is valid only with both a passkey (WebAuthn) signature
  and a Second Key ECDSA signature over the same EIP-712 digest. The digest binds the chain id, the
  validator address, the account, the user operation hash (which covers the nonce) and an expiry.
  The expiry is returned as `validUntil`, so the EntryPoint enforces it.
- **Quantum Switch.** The owner reveals the committed ML-DSA public key and proves possession with a
  post-quantum signature, checked by the verifier the algorithm registry lists for that scheme. The
  verifier is pinned at that moment. After a 48 hour timelock the account moves to the quantum
  scheme, the passkey is erased, and every path (operations, ERC-1271, overrides, cancellations)
  needs the post-quantum key plus the Second Key. A passkey or ECDSA signature alone is never enough
  again.
- **Timelocked changes.** Passkey rotation, a new ML-DSA commitment, the Quantum Switch, post-quantum
  key or algorithm rotation, a new Second Key, a new recovery address and uninstalling the validator
  all wait 48 hours, are announced by events, and can be cancelled by the account. A matured change
  must be applied within 7 days. Any change to signing key material voids every other pending
  request and any override, so nothing requested under an old key survives it.
- **Recovery.** The recovery address may start a key rotation for an account whose key is lost. The
  account can cancel it; the recovery address cannot cancel anything.
- **Second Key down.** A public override request, signed by the primary key, lets the primary key act
  alone after 48 hours. The account can cancel it. It applies to operations only, never to ERC-1271
  signatures.
- **ERC-1271 signature policy.** Every off-chain signature needs the primary key and the Second Key.
  For typed data the signature carries the EIP-712 preimage; the validator re-hashes it, requires it
  to equal the requested hash, and refuses permit-type structs (EIP-2612 permits, the older boolean
  permit, EIP-4494 NFT permits, allowance-transfer and signature-transfer permits, marketplace
  orders) unless the spender is SafeSwap or a contract the registry verifies for this account. Both
  signatures cover the kind of request and its preimage, so a co-signer cannot turn a readable
  request into a hash-only one. Unknown types and hash-only requests rely on the Second Key.

### `PolicyGuard` (ERC-7579 hook)

Decodes every single and batch execution before it runs and refuses anything outside the policy.

- `delegatecall`, unknown call types, unknown mode selectors and unknown account entry points are
  refused. Executor calls are accepted only from the escape hatch.
- `approve` and `increaseAllowance` only to SafeSwap or trusted contracts, never for the maximum
  amount; approving zero (a revoke) is always allowed. An NFT `approve(spender, 0)` is treated as a
  grant of token 0, not a revoke.
- `setApprovalForAll(operator, true)` needs the operator in the account's own operator list after a
  24 hour timelock and, unless the account opted out of the registry, verified in the registry too.
- ERC-20 transfers, NFT transfers and native value go only to address-book entries older than 24
  hours. Strict mode (the default) allows zero to anyone else; normal mode allows a small daily
  budget per asset, set by the user.
- `transferFrom` that moves the account's own tokens is refused.
- Calls with any other selector go only to registry-verified contracts or contracts the user added
  (24 hour timelock). SafeSwap accepts only `swap`.
- Per-asset daily outflow caps (token units and the native asset), measured by balance change over
  the whole execution, so a contract that pulls more than expected is caught too.
- Installing or uninstalling any module waits 48 hours.
- Loosening any setting (new entries, higher caps, normal mode, registry opt-in) waits; tightening,
  removals and revokes apply at once.

### `VerifiedRegistry`

Contracts, NFT operators and swap venue adapters verified for every account. Additions wait 48
hours, every change is an event (the public changelog), removals are immediate, and the owner is
meant to be a multisig. Each account can opt out at once and then relies only on its private lists;
opting back in waits 48 hours.

### `AlgorithmRegistry`

Lists signature schemes (`P256_PASSKEY`, `SECP256K1`, `ML_DSA_44`, `ML_DSA_65`, `SLH_DSA_128S`) and
the verifier contract for each post-quantum scheme. Adding, replacing and retiring a scheme, classical
ones included, all wait 48 hours. Accounts pin the verifier when they adopt a scheme, so a later
registry change never alters an existing account.

### `SafeSwap`

- Buying a token needs a Second Key attestation (EIP-712 over chain id, SafeSwap address, account,
  output token, rule version, nonce and an expiry at most 10 minutes away). Each nonce works once.
- Selling into a main asset (the native asset, wrapped native, the stablecoin) needs no attestation,
  so a token judged risky later can always be sold.
- The venue adapter must be listed in the registry. `minOut` is enforced on what the caller actually
  received, every amount is a balance change, and output goes only to the caller.
- The owner can revoke the attestation signer at once (buys stop, sells continue); rotating it waits
  48 hours; the minimum rule version can only rise.

### `RecoveryEscapeHatch` (ERC-7579 executor)

The account requests "move everything listed to my recovery address". After 72 hours anyone can
execute it, with no Second Key, registry or other service involved. The account can cancel during
the timelock, and events let every device warn the owner. The destination is fixed at request time,
changing the recovery address waits 72 hours, a pending escape blocks uninstalling the module, and a
reinstall waits 72 hours after an uninstall. Each transfer runs in try mode so one broken token
cannot block the rest.

### `QuantumVault` (standalone, ETH)

A vault for ETH that stays safe as long as either of two independent keys holds: the owner's
ordinary wallet (every call must come from the owner address) and a one-time Lamport signature
over keccak256 (every spend must carry one). A quantum computer that derives the wallet's ECDSA key
still lacks the one-time secret; a thief of the one-time secret still lacks the wallet. Owners opt
in by moving funds into a vault. The contract has no owner, no admin, no upgrade path and no fees.

- `open(commitment)` creates the caller's vault with the commitment of one-time key 0 and an
  optional deposit. `deposit()` funds your own vault; `depositTo(owner)` lets anyone fund an
  existing vault, which is how a transfer from another vault arrives too.
- `quantumSend(action, to, amount, nextCommitment, expiry, revealed, others)` spends with the key
  committed for the current nonce and installs `nextCommitment` as the next key, before any
  external call. Actions: `1` TRANSFER_TO_VAULT (to an existing vault, within its cap), `2`
  WITHDRAW (ETH to `to`, under a reentrancy guard), `3` CANCEL_EXIT (`to` and `amount` zero).
  The signature covers the chain id, the vault contract, the owner, the nonce, the action, the
  recipient, the amount, the next commitment and the expiry.
- A commitment can be installed only once per owner, ever, so no one-time key is accepted twice
  (including a reuse such as key A, then B, then A again).
- **Classical exit, the lost-backup safety valve.** `requestClassicalExit(to)` needs only the
  wallet. After `EXIT_DELAY` (7 days in the deploy script) the owner calls
  `executeClassicalExit()` within `EXIT_WINDOW` (7 days) to move the whole balance and close the
  vault. A new request replaces the old one and restarts the timer. Only a Lamport-signed
  CANCEL_EXIT stops it. **This path is classical:** a quantum attacker who derives the wallet key
  can request an exit too. The owner must watch for `ClassicalExitRequested` (every device should
  alert) and cancel any exit they did not request before it matures.
- A closed vault can be opened again. Its nonce continues and every earlier commitment stays
  refused.
- Caps: `MAX_VAULT_BALANCE` per vault (0.05 ETH in the deploy script for the beta), `EXIT_DELAY`
  between 1 and 90 days, both immutable.

Honest limits:

- Lamport keys are one-time. A key that signs two different messages gives away the other secret
  for every bit where the two hashes differ. A signed request that reverts on chain publishes its
  signature, so clients simulate first and, after a failure, resend the same signature while it is
  unexpired rather than signing a new message with the same key.
- The one-time key is as strong as the preimage resistance of keccak256 (about 2^128 work for a
  quantum search). The wallet signature and the outer transaction are still ECDSA, and the chain's
  sequencer can filter transactions.
- ETH only. No external audit, and the verifier has not been reviewed by a cryptographer.

## Timelocks

| Change | Delay | Cancellable by |
|---|---|---|
| Validator key, Second Key, recovery, scheme or uninstall | 48 h | account |
| Override while the Second Key is down | 48 h | account |
| Address book, user contracts, user operators, higher caps or budgets, normal mode | 24 h | account (remove) |
| Module install or uninstall (policy hook) | 48 h | account |
| Registry addition, registry opt-in | 48 h | registry owner / account |
| Algorithm registry update | 48 h | registry owner |
| SafeSwap signer rotation | 48 h | SafeSwap owner |
| Escape, recovery address change | 72 h | account |
| Quantum Vault classical exit (then 7 day window) | `EXIT_DELAY`, 7 days by default | owner, with a Lamport signature |

All time logic uses timestamps. Validation never reads the clock: timing reaches the EntryPoint
through `validAfter` and `validUntil`.

## Formats for integrators

Algorithm ids are the ASCII names right-padded to `bytes32` (for example `"ML_DSA_65"`). The
post-quantum commitment is `keccak256(abi.encode(algorithmId, keccak256(publicKey)))`.

EIP-712 domains: `HybridPQValidator` version `1`, and `SafeSwap` version `1`, each with the chain
id and the contract address.

| Type | Fields |
|---|---|
| `UserOperationApproval` | `address account, bytes32 userOpHash, uint48 validUntil` |
| `SignatureApproval` | `address account, bytes32 hash, uint8 kind, bytes32 contextHash, uint48 validUntil` |
| `SecondKeyOverride` | `address account, uint256 nonce, uint48 validUntil` |
| `PQKeyProof` | `address account, bytes32 algorithm, bytes32 commitment, uint256 epoch` |
| `SwapAttestation` | `address account, address tokenOut, uint256 ruleVersion, uint256 nonce, uint64 expiry` |

Signature layouts:

- User operation: `abi.encode(uint48 validUntil, bytes primary, bytes secondKeySig)`. In the
  classical scheme `primary` is
  `abi.encode(r, s, challengeIndex, typeIndex, authenticatorData, clientDataJSON)` with the digest
  as the WebAuthn challenge; in the quantum scheme it is
  `abi.encode(bytes publicKey, bytes signature)`. `secondKeySig` is a 65-byte ECDSA signature, or
  empty under an active override.
- ERC-1271 (after the 20-byte validator prefix the account uses for routing):
  `abi.encode(uint8 kind, bytes context, uint48 validUntil, bytes primary, bytes secondKeySig)`.
  Kind 0 is hash only with an empty context. Kind 1 is typed data with
  `context = abi.encode(bytes32 domainSeparator, bytes structPreimage)` and
  `structPreimage = abi.encode(typeHash, field1, field2, ...)`.

Quantum Vault (the client side is `lamportKey`, `lamportVerify` and `vaultMessageHash` in
`@qi/pq-crypto`, which documents the same encoding):

```
sk[i][b]   = keccak256(abi.encodePacked(bytes32 seed, uint32 keyIndex, uint16 i, uint8 b))   (client only)
pk[i][b]   = keccak256(sk[i][b])
commitment = keccak256(abi.encodePacked(pk[0][0], pk[0][1], pk[1][0], ..., pk[255][1]))
tag        = keccak256("QI_QUANTUM_VAULT_V1")
           = 0xaf4ce5255f159b84666450113460309ff031d87e07909882aa2d4b6f563549f6
m          = keccak256(abi.encode(tag, uint256 chainId, address vault, address owner, uint256 nonce,
                                  uint8 action, address to, uint256 amount, bytes32 nextCommitment,
                                  uint64 expiry))
bit_i      = (uint256(m) >> (255 - i)) & 1
revealed[i] = sk[i][bit_i],  others[i] = pk[i][1 - bit_i]
```

`messageHash(owner, nonce, action, to, amount, nextCommitment, expiry)` returns `m` on chain. The
client uses key index n for nonce n (re-opening after an exit continues from the next unused index).
A spend carries 16,384 bytes of signature, 16,548 bytes of calldata in total.

## Layout

```
src/
  interfaces/   IPQVerifier, IVenueAdapter
  libraries/    CalldataReader (bounds-checked ABI reads), TypedDataClassifier (permit detection)
  modules/      HybridPQValidator, PolicyGuard, RecoveryEscapeHatch
  quantum/      QuantumVault, Lamport (one-time signature verification)
  registry/     VerifiedRegistry, AlgorithmRegistry
  swap/         SafeSwap
script/         DeployQuantumVault
test/
  harness/      minimal ERC-4337 EntryPoint and ERC-7579 account for end-to-end tests
  mocks/        tokens (including fee-on-transfer), PQ verifier mock, honest and malicious adapters,
                vault owners and receivers that re-enter or record state
  invariant/    strict-mode, escape-hatch and Quantum Vault invariants
  utils/        shared setup, LamportSigner (test-side key derivation and signing)
  *.t.sol       unit, fuzz and attack tests; QuantumVaultVectors checks the TypeScript vectors
```

## Running the tests

Requirements: the Foundry toolchain (`forge` 1.8 or later) and Node.js for the dependency.

```
npm install
forge build --sizes
forge test
forge coverage --ir-minimum --report summary --no-match-coverage "(^test/|^lib/|^script/|node_modules)"
```

The compiler is pinned to Solidity 0.8.39 with the Cancun target. Coverage needs `--ir-minimum`
because the P-256 library does not compile with the optimizer off. The test EVM has no P-256
precompile, so tests exercise the library's Solidity fallback; chain 4663 has the precompile.

Dependencies: `@openzeppelin/contracts` 5.7.0 (npm, pinned) and `forge-std` 1.17.0 (vendored under
`lib/` from its release archive).

`QuantumVaultVectors` reads `../packages/pq-crypto/test/fixtures/lamport-vectors.json`, the only
path `fs_permissions` opens (read only). The vectors were produced by `@qi/pq-crypto`; its tests
recompute them, and the Solidity tests check derivation, message hash, signature and an accepted
spend on a vault placed at the vectors' address on chain 46630.

With `forge test --isolate`, a gas figure for a top-level call is a whole transaction under standard
EVM rules: the 21,000 base cost, calldata at 16 gas per non-zero byte and 4 per zero byte, then
execution. `test_gas_quantumSend` prints the parts. On testnet 46630 a spend measured about 678,000
gas, set by the calldata floor of EIP-7623 (10 gas per calldata token) rather than by execution;
quote that figure, not the local one.

## Deploying the Quantum Vault

Version 3 uses `script/DeployQuantumVaultV3.s.sol`, with the same settings as below. It deploys the reference verifier
through CREATE2 when the chain does not have it yet, then the vault. Run on testnet 46630 and on chain 4663 on
2026-12-19. The rest of this section is about version 2.

The script reads `MAX_VAULT_BALANCE` in wei (default
`50000000000000000`, 0.05 ETH) and `EXIT_DELAY` in seconds (default `604800`, 7 days), deploys,
and prints the address. Signing uses whatever key source forge is given (a hardware wallet or an
encrypted keystore account, never a raw key on the command line).

Testnet, chain 46630:

```
forge script script/DeployQuantumVault.s.sol:DeployQuantumVault \
  --rpc-url "$RPC_URL_46630" --chain 46630 --broadcast --account <keystore-name>
```

Mainnet, chain 4663. The project rules require an external audit, a cryptographer's review of
the Lamport verifier and the owner's explicit approval first; the script refuses chain 4663 unless
`ALLOW_MAINNET=true`:

```
ALLOW_MAINNET=true MAX_VAULT_BALANCE=50000000000000000 EXIT_DELAY=604800 \
forge script script/DeployQuantumVault.s.sol:DeployQuantumVault \
  --rpc-url "$RPC_URL_4663" --chain 4663 --broadcast --account <keystore-name>
```

RPC variables follow `config/chains/` (`RPC_URL_4663`; the testnet entry and its RPC still need
to be added there from a primary source). Publish verified source on the chain's explorer with
`forge verify-contract` and the constructor arguments `(uint256 maxVaultBalance, uint256
exitDelay)`, then record the address in `config/contracts/` with the date. The ABI for clients is
`QUANTUM_VAULT_ABI` in `packages/core/src/abi/quantumVault.ts`; regenerate it from
`out/QuantumVault.sol/QuantumVault.json` after any change to the contract.

## Disclaimer

Qi Wallet is an independent project. It is not affiliated with, endorsed by, sponsored by or
connected to any third party. All product names and marks are the property of their respective
owners. Nothing here is financial advice.
