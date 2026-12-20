# @qi/risk-engine

Quantum Check: the token verdict behind `GET /api/token/:address` on chain 4663 and the gate in front
of every Quantum Trade buy. It reads a token's code, owner powers and function selectors, compares the
code with the recorded launch templates, simulates a transfer both ways to measure tax and blocked
sells, and measures holder concentration and launch exemptions. The answer is PASS or REJECT with a
reason for every check, under a versioned rule set. Rule version `2026.12.6`.

**PASS only when every mandatory check passes.** A mandatory check whose data source is missing
or times out is `unavailable`, and that is a REJECT. Any engine error is a REJECT. Results are
cached for at most 60 s.

The engine filters contract-level traps. It does not judge market risk, and a token that passes
can still lose value.

## Scripts

| Script | What it does |
|---|---|
| `npm run typecheck -w @qi/risk-engine` | Type-checks the package |
| `npm test -w @qi/risk-engine` | Runs the Vitest suite against a fake chain and recorded fixtures |

## Key exports

| Export | Purpose |
|---|---|
| `createRiskEngine(options)` | Builds the engine the API calls; `checkToken(address, { fresh })` returns a `TokenVerdict` |
| `RULE_VERSION` | The rule version stamped on every verdict |
| `ENGINE_CONFIG` | Thresholds, main assets, launch templates and excluded holders, read from `config/` |
| `FRESH_MIN_AGE_MS` | A cached verdict younger than this (10 s) is reused even when a fresh scan is asked for |
| `applyTransfers`, `TRANSFER_TOPIC` | Transfer replay used by the API's holder index |
| `TokenVerdict`, `TokenCheck`, `TokenOrigin`, `HolderLookup` | Verdict and host-hook types, matching `docs/specs/api.md` |

## Origin and policy

**Origin.** Every verdict carries `origin`: `launchpad` when the code matched a launch template
and its launch record confirmed it, or when the host admitted the token from a verified launch
event of a known launchpad factory (`launchpadOrigin`), `main_asset` for ETH, WETH, the main
stablecoin and the stock tokens, `unknown` when the code could not be read or the address has none,
`manual` otherwise.

**Launchpad policy.** The template already rules out contract-level traps, so for `launchpad`
tokens `holders`, `snipe_exemptions` and `clone_ticker` are not mandatory: a finding that would
fail is reported as `warn` with the same code and parameters, and a missing source as
`unavailable`. A `honeypot` probe that could not run is not mandatory either, but a measured trap
(blocked transfer or a cost above the threshold) still rejects. `manual` tokens keep every rule
below.

