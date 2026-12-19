# Quantum Key

Status: **proposed, not approved**. Testnet only. No mainnet deployment without an external audit and the owner's
explicit yes.

## Goal

Replace the one-time Lamport keys in Quantum Vault with one reusable, hash-based key, using leanSPHINCS, the leading
candidate for post-quantum accounts on Ethereum and Arbitrum chains.

| | Today (Lamport) | Quantum Key (leanSPHINCS v0.1) |
|---|---|---|
| Signatures per key | 1 | 130,687 |
| Signature | 16,384 bytes | 6,772 bytes |
| Gas per spend | 677,880 measured | about 300,000, to be measured |

## Scope

1. **New wallets get 24 words.** Wallets with 12 words keep working and can still be imported. The derivation rule
   refuses 12 words, so those wallets use the random Quantum seed already in their backup file.
2. **`@qi/pq-crypto`: key generation, signing and local verification**, checked against the reference vectors. Derivation
   follows `wallet/key-derivation.md` in the leanSPHINCS repository.
3. **Quantum Vault v3 on testnet 46630.** It stores the 40-byte public key and calls the reference verifier at an address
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

## Open question

If key creation takes more than a few seconds on a phone, is a one-time setup with a progress bar acceptable, or should
the signer move to WebAssembly first?
