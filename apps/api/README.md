# @qi/api

The one backend service of Qi Wallet. A Fastify server serves the JSON API under `/api` and the built
web app (`apps/web/dist`) for every other path, so the app and the API share one origin. Every chain
read happens here, never in the browser: Quantum Radar, Quantum Check, the Quantum Shield decoder, the
launchpad index behind Quantum Trade, Quantum Swap quotes, the live feed and the Quantum Rewards
campaign. It holds no user keys and never signs for a user.

The build bundles the API and the workspace packages into a single ESM file, `dist/server.mjs`.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev -w @qi/api` | Builds the bundle and starts it on port 8787 (rerun after a change) |
| `npm run build -w @qi/api` | Bundles `src/main.ts` into `dist/server.mjs` |
| `npm start -w @qi/api` | Starts the built server |
| `npm run typecheck -w @qi/api` | Type-checks the service |
| `npm test -w @qi/api` | Runs the Vitest suite in `test/` with stubbed chain and HTTP sources |

`node apps/api/scripts/smoke.mjs <baseUrl> <token> [radar:<address>]` is an opt-in smoke run against
a running API. It makes real network calls, so it is never part of `npm test`.

## Endpoints

| Method | Path | Returns |
|---|---|---|
| `GET` | `/api/health` | Service health, the latest block per chain and index progress |
| `GET` | `/api/radar/:address` | Quantum Radar report: three scores, per-chain reads and findings |
| `GET` | `/api/token/:address` | Quantum Check verdict with every check; `?fresh=1` scans again |
| `POST` | `/api/decode` | Quantum Shield verdict: intent, summary, reasons and the next safe step |
| `GET` | `/api/launchpad/tokens` | Launchpad tokens with price, market value, liquidity and stage; `sort`, `q`, `limit`, `offset` |
| `GET` | `/api/launchpad/token/:address` | One token with description, links, pool key, supply and decimals |
| `GET` | `/api/launchpad/token/:address/candles` | Price candles, `tf` of `5m`, `1h` or `1d` |
| `GET` | `/api/launchpad/logo/:address` | The token logo through a checked, size-capped fetch with a disk cache |
| `GET` | `/api/launchpad/quote` | Trade quote with minimum output and price impact |
| `GET` | `/api/launchpad/swap` | Ordered steps to sign, exact approvals only, 600-second deadline |
| `GET` | `/api/wallet/:address/balances` | ETH and every non-zero token balance with its value in ETH |
| `GET` | `/api/tx/:hash` | Transaction status, block and gas used |
| `POST` | `/api/bridge/quote` | Quantum Swap quote: steps, amount out, fee and arrival estimate |
| `GET` | `/api/bridge/status/:requestId` | Bridge status with origin and destination transactions |
| `GET` | `/api/live` | The newest classified events and running totals on chain 4663 |
| `GET` | `/api/price/eth` | ETH price in USD from the deepest pool on chain 4663 |
| `GET` | `/api/referral/:address`, `/api/referral/leaderboard` | Invite code, rank and the top 20 |
| `POST` | `/api/referral/claim` | Claims an invite with a signed message |
| `GET` | `/api/campaign`, `/api/campaign/:address` | Quantum Rewards rounds, rules, board and one address's standing |
| `POST` | `/api/campaign/record` | Reports a trade hash or bridge request id for on-chain verification |
| `GET` | `/api/campaign/export` | Payout export; answers only with the admin bearer token, otherwise 404 |

Request and response shapes, every code and the error format are in
[`docs/specs/api.md`](../../docs/specs/api.md).

## Rate limits

Per IP, per minute: Radar and token checks 30 (`RADAR_RATE_LIMIT_PER_MINUTE`), decode 120
(`DECODE_RATE_LIMIT_PER_MINUTE`), token list and detail 120, logos 600, quote 60, swap 30, live feed
60, balances 30, transaction status 120, bridge quote 20 and status 60, invite lookup 30 and claim 10,
ETH price 120, campaign 60 and campaign record 20. A limited request gets 429 `error_rate_limited`.

## Configuration

Settings come from the environment and are validated with a schema at start; an invalid value stops
the service with the variable's name. Every variable is optional and has a default, so a local run
needs none. The names are listed in [`.env.example`](../../.env.example) and explained in the root
[README](../../README.md#getting-started). Chain RPC variables accept a comma-separated list, tried in
order.

## State

With `DATA_DIR` set, the service keeps its state on disk so a restart resumes where it stopped:

| Path | Contents |
|---|---|
| `launchpad.json` | The launchpad index: every launch and its pool |
| `holders.json` | The holder index used by Quantum Check |
| `logos/` | Cached token logos, bounded, least recently used first out |
| `referrals.json` | Invite codes and claims, stored as digests |
| `campaign.json` | Campaign credits, needed for payouts |

Without `DATA_DIR`, state lives in memory and starts over on restart.

## Privacy and logging

- The service never stores or logs a checked address. Request logs carry the route template, status
  and duration only, never addresses, hashes or query strings.
- Every response carries `referrer-policy: no-referrer`, and API responses default to
  `cache-control: no-store`. In-memory verdict caches are keyed by a keyed hash of the address.
- The invite event keeps codes and claims as digests, not plain addresses.
- Campaign records keep full addresses because payouts need them; they are never logged.

## Disclaimer

Qi Wallet is an independent project. It is not affiliated with, endorsed by, sponsored by or
connected to any third party. All product names and marks are the property of their respective
owners. Nothing here is financial advice.
