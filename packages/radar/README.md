# @qi/radar

Quantum Radar: the free address exposure check behind `GET /api/radar/:address`. For any address it
reads, per chain, whether the public key is already on chain, whether the account is delegated through
EIP-7702, which approvals are still active and whether look-alike addresses have tried to poison its
history, then turns that into three risk scores and a list of findings. No connection and no signature
are needed, and the API never stores or logs the address checked.

Chains 4663, 1, 8453 and 42161 are read by default (`RADAR_CHAINS`), in parallel with a per-chain
budget of 4 s, so one address answers in about 4 s with slow chains marked instead of waited for.

## Scripts

| Script | What it does |
|---|---|
| `npm run typecheck -w @qi/radar` | Type-checks the package |
| `npm test -w @qi/radar` | Runs the Vitest suite against a fake chain |

## Key exports

| Export | Purpose |
|---|---|
| `createRadar(options)` | Builds the checker the API calls; `check(address)` returns a `RadarReport` |
| `SCORE_WEIGHTS`, `quantumScore`, `drainScore`, `approvalScore` | The public scoring method below |
| `buildFindings` | Turns chain reports into finding codes with severity and category |
| `approvalPairs`, `TOPICS` | Approval log parsing for allowances, operator approvals and allowance-contract permits |
| `findPoisoning` | Look-alike detection over outgoing and incoming transfers |
| `RadarReport`, `ChainReport`, `Finding`, `ApprovalItem`, `PoisoningSuspect` | Report types, matching `docs/specs/api.md` |

## Per chain

| Field | How it is read |
|---|---|
| `nonce`, `publicKeyExposed` | `eth_getTransactionCount`; a non-contract account with nonce above 0 has signed, so its public key is on-chain |
| `accountType`, `delegate` | `eth_getCode`: empty is `eoa`, `0xef0100` plus 20 bytes is `delegated` (EIP-7702), anything else `contract`; the delegate is `known` when it is in the chain's verified list in `config/chains/<id>.json` |
| `approvals` | `Approval`, `ApprovalForAll` and allowance-contract `Approval`/`Permit` events for the owner topic from the logs source, then current `allowance`, `isApprovedForAll` and allowance-contract `allowance` through one batched multicall; only non-zero, unexpired permissions are listed |
| `poisoning` | outgoing and incoming token transfers: incoming transfers from, or zero-value outgoing transfers to, an address that shares its first and last 4+ hex characters with an address the owner actually paid |

The logs source is an archive RPC (`ARCHIVE_RPC_URL_<id>`, optional `ARCHIVE_LOGS_MAX_RANGE_<id>`)
or an explorer's logs API (`EXPLORER_API_URL_<id>`, `off` disables). Without one, approvals and
poisoning are `unavailable`. A capped history is `partial`. Unavailable data is reported, never
guessed.

## Scores (0 best, 100 worst)

Weights are part of the public method; changing one is a versioned change.

**Quantum**
- every readable chain is a contract account: 20
- account with a key that has never signed on these chains: 25
- key exposed on 1 chain: 60, plus 10 per further chain, at most 90
- EIP-7702 delegated on any chain: plus 10 (the original key keeps full control and cannot rotate)

**Drain** (sum, at most 100)
- unknown EIP-7702 delegate on any chain: 100
- known delegate: 15
- each unlimited approval to an unknown spender: 20 (at most 60)
- each operator approval to an unknown operator: 25 (at most 50)
- any poisoning suspect: 20

**Approval** (sum, at most 100)
- unlimited, unknown spender 25; unlimited, known spender 10
- limited, unknown spender 8; limited, known spender 2
- operator approval, unknown 30; known 10

Known spenders are the verified contracts in `config/chains/<id>.json` (`knownSpenders`).

## Disclaimer

Qi Wallet is an independent project. It is not affiliated with, endorsed by, sponsored by or
connected to any third party. All product names and marks are the property of their respective
owners. Nothing here is financial advice.
