# Quantum Key

Status: **approved by the owner on 2026-12-19 and built.** The vault is deployed on testnet 46630 and on chain 4663.
The owner set aside the rule that asks for an external audit before a mainnet deployment, for this contract only. The
owner then approved deposits in the app, with the missing external audit in view.

## Goal

Replace the one-time Lamport keys in Quantum Vault with one reusable, hash-based key, using leanSPHINCS, the leading
candidate for post-quantum accounts on Ethereum and Arbitrum chains.

| | Today (Lamport) | Quantum Key (leanSPHINCS v0.1) |
|---|---|---|
| Signatures per key | 1 | 130,687 |
| Signature | 16,384 bytes | 6,772 bytes |
| Gas per spend | 677,880 measured | 294,230 to 299,720 measured on chain 4663 |

## Scope

1. **New wallets get 24 words.** Wallets with 12 words keep working and can still be imported. The derivation rule
   refuses 12 words, so those wallets use the random Quantum seed already in their backup file.
2. **`@qi/pq-crypto`: key generation, signing and local verification**, checked against the reference vectors. Derivation
   follows `wallet/key-derivation.md` in the leanSPHINCS repository.
3. **Quantum Vault v3 on testnet 46630, then on chain 4663.** It stores the 40-byte public key and calls the reference verifier at an address
   whose code hash is pinned. The nonce, two-key rule, skip semantics, relay path and exit delay stay as in v2.
4. **Rehearsal in the app**, as with v2.

## Security rules

- The message binds tag, chain id, vault, owner, nonce, action, recipient, amount and expiry.
- The message is 40 bytes: `keccak256(0x00 ++ data)` followed by the first 8 bytes of `keccak256(0x01 ++ data)`.
- The wallet counts signing requests and moves to the next key well before the limit. After a restore it always moves to
  the next key, because the count is lost.
- Every signature is verified on the device before it is sent.
- The verifier is pinned per vault version. A change in the scheme means a new vault version, never a switch in place.
- Keys and seeds never leave the device.

## Done when

- The signer matches every reference vector.
- Tests refuse a changed field, a replay on another chain, vault or nonce, a wrong key and a malformed signature.
- The v2 suite and invariants pass on v3.
- Gas is measured on testnet, and key creation and signing are timed on a mid-range phone.

## Limits

- The scheme is under audit and its authors advise against production use. It may change.
- The account itself and the transaction that carries a spend still use ECDSA.
- The wallet-only exit stays, so a stolen wallet key can start one. The owner has the exit delay to cancel it.

## Results (2026-12-19)

- All five published signatures and the three published phrase keys are reproduced byte for byte.
- 329 contract tests pass, 46 of them for version 3, with 3,072 random calls in its invariant run.
- The same live run passes 19 of 19 checks on testnet 46630 and on chain 4663 with real ETH. Nine of them are attacks
  the vault refuses; one is an expired request that moves nothing.
- Key creation takes about 0.65 s on the development laptop and runs in a worker with progress, so WebAssembly is not
  needed. **Not timed on a phone yet.**
- Rehearsals derive their key from an account of their own, so practice never counts against a vault key.

## Deposits in the app

- Run through the app screens on testnet 46630 first: open, deposit, send, new key, exit and cancel, a restored device and
  two accounts. The exit after 7 days ran on a local chain with the deployed bytecode.
- `QUANTUM_VAULT.deposits` in `apps/web/src/lib/quantum.ts` stops new deposits while every open vault stays usable.
