# API contract (v1)

One Node service (`apps/api`, Fastify) serves the JSON API under `/api` and the built web app
(`apps/web/dist`) for every other path. Chain reads happen here, never in the browser.

Public base URL: `https://qiwallet.tech`, so the API is `https://qiwallet.tech/api`. With
`CANONICAL_HOST=qiwallet.tech`, requests for `www.qiwallet.tech` or the platform address
(`*.up.railway.app`) are redirected there with the path kept: 301 for GET and HEAD, 308 for other
methods. `/api/health` is never redirected, so the platform health check keeps working.

All user-facing text is returned as a **code plus params**, never as prose. The web app owns the
display strings. Codes are stable, `snake_case`, and listed in `packages/core/src/codes.ts`.

Privacy: the service never stores or logs a checked address. Logs carry route, status and
duration only. Rate limits are listed per route in [Rate limits](#rate-limits). Radar and token
responses are cached in memory for at most 60 s, and every `/api` JSON response is sent with
`cache-control: no-store` and `referrer-policy: no-referrer` (logo images are the one cached
exception).

Errors (added 2026-12-08, completed 2026-12-09): every error is
`{ "error": { "code": "error_...", "params": {} } }` with one of these statuses:

| Status | Code | When |
|---|---|---|
| 400 | `error_invalid_address` | An address path parameter is not 20-byte hex |
| 400 | `error_invalid_request` | Any other invalid parameter, query or body |
| 400 | `error_amount_out_of_range` | `POST /api/bridge/quote`: the amount is below the origin chain's minimum or above 10 ETH |
| 400 | `error_signature_invalid` | `POST /api/referral/claim`: the signature does not match the address and the claim message |
| 400 | `error_self_referral` | `POST /api/referral/claim`: the code belongs to the claiming address |
| 400 | `error_code_unknown` | `POST /api/referral/claim`: no address has registered this code |
| 404 | `error_not_found` | Unknown route, unlisted or untradable token, no logo, unknown campaign round |
| 409 | `error_already_claimed` | `POST /api/referral/claim`: this address has already claimed an invite |
| 422 | `error_quote_unavailable` | Launchpad quote or swap: the pool quoter reverts or returns zero; bridge quote: the provider refuses the route |
| 429 | `error_rate_limited` | Over the route's limit |
| 500 | `error_internal` | Unexpected failure |
| 502 | `error_upstream_unavailable` | `POST /api/bridge/quote`: the provider's route fails validation |
| 503 | `error_upstream_unavailable` | The chain RPC, the market feed or the bridge provider did not answer |

## GET /api/health

```json
{
  "ok": true,
  "version": "0.1.0",
  "chains": { "4663": { "ok": true, "block": 132987820 } },
  "launchpad": { "count": 5210, "done": true, "latestBlock": 132987815, "byVersion": { "v1": 3120, "v2": 1890, "v3": 200 }, "feedAt": 1796804360 }
}
```

`chains` has one entry per configured Radar chain; `ok` follows chain 4663. A chain that does not
answer within 3 s shows `{ "ok": false, "block": null }`. Cached for 15 s. Not rate limited. On a
server that runs its background readers on demand, the chains are read only while the app is in use:
otherwise `chains` repeats the last reading, or is empty before the first one, and `ok` is true.

`launchpad` is the token index: `count` launches discovered (including those whose metadata has
not been read; it is read for new launches, and for any other when it trades or is asked for), `done` once the backfill has reached the earliest launch factory, `latestBlock` the
highest block scanned (null before the first scan), `byVersion` launches per launchpad generation,
and `feedAt` the unix seconds of the last market feed page applied (null when the feed is off or
has not answered).

## GET /api/radar/:address

Address exposure check across EVM chains: 4663, 1, 8453, 42161 (configurable). No connect, no
signature.

```json
{
  "address": "0x...",
  "checkedAt": "2026-12-08T10:00:00.000Z",
  "partial": false,
  "scores": { "quantum": 80, "drain": 20, "approval": 55 },
  "chains": [
    {
      "chainId": 4663,
      "name": "chain 4663",
      "ok": true,
      "nonce": 12,
      "publicKeyExposed": true,
      "accountType": "eoa",
      "delegate": null,
      "approvals": {
        "status": "ok",
        "items": [
          {
            "token": "0x...", "symbol": "USDG", "spender": "0x...",
            "kind": "erc20", "amount": "unlimited", "knownSpender": false
          }
        ]
      },
      "poisoning": { "status": "unavailable", "suspects": [] }
    }
  ],
  "findings": [
    { "code": "quantum_key_exposed", "severity": "attention", "category": "quantum", "params": { "chains": "4663, 1" } }
  ]
}
```

- `accountType`: `eoa`, `contract` or `delegated` (EIP-7702 code prefix `0xef0100`).
- `delegate`: `{ "address": "0x...", "known": true, "label": "reference 7702 account" }` or null.
  An unknown delegate is a `blocked` finding (`delegation_unknown`).
- `status` on approvals and poisoning: `ok`, `partial` (the source capped the history, so items
  may be missing) or `unavailable` (data source missing or timed out). Unavailable data is reported,
  never guessed.
- `partial` (added 2026-12-08): true when any chain is not `ok` or any status is not `ok`. The
  whole check answers within about 4 s; slow chains are cut off and marked.
- A chain that could not be read has `ok: false` and `null` for `nonce`, `publicKeyExposed`,
  `accountType` and `delegate`.
- `name` is a neutral label (`chain <id>`); the web app maps ids to display names.
- Approval `kind`: `erc20` (allowance), `nft_all` (`setApprovalForAll` operator) or `allowance_contract`
  (allowance-contract allowance that has not expired). `amount`: raw units as a decimal string,
  `unlimited` (at or above 2^128, or the uint160 maximum) or `all` for `nft_all`. `symbol` may be
  null.
- Poisoning suspect: `{ "address": "0x...", "imitates": "0x...", "token": "0x...", "zeroValue": true }`,
  an address sharing the first and last 4 or more hex characters with an address the owner paid.
- Finding codes: `quantum_key_exposed`, `quantum_key_not_exposed`, `account_contract`,
  `delegation_known`, `delegation_unknown`, `approval_unlimited_unknown`,
  `approval_unlimited_known`, `approval_limited_unknown`, `approval_nft_all_unknown`,
  `approval_nft_all_known`, `approvals_none`, `approvals_partial`, `approvals_unavailable`,
  `poisoning_suspects`, `poisoning_none`, `poisoning_unavailable`, `chain_unavailable`. Score
  weights are in `packages/radar/README.md`.
- Scores are risk scores, 0 is best, 100 is worst. Severity is one of `safe`, `attention`,
  `blocked`.

## GET /api/token/:address

Risk Engine verdict for a token on chain 4663. Verdicts are cached for 60 s; `?fresh=1` asks for a
new scan (the Scan again button), and a verdict younger than 10 s is reused instead of starting
another.

```json
{
  "chainId": 4663,
  "token": { "address": "0x...", "name": "...", "symbol": "...", "decimals": 18, "totalSupply": "1000000000000000000000000000" },
  "verdict": "REJECT",
  "origin": "manual",
  "ruleVersion": "2026.12.6",
  "checks": [
    { "id": "code_present", "status": "pass", "code": "check_code_present", "params": {} },
    { "id": "proxy", "status": "pass", "code": "check_not_proxy", "params": {} },
    { "id": "owner", "status": "fail", "code": "check_owner_active", "params": { "owner": "0x..." } },
    { "id": "honeypot", "status": "pass", "code": "check_transfer_sim", "params": { "buyCostBps": 400, "sellCostBps": 400, "buyTaxBps": 0, "sellTaxBps": 0 } },
    { "id": "holders", "status": "unavailable", "code": "check_holders_unavailable", "params": {} }
  ],
  "reasons": ["check_owner_active", "check_holders_unavailable"],
  "checkedAt": "2026-12-08T10:00:00.000Z",
  "cachedUntil": "2026-12-08T10:01:00.000Z"
}
```

- `status`: `pass`, `fail`, `warn`, `unavailable`, `skipped`. **PASS only when every mandatory check
  passes.** `unavailable` on a mandatory check is a REJECT (fail closed).
- `origin` (rules 2026.12.3): `launchpad` when the bytecode matches an official launch template and the
  template's own proof holds on chain (factory provenance, curve back-pointer, hook, or a live factory
  pool), or when the token was admitted from a verified launch event of a known launch factory. In the
  second case `template` passes with `check_launch_factory` (param `template` when a recorded template
  still matched) and a failing `proxy`, `owner` or `selectors` result is reported as `warn`. `main_asset`, `manual` for any other contract, `unknown`
  when there is no code or it cannot be read. For `launchpad` tokens, `holders`, `clone_ticker` and
  `snipe_exemptions` are not mandatory: a result that would fail is reported as `warn` with the same
  code and params, and a `honeypot` simulation that cannot run is not mandatory either. A measured trap
  (blocked transfer or tax above the limit) still rejects. `manual` tokens keep every check mandatory.
