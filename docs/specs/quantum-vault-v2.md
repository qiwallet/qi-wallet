# Quantum Vault v2

Status: approved by the owner 2026-12-10. Testnet only; no mainnet deployment without an external
audit and the owner's explicit yes.

Scope: `contracts/src/quantum/QuantumVault.sol` (same contract name, updated in place), the pinned
pragma of `Lamport.sol`, `@qi/pq-crypto` and the ABI in `@qi/core`. It answers the internal review
in `contracts/reviews/2026-12-09-quantum-vault.md`. Client changes (L-2, the client half of L-1,
L-3 and L-5, and "resend or rotate") are a separate task.

## Unchanged

- `MESSAGE_TAG` stays `keccak256("QI_QUANTUM_VAULT_V1")` and the one-time key still signs
  `keccak256(abi.encode(tag, chainId, vault, owner, nonce) ++ abi.encode(action, to, amount,
  nextCommitment, expiry))`. The shared test vectors keep passing.
- Lamport verification, the per-owner list of installed commitments, the cap, the exit delay and
  window, and the absence of any admin, upgrade or fee path.

## Changes

| Finding | Change |
|---|---|
| M-1 | Once the one-time signature verifies, the key is always consumed: `nextCommitment` is installed and the nonce rises before anything else can fail. An action that cannot run is skipped with `SpendSkipped(owner, nonce, reason)` and the funds stay in the vault. Reasons: `EXPIRED` 1, `INSUFFICIENT_BALANCE` 2, `NO_RECEIVER` 3, `RECEIVER_EXITING` 4, `RECEIVER_CAP` 5, `NO_EXIT` 6, `PAYOUT_FAILED` 7. Expiry is checked after verification, so a late request only rotates the key. Reverts remain only for checks before verification that depend on the request and the owner's own vault: missing vault, unknown action, malformed recipient or amount, zero or reused `nextCommitment`. |
| M-1, M-2 | WITHDRAW pays with a low-level call that copies no return data. If the call fails, the balance is restored and the spend is skipped with `PAYOUT_FAILED`. If the callee was left with almost no gas (`gasleft() <= gasBefore / 63` after the call), the whole spend reverts with `InsufficientGas`, so a submitter cannot starve the payout to burn the key; the identical request can be sent again. |
| M-2 | `quantumSendFor(owner, ..., ownerSignature, revealed, others)` lets any address submit and pay for a spend. The owner authorizes the exact request with an EIP-712 signature (domain "Qi Quantum Vault", version "2") over `QuantumSend(address owner,uint256 nonce,uint8 action,address to,uint256 amount,bytes32 nextCommitment,uint64 expiry)`: ECDSA for an account without code, ERC-1271 otherwise. Both keys are still required. `sendTypedDataHash` returns the digest to sign. |
| L-1 | `deposit` and `depositTo` revert with `ExitPending` while an exit is waiting or executable; a transfer into such a vault is skipped with `RECEIVER_EXITING`. An expired exit no longer blocks either. |
| L-3 | `previewSend(owner, action, to, amount, nextCommitment, expiry)` runs every check of the spend except the signatures, through the same code, and returns 0 or the skip reason. It cannot predict `PAYOUT_FAILED`, which the recipient decides during the call. |
| L-4 | `exitState(owner)` returns `EXIT_NONE` 0, `EXIT_WAITING` 1, `EXIT_EXECUTABLE` 2 or `EXIT_EXPIRED` 3. The `vaultOf` comment now says `exitTo` stays set after expiry. |
| L-5 | `executeClassicalExit` raises the nonce, retiring the key that was current, so a re-open uses key index equal to the nonce. |
| I-5 | `ROTATE` (4), with zero recipient and amount, only installs the next key. `CANCEL_EXIT` follows the same field rule. |
| I-8 | `pragma solidity 0.8.39` in both files. `vaultMessageHash` in `@qi/pq-crypto` accepts `ROTATE` and refuses a WITHDRAW to the vault itself. |
| Header | NatSpec describes the two keys, the relay path, skip semantics, deposits during an exit and the honest limits. |

## Limits that remain

- A request that fails a check before verification still publishes its signature while the key
  stays current. The client must run `previewSend` and the library checks before signing.
- The gas guard catches a payout that was starved directly. A recipient contract that itself makes
  gas-sensitive inner calls can still be made to fail by a submitter who picks the gas limit; the
  funds stay in the vault and only the key is consumed.
- A recipient that always burns all its gas makes the request revert with `InsufficientGas` until
  it expires; after expiry the same request only rotates the key.
- I-9 is unchanged: the build stays on 0.8.39 with the optimizer, and v2 reaches more
  OpenZeppelin assembly (EIP-712 hashing, ECDSA, ERC-1271, the low-level call). The vault tests
  also pass with the optimizer turned off, apart from the gas budget.

## Tests

`test/QuantumVaultV2.t.sol` covers each skip reason, ROTATE, relayed spends with an EOA and an
ERC-1271 owner and their refusals, the gas guard against a reverting recipient, deposits during an
exit, `exitState`, the nonce raise on exit and a fuzz test that `previewSend` matches the spend.
`test/QuantumVaultReview.t.sol` now pins the fixed behavior for each finding. The invariant handler
adds ROTATE and relayed withdrawals; all five invariants hold.