**Launch-event tokens.** A token admitted from a verified launch event of a known launchpad
factory whose code matches no template (or fails a template's on-chain check) gets `template: pass`
with `check_launch_factory`; its `proxy`, `owner` and `selectors` findings are reported as `warn`
instead of failing. Without that launch event every rule applies in full.

## Checks

| Id | Mandatory | Pass when |
|---|---|---|
| `code_present` | yes | the address has runtime code |
| `main_asset` | yes, alone | the address is ETH, WETH, the main stablecoin or a stock token from `config/contracts/4663-stock-tokens.json`; these are upgradeable by design and pass without further checks |
| `template` | when matched | the runtime code equals a recorded launch template with only its immutables differing (`config/contracts/4663.json`, `launchTemplates`); each template names its on-chain check (`verify`): `launch_factory` (the creator words agree and `launchFactory()` returns the factory), `curve` (the creator words agree, the curve word holds a curve matching one of the recorded curve templates and the curve's `token()` is the token), `hook` (the factory's `hookOf(token)` returns a hook), `pool` (the pool keyed by native ETH, the token, the recorded fee and tick spacing and the factory as hook is initialized) or `code` (the match alone). A revert or a wrong answer is a mismatch, a failed read is `unavailable`. No match is `skipped`, never a pass; a launch-event token passes with `check_launch_factory` |
| `proxy` | yes, unless a template matched | no EIP-1967 implementation, beacon or admin slot, no DELEGATECALL opcode, no EIP-7702 designator; an EIP-1167 minimal proxy is analysed through its fixed target |
| `owner` | yes, unless a template matched | `owner()`/`getOwner()` is absent, zero or dead, or holds no dangerous power; role-based admin with dangerous powers fails |
| `selectors` | yes, unless a template matched | no dangerous function selector (mint, blacklist, fee or tax setters, pause, max transaction or wallet, router or pair setters, fee exemption, trading gate) reachable by an active controller, found by a PUSH4 scan of the runtime code |
| `honeypot` | yes; for launchpad tokens only a measured trap | the transfer probe (below) moves tokens both ways, and buy and sell cost stay at or under 10% (`RISK_TAX_THRESHOLD_BPS`). The cost adds up the transfer tax, what the token's pool keeps on each side (`poolCost`: pool fee, hook fee and creator tax) and, while a Venue I token is on its curve, the curve fee, creator tax and snipe tax |
| `holders` | yes, a warning for launchpad tokens | the ten largest holders, excluding pools, the pool manager, launch factories, hooks, liquidity lockers, buyback vaults, the token's curve and burn addresses, hold at most 30% of supply minus burned tokens (`RISK_TOP10_THRESHOLD_BPS`) |
| `snipe_exemptions` | Venue I V2 tokens only, as a warning | at most 5 snipe-tax exempt wallets besides the creator, holding at most 20% of supply together; read from the curve's exemption events |
| `clone_ticker` | yes, a warning for launchpad tokens | the symbol does not equal a main-asset symbol after homoglyph folding, and the name does not carry the stock issuer's name mark |

## Transfer probe

`probe/TransferProbe.sol` (compiled bytecode committed in `probe/transfer-probe.json`, rebuild with
`probe/compile.mjs`) is never deployed. The engine picks the real holder with the largest balance
among the pool manager, the token's launch curve and the token's pools against WETH and the main
stablecoin, and runs one `eth_call` with a state override that puts the probe's code at that holder
and at a fresh receiver. The holder sends a small amount to the receiver and the receiver sends what
arrived back to the holder. Both legs are measured by balance delta, which gives the buy-side and
sell-side transfer tax in basis points and detects blocked transfers.

## Holder data

Tried in this order; the first that answers decides.

1. The host's holder index (`holders` option): a complete holder list built in the background from
   the token's full Transfer history, with each holder's first incoming transfer. Holders whose
   first incoming transfer shares a transaction (a bundled buy) or a non-protocol sender (a
   distributor wallet) are merged into one cluster, and the larger of the raw and the clustered
   top-10 share is used. While the index is still reading a token it answers `indexing`.
2. Explorer holders list (`EXPLORER_API_URL_4663`, key `EXPLORER_API_KEY_4663`): the largest
   holders, paged until ten remain after the exclusions (at most four pages), plus the explorer's
   holder count; no clustering.
3. Archive logs (`ARCHIVE_RPC_URL_4663`): the full Transfer history replayed on request, with the
   same clustering as the index.
4. None: `unavailable` (`check_holders_indexing` while the index is still reading), which is a
   REJECT for manual tokens.

Snipe exemptions need a logs source as well.

## Not covered yet

Liquidity lock and minimum liquidity, deployer history, verified-source status and v4 hook
permission decoding are not checks in this version.

## Changing a rule

Every rule change bumps `RULE_VERSION` in `src/config.ts` (`YYYY.MM.N`), adds an entry at the top of
the changelog below, updates the Checks table and adds tests in `test/`. The full steps are in
[CONTRIBUTING.md](../../CONTRIBUTING.md#adding-a-quantum-check-rule). This package is under the
security veto: every change carries a risk summary.

## Changelog

- `2026.12.6` (2026-12-20): `honeypot` counts what the token's own pool keeps from a buy and a sell, measured by the host
  with very small quotes (`poolCost`). Before, a token taxed by its pool's hook was reported as costing 0%. New params
  `buyCostBps` and `sellCostBps` hold the totals; a cost that cannot be measured makes the check `unavailable`.
- `2026.12.5` (2026-12-09): holder clustering ignores hubs, a sender or transaction that first
  funded more than 200 holders (exchange wallets, routers, public airdrops), since those are not one
  owner. The Venue III swap routers are excluded from holder concentration.
- `2026.12.4` (2026-12-09): snipe exemptions are read from the launch window of a listed token
  (launch block plus 50,000 blocks, where the curve emits them) instead of the full chain history,
  which timed out. Inside that window no event means no exemptions; a full-history scan that finds
  nothing still reports the check as not run.
- `2026.12.3` (2026-12-09): templates for every launch factory (V1 early, first and second
  era, late; V2 early with its curve; V2 direct, confirmed by its factory-hooked pool) and the V2
  curve's three fee-recipient eras. Launch-event tokens pass `template` with
  `check_launch_factory`. Holder data from the host's Transfer index first, then the paged explorer
  list, then archive logs (`check_holders_indexing` while the index reads). Lockers, buyback vaults,
  the remaining factories and hooks are excluded from holder concentration.
- `2026.12.2` (2026-12-09): `origin` on every verdict and the `warn` status. Venue I V3
  instant-launch template (`venue_1_v3_token`, confirmed by the factory's launch record).
  Launchpad tokens are no longer rejected for holder concentration, snipe exemptions, a ticker
  collision or a simulation that could not run; manual tokens are unchanged.
- `2026.12.1` (2026-12-08): every check mandatory for every token that is not a main asset.

## Disclaimer

Qi Wallet is an independent project. It is not affiliated with, endorsed by, sponsored by or
connected to any third party. All product names and marks are the property of their respective
owners. Nothing here is financial advice.