- Main assets (ETH, WETH, USDG and the stock tokens, by address) return `verdict: "PASS"` with
  check `main_asset`. ETH is addressed as `0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE` (or the zero
  address) and has `totalSupply: null`.
- `token` fields `name`, `symbol`, `decimals` and `totalSupply` are null when the contract does
  not answer.
- Check ids: `code_present`, `main_asset`, `template`, `proxy`, `owner`, `selectors`,
  `honeypot`, `holders`, `snipe_exemptions`, `clone_ticker`. A `skipped` check is not mandatory
  (for example `snipe_exemptions` on a token that did not launch on venue 1, or the contract checks
  that a matching launch template covers).
- `honeypot` params: `buyCostBps` and `sellCostBps` (everything a trade loses, the token's pool included, compared
  with the tax limit), `buyTaxBps` and `sellTaxBps` (the token's own transfer tax), `holder` (which real holder the probe stood in
  for), plus `curveFeeBps`, `creatorTaxBps`, `snipeTaxBps` while a venue 1 token is on its curve.
- `holders` params: `top10Bps`, `thresholdBps`, `holders`, `clustered`, `source`. Sources are tried in
  order (rules 2026.12.3): `chain_index` (the api's own Transfer index, complete, with funding clusters),
  `explorer_holders` (the explorer's paged holder list; `holders` is then the explorer's total holder
  count and `clustered` is false), then the archive logs (`source` is the logs kind). While the index is
  still reading a token's history (a listed token from its launch block, any other token from block 0)
  and no other source answered, the check is `unavailable` with
  `check_holders_indexing` and param `progress` (percent) when known; otherwise
  `check_holders_unavailable`.

## Launchpad tokens

Every launch of launchpad V1, V2 and V3 on chain 4663, indexed by the api from verified launch
events. Types live in `apps/api/src/launchpad/types.ts`.

### GET /api/launchpad/tokens

Query parameters (anything else, or an out-of-range value, is 400 `error_invalid_request`):

| Parameter | Values | Default |
|---|---|---|
| `sort` | `new` (newest launch block first), `top` (market cap, then newest), `movers` (largest absolute 1-hour change, then market cap) | `new` |
| `q` | Up to 64 characters, trimmed. Matches an address prefix or a name or symbol substring, case-insensitive | none |
| `limit` | 1 to 100 | 50 |
| `offset` | 0 to 1,000,000 | 0 |

```json
{
  "updatedAt": 1796804360,
  "ethUsd": 1434.6,
  "indexing": { "done": true, "scannedFrom": 20946783, "latestBlock": 132987815, "count": 5210, "byVersion": { "v1": 3120, "v2": 1890, "v3": 200 } },
  "total": 5210,
  "tokens": [
    {
      "address": "0x...",
      "name": "...",
      "symbol": "...",
      "logo": "https://...",
      "createdAt": 1796804000,
      "createdBlock": 132980000,
      "deployer": "0x...",
      "pairToken": "0x0000000000000000000000000000000000000000",
      "version": 2,
      "stage": "pool",
      "curveProgress": null,
      "tradable": true,
      "priceEth": 0.0000000214,
      "priceAt": 1796804355,
      "marketCapEth": 21.4,
      "liquidity": "123456789012345678",
      "liquidityEth": 3.1,
      "change1h": 12.5
    }
  ]
}
```

- `updatedAt`: unix seconds of the last price refresh, null before the first one. Prices are read
  once an hour, when a request asks for them; quotes and swaps read their pool at that moment.
  `ethUsd` uses the same reading as `/api/price/eth`. `total` counts every match before `limit` and
  `offset`.
- `indexing`: backfill progress. `scannedFrom` is the lowest block scanned so far, `latestBlock`
  the highest, both null before the first scan.
- `logo`: the recorded logo URL (the token's on-chain metadata first, else the market feed's image),
  or null. Clients never load it directly; they use `GET /api/launchpad/logo/:address` when `logo` is
  not null and fall back to initials.
- `createdAt`: unix seconds of the launch block, from the market feed or the block header; `null`
  while unknown (never 0). Sort by `createdBlock` for newest first.
- `pairToken`: the pair currency; the zero address is native ETH. `version`: launchpad generation,
  1, 2 or 3. `stage`: `curve` (still on its bonding curve) or `pool`. `curveProgress`: percent of
  the graduation threshold raised, for a token on its curve, else null.
- `tradable`: Quantum Trade can quote and build swaps for this token (a verified v4 pool paired with
  native ETH).
- `priceEth`: ETH per whole token, the latest of the chain spot price and the live market feed;
  `priceAt` is the unix seconds of that observation. `marketCapEth`: `priceEth` times the
  circulating supply when the feed reports it, else the total supply. `change1h`: percent change
  against a snapshot about an hour old. All null while unknown.
- `liquidity`: raw in-range pool liquidity (uint128 as a decimal string), null on a curve.
- `liquidityEth`: ETH backing the market: the curve reserve, the v3 pool balance, or the ETH side of
  the launch position or of a full-range v4 position (liquidity present at both edge ticks). Null
  when it cannot be measured.

### GET /api/launchpad/token/:address

One listed token: every summary field above plus the detail fields below. 404 `error_not_found`
when the address is not a listed launch or its metadata is still loading.

```json
{
  "address": "0x...",
  "...": "every summary field",
  "description": "...",
  "socials": { "website": "https://..." },
  "poolKey": { "currency0": "0x0000000000000000000000000000000000000000", "currency1": "0x...", "fee": 10000, "tickSpacing": 200, "hooks": "0x..." },
  "poolId": "0x...",
  "hook": "0x...",
  "decimals": 18,
  "totalSupply": "1000000000000000000000000000",
  "updatedAt": 1796804360,
  "ethUsd": 1434.6
}
```

- `socials`: any of `twitter`, `telegram`, `discord`, `website`, `farcaster`, read from the token's
  launch metadata.
- `poolKey`, `poolId` and `hook`: the v4 pool the token trades in; all null on a curve or in a
  concentrated-liquidity v3 pool.
- `totalSupply`: base units as a decimal string.

### GET /api/launchpad/token/:address/candles

`tf` is `5m`, `1h` or `1d` (default `5m`).

```json
{ "tf": "5m", "source": "chain", "candles": [{ "t": 1796804100, "o": 0.0000000201, "h": 0.0000000219, "l": 0.0000000199, "c": 0.0000000214, "v": 0.84 }] }
```

`source` is `feed` (the launchpad's public market data) or `chain` (built from pool swap logs). `t`
is the bucket start in unix seconds, `o`, `h`, `l` and `c` are ETH per whole token, `v` is volume
in ETH. 404 for an unlisted token, 503 when no source answers.

### GET /api/launchpad/quote

| Parameter | Values | Default |
|---|---|---|
| `token` | A listed token address | required |
| `side` | `buy` or `sell` | required |
| `amount` | Base units of the input, a positive integer up to 2^128 − 1: wei for a buy, token base units for a sell | required |
| `slippageBps` | 0 to 5,000 | 100 |

```json
{ "amountIn": "1000000000000000", "amountOut": "48210945512318840000000", "minAmountOut": "47728836057195651600000", "feeBps": 400, "priceImpactBps": 6 }
```

Exact-in, single hop, quoted by the pool's quoter contract. `minAmountOut` is `amountOut` less the slippage.
`feeBps` is what the pool, its hook and the creator keep, measured with a trade too small to move the price.
`priceImpactBps` is how much worse this trade's rate is than that one's, fees left out. Both are null when they could not
be measured. Identical requests are cached for 3 s. 404 `error_not_found` when the token is not tradable,
422 `error_quote_unavailable` when the quoter reverts or returns zero, 503 when the chain does not
answer.

### GET /api/launchpad/swap

The quote parameters plus `recipient`, the account that signs and receives (the router pays the
caller).

```json
{
  "steps": [
    { "label": "approve-token", "to": "0xToken", "data": "0x095ea7b3...", "value": "0" },
    { "label": "approve-router", "to": "0xAllowanceContract", "data": "0x87517c45...", "value": "0" },
    { "label": "swap", "to": "0xRouter", "data": "0x3593564c...514957414c4c455401", "value": "0" }
  ],
  "amountIn": "48210945512318840000000",
  "amountOut": "998000000000000",
  "minAmountOut": "988020000000000",
  "deadline": 1796804960
}
```

- Send the `steps` in order from `recipient`. A buy has only the `swap` step, with `value` equal to
  `amountIn`.
- A sell adds `approve-token` (the token approves the allowance contract for exactly `amountIn`)
  only when that allowance is short, and `approve-router` (the allowance contract allows the router
  exactly `amountIn` for 1,800 s) only when that allowance or its expiry is short. Never an unlimited approval. When the allowances
  cannot be read, both approvals are included.
- `deadline` is unix seconds, 600 s after the swap is built; the router refuses it afterwards.
- The `swap` calldata ends with the attribution marker described under
  [Quantum Rewards campaign](#quantum-rewards-campaign).
- Errors as for the quote.

### GET /api/launchpad/logo/:address

The logo image of a listed token, fetched by the api from the recorded URL only (https, public
addresses only, redirects re-checked, at most 4 MB, PNG, JPEG, GIF, WebP or AVIF by file signature;
SVG is refused). IPFS logos are tried on several public gateways in turn. Images are cached on disk
under `DATA_DIR/logos` (bounded, least recently used first out). Success: the image bytes with its
`content-type` and `cache-control: public, max-age=86400, immutable`. No logo or no working source:
404 `error_not_found` with `cache-control: public, max-age=600`. Rate limit 600 per minute per IP.

## POST /api/decode

Same logic as the client firewall in `@qi/core`, exposed for the extension and for tests.

Request:
```json
{
  "kind": "transaction",
  "payload": { "to": "0x...", "data": "0x095ea7b3...", "value": "0" },
  "context": { "chainId": 4663, "from": "0x...", "origin": "https://example.app", "mode": "strict", "addressBook": [] }
}
```
`kind`: `transaction`, `typedData` (EIP-712 JSON), `personalSign` (hex or text), `authorization`
(EIP-7702 `{ address, chainId, nonce }`).

`addressBook` entries (added 2026-12-08): `{ "address": "0x...", "addedAt": 1765200000, "kind": "recipient", "label": "..." }`.
`addedAt` is unix seconds (milliseconds and ISO 8601 strings are accepted); an entry is usable 24 h
later. `kind` is `recipient` (default) or `contract` (a user-added contract). At most 500 entries.
The registry and SafeSwap lists come from the server configuration, never from the request.
`mode` defaults to `strict`.

Response:
```json
{
  "intent": { "type": "erc20_approve", "token": "0x...", "spender": "0x...", "amount": "unlimited" },
  "summary": { "code": "intent_erc20_approve_unlimited", "params": { "spender": "0x..." } },
  "verdict": "blocked",
  "reasons": [{ "code": "rule_unlimited_approval", "params": {} }],
  "nextStep": { "code": "next_approve_exact", "params": {} }
}
```

- `reasons` lists every non-safe finding, most severe first; a `safe` verdict lists the safe
  findings. `nextStep` belongs to the most severe reason, or `next_review_and_sign` when safe.
- `summary.params` carries the addresses and amounts the summary needs (for example `token`,
  `spender`, `amount`); reason params carry what the reason names (`recipient`, `imitates`,
  `maturesAt`, `expected`, `got`, `label`).

## POST /api/rpc/:chainId

A narrow JSON-RPC proxy for the Qi Wallet app and extension, so a browser never talks to a public RPC
endpoint directly. Chains: `4663`, testnet `46630`, and the Quantum Swap origins `1`, `8453` and
`42161` (the radar chains). One request per call; a JSON array (batch)
answers 400.

Request: `{ "jsonrpc": "2.0", "id": 1, "method": "eth_getBalance", "params": ["0x...", "latest"] }`.
The answer is the upstream JSON-RPC answer with the client's `id`; a node error (for example a
reverted `eth_call`) passes through unchanged.

| Rule | Detail |
|---|---|
| Methods | reads (`eth_blockNumber`, `eth_call`, `eth_estimateGas`, `eth_feeHistory`, `eth_gasPrice`, `eth_getBalance`, `eth_getBlockByHash`, `eth_getBlockByNumber`, `eth_getCode`, `eth_getLogs`, `eth_getStorageAt`, `eth_getTransactionByHash`, `eth_getTransactionCount`, `eth_getTransactionReceipt`, `eth_maxPriorityFeePerGas`) and `eth_sendRawTransaction`; `eth_chainId` and `net_version` are answered by the API. Anything else: error `-32601`. |
| `eth_getLogs` | a `blockHash`, or a numeric `fromBlock` and `toBlock` at most 5000 blocks apart; otherwise `-32602` |
| Upstreams | 4663: `RPC_URL_4663` then `LOGS_RPC_URLS_4663`; 46630: `RPC_URL_46630`; 1, 8453, 42161: their `RPC_URL_<id>` (the radar chain settings). Each endpoint's chain id is checked before first use; an endpoint that fails or answers for another chain is skipped for a minute. |
| Errors | unknown chain 404 `-32601`; malformed body 400 `-32600`; no endpoint reachable 502 `-32603` |
| Privacy | the API logs only the route, status and duration, never the body (addresses, calldata, signed transactions) |

## Qi Mind

Added 2026-12-10. Chat with Qi Mind. The model endpoint, key, model and search tools come from the
environment (`MIND_API_URL`, `MIND_API_KEY`, `MIND_MODEL`, `MIND_TOOLS`); without the first three
the chat route is not registered.

### GET /api/mind

`{ "chat": true }` when chat is on, `{ "chat": false }` otherwise.

### POST /api/mind/chat

Request: `{ "messages": [{ "role": "user" | "assistant", "text": "..." }] }`, oldest first, at most 24
turns of 8000 characters; the last turn is the question (`user`, at most 2000 characters). The API
sends the latest turns that fit 16,000 characters (at most 12), after the standing brief and a
context block from its own index: the time, the ETH price, the top launchpad tokens by market cap,
the biggest 1h movers, and a Quantum Check summary for up to two addresses in the question.

Response: `text/event-stream`. Each `data:` line is one JSON event; `: ping` comments keep the
connection open every 15 s.

| Event | Meaning |
|---|---|
| `{ "type": "think" }` | The model finished a reasoning step. Its text never leaves the server. |
| `{ "type": "search", "source": "social" \| "web", "query": "..." }` | A search the model ran, query cut to 120 characters |
| `{ "type": "text", "delta": "..." }` | Answer text, in order |
| `{ "type": "source", "url": "https://..." }` | A cited source, https only, deduplicated, at most 12 |
| `{ "type": "done" }` | The answer is complete |
| `{ "type": "error", "code": "error_upstream_unavailable" }` | No answer could be produced |

When the model endpoint refuses a request (HTTP 403 from its safety filter), the stream carries the
standard refusal for internal details as text, in Indonesian when the question reads Indonesian and
in English otherwise, then `done`.

| Rule | Detail |
|---|---|
| Limits | `MIND_RATE_LIMIT_PER_MINUTE` (6) per client, `MIND_DAILY_PER_CLIENT` (60) per client per UTC day: 429 `error_rate_limited`; at most 8 answers at once: 429 |
| Spend cap | `MIND_DAILY_BUDGET_USD` (15) across all clients per UTC day, from the cost the endpoint reports; past it 503 `error_upstream_unavailable` until 00:00 UTC |
| Errors | malformed body, a last turn that is not a question, or a question over 2000 characters: 400 `error_invalid_request` |
| Timeout | 120 s per answer; a client that disconnects cancels the upstream request |
| Privacy | the API never logs or stores the conversation; its log line holds the route, the number of searches and the cost. Upstream requests set `store: false`. |

## GET /api/price/eth

Added 2026-12-09. ETH price in USD from the deepest WETH/USDG pool on chain 4663, read once an
hour, when a request asks for it. 120 requests per minute.

```json
{ "ethUsd": 1434.6, "at": 1796804364933 }
```

`ethUsd` is rounded to 6 significant digits and is null when the reading is stale; `at` is the
reading time in unix milliseconds.

## GET /api/live

Recent signed transactions on chain 4663, shared by every caller and refreshed on demand at most
every 2.5 s (each refresh reads at most 80 new blocks).

```json
{
  "block": 132987820,
  "at": 1796804364,
  "events": [
    { "hash": "0x...", "block": 132987819, "time": 1796804364, "from": "0x...", "to": "0x...", "valueEth": "0.0125", "kind": "exposed" }
  ],
  "stats": { "txSeen": 18234, "uniqueSigners": 4120, "smartAccountOps": 310, "since": 1796790000 }
}
```

- `events`: the 24 newest, newest block first. `time` and `at` are unix seconds; `valueEth` is ether
  as a decimal string; `to` is null for a deployment.
- `kind`: `exposed` (a signed transaction from an ordinary address, which makes its public key
  public), `smart-account` (sent to a configured EntryPoint), `deploy` (contract creation) or
  `quantum` (a Quantum Vault event, only when a vault address is configured; then `action` is
  `open`, `rotate`, `transfer` or `withdraw`). The chain's own unsigned system transactions are
  skipped.
- `stats`: running counts since `since` (unix seconds): transactions seen, unique signers and
  smart-account operations.

## GET /api/stealth/announcements

Every Quantum Stealth announcement (ERC-8441, `schemeId` 3) on chain 4663 since 2026-12-20, oldest first and the same for
every caller. The app tries its own keys on the device, so a request never says whose payments it looks for. Read on
demand, at most every 8 s.

| Query | Range | Default |
|---|---|---|
| `after` | position to go on from, the `next` of the last answer | 0 |

```json
{
  "items": [{ "address": "0x...", "ephemeralPubKey": "0x...", "viewTag": 171, "block": 142800000, "hash": "0x..." }],
  "next": 1,
  "complete": true
}
```

- At most 200 items per answer. `complete` is false while there is more to read here or on chain; ask again with `next`.
- Announcements the standard tells a reader to skip are left out. Nothing says whether an announced address was paid.

## GET /api/wallet/:address/balances

```json
{
  "eth": "125000000000000000",
  "ethFormatted": "0.125",
  "tokens": [
    { "address": "0x...", "symbol": "USDG", "name": "USDG", "logo": null, "decimals": 6, "balance": "25000000", "valueEth": 0.0174 }
  ]
}
```

ETH plus every non-zero balance among USDG, the 2,000 largest listed tokens by market cap and the
1,000 newest. `balance` is base units as a decimal string; `valueEth` is the estimated value at the
current pool or reference price (6 significant digits), null without a price. Tokens are sorted by
value, then symbol. The optional `tokens` and `fresh` query parameters, the caching and the
single-token route are described under
[Wallet balances: token list and single token](#wallet-balances-token-list-and-single-token). 400
`error_invalid_address`, 503 when the chain does not answer.

## GET /api/tx/:hash

```json
{ "status": "success", "block": 132987819, "gasUsed": "677880" }
```

`status`: `unknown` (the node has not seen the hash: not yet propagated, dropped or never sent),
`pending`, `success` or `reverted`. `block` and `gasUsed` (a decimal string) are null until mined.
Cached 2 s per hash. 400 `error_invalid_request` for a malformed hash, 503 when the chain does not
answer.

## Bridge in (Quantum Swap)

ETH from another network to the same or another address on chain 4663, through an external bridge
provider whose name and messages never reach a client.

### POST /api/bridge/quote

```json
{ "originChainId": 42161, "amount": "50000000000000000", "user": "0x...", "recipient": "0x..." }
```

- `originChainId`: 1, 42161, 8453 or 10. `amount`: wei as a decimal string, at least 0.002 ETH from
  chain 1 and 0.001 ETH from the others, at most 10 ETH (else 400 `error_amount_out_of_range`).
  `recipient` defaults to `user`.

```json
{
  "requestId": "0x...",
  "steps": [{ "chainId": 42161, "to": "0x...", "data": "0x...", "value": "50000000000000000" }],
  "amountOut": "49870000000000000",
  "feeWei": "130000000000000",
  "etaSeconds": 12
}
```

- Every route is checked before it is returned: each step must be a transaction on the origin
  chain, to a real non-zero address, with valid hex data and a value no larger than `amount`; the
  `requestId` must be 32-byte hex; `amountOut` must be positive and no larger than `amount`. A route
  that fails is 502 `error_upstream_unavailable`.
- `feeWei` is `amount` minus `amountOut`; origin gas is extra. `etaSeconds` may be null.
- Each quote's request id, recipient and `amountOut` are kept for 48 h so a completed move can be
  credited to Quantum Rewards.
- Errors: 400 `error_invalid_request` or `error_amount_out_of_range`, 422 `error_quote_unavailable`,
  502 or 503 `error_upstream_unavailable`.

### GET /api/bridge/status/:requestId

```json
{ "status": "success", "originTx": "0x...", "destinationTx": "0x..." }
```

`status`: `waiting`, `pending`, `success`, `failed`, `refunded` or `unknown`. The transaction hashes
are null until known. Cached 3 s. 400 `error_invalid_request` for a malformed id, 503 when the
provider does not answer.

## Quantum Invite

Invite codes and claims, stored by digest only (`${DATA_DIR}/referrals.json`), never by address.
An address's code is the first 8 hex characters of `keccak256("qi-invite:" + lowercased address)`.

### GET /api/referral/:address

```json
{ "code": "3f9a1c0e", "invited": 4, "rank": 12, "total": 830 }
```

Read-only: it never creates a code. `code` is null until the address registers. `rank` is the
1-based position among all registered codes, most invites first (earlier registration wins a tie),
and null while the code has no invites; `total` is the number of registered codes.

### POST /api/referral/register

Body `{ "address": "0x..." }`. Creates the address's code if it has none, then answers like the
lookup, with `code` always set. 400 `error_invalid_address` for a malformed body.

Changed 2026-12-09: the GET used to create a code as a side effect and gave a fresh code rank 1.
It is now read-only, a code is created only by this POST (the web app's "Create invite link"),
and `rank` stays null until the first invite. The claim message reads "Join Quantum Invite on
Qi Wallet with code ..."; signatures over the old wording are refused.

### GET /api/referral/leaderboard

```json
{ "entries": [{ "code": "3f9a1c0e", "invited": 4 }] }
```

The top 20 codes with at least one invite. Cached 10 s.

### POST /api/referral/claim

```json
{ "code": "3f9a1c0e", "address": "0x...", "signature": "0x..." }
```

`signature` is a `personal_sign` by `address` of the claim message built by `claimMessage(code)` in
`apps/api/src/referral.ts`. Answer `{ "code": "3f9a1c0e", "invited": 5 }`. Errors: 400
`error_invalid_request`, `error_signature_invalid`, `error_self_referral` or `error_code_unknown`;
409 `error_already_claimed` (one claim per address).

## Rate limits

Per client IP and per route, in one-minute windows. Over the limit: 429 `error_rate_limited`. Radar,
token and decode limits come from the environment; the others are `DEFAULT_FEATURE_LIMITS` in
`apps/api/src/routing.ts`.

| Route | Requests per minute |
|---|---|
| `GET /api/radar/:address` | 30 (`RADAR_RATE_LIMIT_PER_MINUTE`) |
| `GET /api/token/:address` | 30 (`RADAR_RATE_LIMIT_PER_MINUTE`) |
| `POST /api/decode` | 120 (`DECODE_RATE_LIMIT_PER_MINUTE`) |
| `POST /api/rpc/:chainId` | 300 (`RPC_PROXY_RATE_LIMIT_PER_MINUTE`) |
| `POST /api/mind/chat` | 6 (`MIND_RATE_LIMIT_PER_MINUTE`), plus 60 per UTC day (`MIND_DAILY_PER_CLIENT`) |
| `GET /api/launchpad/tokens`, `/token/:address`, `/token/:address/candles` | 120 |
| `GET /api/launchpad/logo/:address` | 600 |
| `GET /api/launchpad/quote` | 60 |
| `GET /api/launchpad/swap` | 30 |
| `GET /api/live` | 60 |
| `GET /api/price/eth` | 120 |
| `GET /api/stealth/announcements` | 60 |
| `GET /api/wallet/:address/balances`, `/wallet/:address/balance/:token` | 30 |
| `GET /api/tx/:hash` | 120 |
| `POST /api/bridge/quote` | 20 |
| `GET /api/bridge/status/:requestId` | 60 |
| `GET /api/referral/:address`, `/referral/leaderboard` | 30 |
| `POST /api/referral/register`, `/referral/claim` | 10 |
| `GET /api/campaign`, `/campaign/:address`, `/campaign/export` | 60 |
| `POST /api/campaign/record` | 20 |
| `GET /api/health` | not limited |

## Wallet balances: token list and single token

Added 2026-12-09. Both routes share the wallet rate limit (30 requests per minute per client by
default) and answer `error_invalid_address` (400) for a malformed owner or token.

### GET /api/wallet/:address/balances

- `tokens` (optional): comma-separated token addresses that are always checked, on top of the
  balance list (the largest tokens by market cap plus the newest). Duplicates are dropped and the
  first 50 are used; a malformed entry or more than 100 entries answers `error_invalid_request`
  (400). A listed token uses the indexer's name, logo and price; any other contract has its
  `decimals`, `symbol` and `name` read from the chain and `valueEth: null`. Zero balances are left
  out as before.
- `fresh=1` (optional): a cached read at least 5 s old is not served; the request waits for a new
  one. The web sends it after a trade.
- Caching: per owner and token set, stale-while-revalidate. A read younger than 60 s is served
  from memory; an older one, up to 10 minutes, is served at once while one background read
  refreshes it, and a failed refresh keeps the old read. At most 2000 entries.

### GET /api/wallet/:address/balance/:token

One `balanceOf` plus `decimals`, read straight from the token in one call, so a token outside the
balance list can still be sold. Cached 5 s.

```json
{ "token": "0x...", "decimals": 18, "balance": "1250000000000000000" }
```

`balance` is in base units as a decimal string. When `decimals()` cannot be read, the indexed
decimals are used. 404 `error_not_found` when the address does not answer `balanceOf` (not a
token) or has no known decimals; 503 `error_upstream_unavailable` when the node fails.

## Quantum Rewards campaign

Added 2026-12-09. 10,000,000 QIW (1% of supply) is allocated: 3,000,000 for Quantum Staking (not live)
and 7,000,000 for a volume campaign split into rounds. Rounds, pools and rules live in
`config/campaign.json` (bundled into the api build; a change needs an api redeploy only).

Volume counts only trades made through Qi Wallet:
- **Quantum Trade.** The `swap` step from `/api/launchpad/swap` ends with the 9-byte attribution marker
  `0x514957414c4c455401` ("QIWALLET" plus version 1). A credited trade must succeed, be sent directly to
  the router, carry the marker, fall inside a round and emit at least one pool `Swap` log for an indexed
  launch pool. Volume is the sum of |amount0| (the ETH side, in wei) over those logs; the credited
  address is the sender.
- **Quantum Swap.** A bridge request id must be one this service quoted (kept 48 h) and report
  `success`; its `amountOut` is credited to the recipient.

Share per round: among addresses with volume at or above `minVolumeEth`, the top `topN` by volume
share the round pool pro rata, each capped at `maxSharePct`; the capped excess is not redistributed.
Payout is manual, from a team multisig, after each round.

### GET /api/campaign

Cached 5 s, 60 per minute. `round` is the live round, else the next upcoming one, else the last
ended one; `totals` and `leaderboard` (top 20 eligible, shortened addresses) belong to it.

```json
{
  "token": "QIW",
  "allocation": { "total": 10000000, "staking": 3000000, "volume": 7000000 },
  "round": { "id": 1, "start": 1797616800, "end": 1800036000, "pool": 1750000, "status": "live" },
  "rounds": [{ "id": 1, "start": 1797616800, "end": 1800036000, "pool": 1750000, "status": "live" }],
  "rules": { "topN": 100, "maxSharePct": 10, "minVolumeEth": 0.01 },
  "totals": { "volumeWei": "960000000000000", "participants": 1, "trades": 1 },
  "leaderboard": [{ "rank": 1, "address": "0x1837…57F4", "volumeWei": "960000000000000", "sharePct": 10, "estimatedReward": 175000 }]
}
```

`start` (inclusive) and `end` (exclusive) are unix seconds: round 1 runs from 2026-12-18 18:00 UTC
(1797616800) to 2027-01-15 18:00 UTC (1800036000). `status` is `upcoming`, `live` or `ended`, from
the server clock. `rounds` lists every configured round.

### GET /api/campaign/:address

60 per minute. `{ round, volumeWei, trades, rank, sharePct, estimatedReward, eligible }`. `rank` is
null below the minimum volume; `eligible` means the rank is within the top `topN`.

### POST /api/campaign/record

20 per minute, idempotent. Body `{ "kind": "trade", "hash": "0x..." }` or
`{ "kind": "bridge", "requestId": "0x..." }`. Answer `{ credited, volumeWei, reason? }` with reason
`duplicate`, `not_ours`, `pending`, `outside_round` or `failed`. The web calls it after a trade
confirms and after a bridge reports success.

### GET /api/campaign/export?round=N

Payout export. Answers only when `CAMPAIGN_ADMIN_TOKEN` (at least 32 characters) is set and the
request sends `Authorization: Bearer <token>`; otherwise 404. Rows carry full checksummed addresses,
volume, trades, share, estimated reward and eligibility for every participant of the round.

Storage: `${DATA_DIR}/campaign.json` keeps credits with full addresses (needed for payouts) and quote
recipients for 48 h. Logs never carry addresses, hashes or query strings.
