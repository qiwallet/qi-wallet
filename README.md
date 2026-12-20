<div align="center">

<img src="assets/brand/qi-mark-transparent-1024.png" width="128" alt="Qi Wallet mark: a wallet holding a sliced cube with a qubit orbit">

# Qi Wallet

**Smart before you sign. Safe after Q-Day.**

A wallet for Robinhood Chain (chain id 4663) that reads every request before you sign, judges a token
before you buy, and moves ETH from a Quantum Vault only with your wallet signature plus one from
your hash-based Quantum Key, made on your device.

[![CI](https://img.shields.io/github/actions/workflow/status/qiwallet/qi-wallet/ci.yml?branch=main&label=CI&labelColor=070908)](https://github.com/qiwallet/qi-wallet/actions/workflows/ci.yml)
[![Code scanning](https://img.shields.io/github/actions/workflow/status/qiwallet/qi-wallet/code-scanning.yml?branch=main&label=code%20scanning&labelColor=070908)](https://github.com/qiwallet/qi-wallet/actions/workflows/code-scanning.yml)
[![Release](https://img.shields.io/github/v/release/qiwallet/qi-wallet?label=release&color=C5F536&labelColor=070908)](https://github.com/qiwallet/qi-wallet/releases)
[![Last commit](https://img.shields.io/github/last-commit/qiwallet/qi-wallet?label=last%20commit&color=C5F536&labelColor=070908)](https://github.com/qiwallet/qi-wallet/commits/main)
<br>
[![post-quantum](https://img.shields.io/badge/post--quantum-leanSPHINCS%20%C2%B7%20ML--DSA%20%C2%B7%20ML--KEM-C5F536?labelColor=070908)](packages/pq-crypto)
[![account](https://img.shields.io/badge/account-ERC--4337%20%C2%B7%20ERC--7579-C5F536?labelColor=070908)](contracts)
[![contracts](https://img.shields.io/badge/contracts-unit%20%C2%B7%20fuzz%20%C2%B7%20invariant-C5F536?labelColor=070908)](contracts/test)
[![chain](https://img.shields.io/badge/chain-4663-C5F536?labelColor=070908)](config/chains/4663.json)
[![node](https://img.shields.io/badge/node-%3E%3D22-C5F536?labelColor=070908)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-C5F536?labelColor=070908)](tsconfig.base.json)
[![Solidity](https://img.shields.io/badge/Solidity-0.8.39-C5F536?labelColor=070908)](contracts/foundry.toml)
<br>
[![security](https://img.shields.io/badge/security-private%20disclosure-C5F536?labelColor=070908)](SECURITY.md)
[![audited](https://img.shields.io/badge/audited-internal%20manual%20review%20%C2%B7%20v2%20commit%202c4afce-C5F536?labelColor=070908)](contracts/reviews/2026-12-09-quantum-vault.md)
[![external audit](https://img.shields.io/badge/external%20audit-not%20yet-E8A33D?labelColor=070908)](contracts/AUDIT.md)
[![commits](https://img.shields.io/badge/commits-conventional-C5F536?labelColor=070908)](CONTRIBUTING.md#commits)
[![dependencies](https://img.shields.io/badge/dependencies-updated%20weekly-C5F536?labelColor=070908)](.github/dependabot.yml)
[![license](https://img.shields.io/badge/license-all%20rights%20reserved-C5F536?labelColor=070908)](LICENSE)

[Website](https://qiwallet.tech) ·
[App](https://qiwallet.tech/app) ·
[Docs](https://qiwallet.tech/docs) ·
[X](https://x.com/qiwallet) ·
[Telegram](https://t.me/qi_wallet)

</div>

> [!IMPORTANT]
> The app is live on chain 4663. The contracts have **no external audit**, and leanSPHINCS, the signature
> scheme of Quantum Vault v3, is still under review by its authors. The vault is deployed on chain 4663
> with a cap of 0.05 ETH per vault, and the app takes deposits. Use only what you are comfortable testing with. Our services are not
> TEE-attested yet. Details in [SECURITY.md](SECURITY.md).

**Contents:** [Why](#why-qi-wallet) · [Features](#features) · [How it works](#how-it-works) ·
[Layout](#repository-layout) · [Getting started](#getting-started) · [Testing](#testing) · [API](#api) ·
[Security](#security) · [Contributing](#contributing)

## Why Qi Wallet

**Today: drains and rugs.** Most losses happen in a single signature: an unlimited approval, a blind
permit, a payment to a look-alike address, a token whose contract traps your sell. Warnings get
clicked through. Qi Wallet decodes every request into plain words on your device and refuses the
dangerous ones, with a reason and a next safe step. Quantum Check judges a token before you buy it;
it filters contract-level traps, not market risk, so a token that passes can still lose value.

**Tomorrow: quantum computers.** Every address that has sent a transaction has published its public
key, and a large enough quantum computer could turn that key back into the private key. A Quantum
Vault spend needs your wallet's ECDSA signature and a signature made of hashes alone, from your
Quantum Key, so a derived wallet key alone cannot spend. The one wallet-only path, the classical exit,
waits 7 days in public and the Quantum Key can cancel it. The Qi account is designed to be
post-quantum ready: it can switch to ML-DSA signatures behind a timelock without moving funds.

**Extra: Qi Mind and privacy.** Qi Mind, our own AI, answers questions about Qi Wallet and the market
and explains what Quantum Shield, Quantum Check and Quantum Radar found. It can read; it cannot sign or
change a rule. Private from us: the API never
stores or logs an address you check, and Quantum Radar needs no connection and no signature. Not
private from the chain: anything you sign on chain 4663 is public.

## Features

| Feature | What it does | Status |
|---|---|---|
| **Quantum Shield** | Decodes every request into plain words and judges it with 46 stable rule codes before you sign. Unlimited approvals, blind permits and look-alike recipients are refused. | Live in the app |
| **Quantum Check** | Ten versioned checks on a token: code, proxy, owner powers, dangerous functions, a simulated buy and sell, holder concentration. A mandatory check that cannot run means reject. | Live |
| **Quantum Radar** | Free exposure check for any address on chain 4663 and three other EVM chains: exposed public key, approvals, delegations, address poisoning. Plus a live feed of keys being exposed. | Live |
| **Quantum Trade** | Launchpad tokens on chain 4663, listed live with price, chart and a Quantum Check, traded from your own wallet. | Live |
| **Quantum Swap** | Bridges ETH in to chain 4663 from other networks in one flow, with the full cost shown up front. | Live |
| **Quantum Transfer** | Sends ETH from a Quantum Vault with two signatures, one from your wallet and one from your Quantum Key, and leaves a Quantum Receipt. | Live in the app |
| **Quantum Vault** | The contract behind Quantum Transfer. No owner, no admin, no upgrade path, no fees; 0.05 ETH cap per vault. | v3 live on chain 4663, deposits open in the app; also on testnet 46630 |
| **Quantum Stealth** | Private receiving (ERC-8441, a draft standard): a payment to your usual address lands on a fresh one, and readers of the chain cannot tell it was yours. The note that lets you find it is locked with secp256k1 and ML-KEM-768 together. | Live in the app |
| **Quantum Rewards** | Round-based volume campaign for trades and swaps made through Qi Wallet, verified on chain. Rules and the board come from `GET /api/campaign`. | Round 1 from 2026-12-18 18:00 UTC |

Also in the app: Quantum Receive (a payment QR that carries the chain id), a passkey lock, Quantum
Keys (back with your 24 words or an encrypted file), an address book and Qi Mind. Planned: the Qi account
with the Second Key co-signer and the Quantum Switch to post-quantum signatures. Those modules live
in [`contracts/`](contracts), tested and not deployed.

## How it works

Five layers, each with one job. Advice happens off chain, enforcement happens on chain, and keys
stay on the device.

```
L1  Device           wallet key, Quantum Key and passkey; signing happens here only
     |
L2  Quantum Shield   decode the request, apply the rules: safe, needs attention or blocked
     |      ^
     |      |  advice only, never keys
     |   L3  Services   one API for Quantum Check, Quantum Radar and the live index
     v
L4  Contracts        Quantum Vault verifies both signatures and enforces the nonce,
     |               the cap and the exit timelock
     v
L5  Chain 4663       blocks about every 100 ms, gas in ETH, native P-256 verifier

Life of a Quantum Transfer:
You --compose--> Shield --decode + rules--> Device --Quantum Key signature--> Vault --verify both--> Receipt
```

Design principles: deny by default, fail closed, keys stay home, every refusal explains itself, the
browser reads the chain only through our API, and the vault has no admin.

## Repository layout

| Workspace | Package | Purpose |
|---|---|---|
| [`apps/web`](apps/web) | `@qi/web` | Landing page, docs, legal pages and the Qi Wallet app |
| [`apps/extension`](apps/extension) | `@qi/extension` | Browser extension: the wallet for any site, with Quantum Shield on every request (not in a web store yet) |
| [`apps/api`](apps/api) | `@qi/api` | One service: the JSON API under `/api` plus the built web app |
| [`packages/core`](packages/core) | `@qi/core` | Request decoder, Quantum Shield rules, stable codes, chain config, data clients |
| [`packages/pq-crypto`](packages/pq-crypto) | `@qi/pq-crypto` | leanSPHINCS, ML-DSA, X-Wing, stealth addresses (ERC-8441), Lamport one-time keys and the encrypted backup |
| [`packages/radar`](packages/radar) | `@qi/radar` | Quantum Radar: per-chain exposure reads and scores |
| [`packages/risk-engine`](packages/risk-engine) | `@qi/risk-engine` | Quantum Check: token verdicts under versioned rules |
| [`contracts`](contracts) | `@qi/contracts` | Quantum Vault and the account modules |

Also: [`config/`](config) holds chain and contract addresses, each with its source and verification
date; [`docs/specs/`](docs/specs) holds the specs; [`assets/brand/`](assets/brand) holds the logo files
and the Qi Display typeface.

Built with TypeScript, React, Vite, Fastify, viem, Vitest, Foundry and Node.js.

## Getting started

**Prerequisites:** Node.js 22 or later with npm, and Foundry (forge 1.8 or later) for the contracts.

```bash
npm ci
```

**Run in development** (two terminals):

```bash
npm run dev:api   # builds the API and serves it on http://localhost:8787
npm run dev:web   # dev server on http://localhost:5173, proxies /api to the API
```

**Configure.** The API reads its settings from the environment. Every variable is optional for local
work and falls back to a default. [`.env.example`](.env.example) lists names only; values live in your
shell or your deployment platform, never in the repository. The ones you will reach for first:

| Variable | Purpose |
|---|---|
| `PORT`, `HOST`, `LOG_LEVEL`, `TRUST_PROXY` | Listen address, log level, proxy hops to trust |
| `RPC_URL_4663` | Chain 4663 RPC; a comma-separated list is tried in order |
| `RPC_URL_1`, `RPC_URL_8453`, `RPC_URL_42161` | RPCs for the other Quantum Radar chains |
| `ARCHIVE_RPC_URL_<id>`, `EXPLORER_API_URL_<id>`, `EXPLORER_API_KEY_<id>` | Log and holder sources for approvals, poisoning and Quantum Check |
| `RADAR_CHAINS`, `RADAR_RATE_LIMIT_PER_MINUTE`, `DECODE_RATE_LIMIT_PER_MINUTE` | Radar chains and rate limits |
| `RISK_TAX_THRESHOLD_BPS`, `RISK_TOP10_THRESHOLD_BPS` | Quantum Check limits (defaults 10% and 30%) |
| `DATA_DIR` | Persistent state: launchpad index, holder index, logos, campaign; unset keeps it in memory |
| `LAUNCHPAD_INDEXER`, `LAUNCHPAD_DATA_URL` | Launchpad index switch and optional market data feed |
| `BRIDGE_API_URL`, `BRIDGE_API_KEY` | Quantum Swap quotes |
| `QUANTUM_VAULT_ADDRESS` | Quantum Vault address for the live feed; unset leaves vault events out |
| `CAMPAIGN_ADMIN_TOKEN` | Opens the campaign payout export; unset keeps it closed |
| `CANONICAL_HOST` | Public host name (`qiwallet.tech`); www and the platform address redirect to it with a 301 |
| `MIND_API_URL`, `MIND_API_KEY`, `MIND_MODEL`, `MIND_TOOLS` | Qi Mind chat: model endpoint, key, model and search tools; chat is off unless the first three are set |
| `MIND_RATE_LIMIT_PER_MINUTE`, `MIND_DAILY_PER_CLIENT`, `MIND_DAILY_BUDGET_USD` | Qi Mind limits per client and the daily spend cap (defaults 6, 60 and 15) |

To load a local file, use Node's flag: `node --env-file=.env apps/api/dist/server.mjs`.

**Build and run:**

```bash
npm run build   # apps/web/dist, then apps/api/dist/server.mjs
npm start       # the API and the built web app on port 8787
```

**Docker.** The root [`Dockerfile`](Dockerfile) builds one image that serves both:

```bash
docker build -t qi-wallet .
docker run --rm -p 8787:8787 -e DATA_DIR=/data -v qi-data:/data qi-wallet
```

The container drops to the unprivileged `node` user after handing it the data volume.

## Testing

```bash
npm run typecheck   # every workspace
npm test            # Vitest in every workspace that has tests
npm run build       # web and API bundles
npm run package -w @qi/extension   # the extension, as apps/extension/dist and a zip in release/
npm run smoke -w @qi/extension     # a page connects and signs through those built files

cd contracts
npm ci              # the pinned Solidity library
forge build
forge test          # unit, fuzz, invariant and attack tests
```

Every contract carries unit, fuzz and invariant tests plus an attack test for each item in its threat
model, with branch coverage at or above 95%. See [`contracts/README.md`](contracts/README.md) for the
coverage command.

## API

One service on the same origin as the app. Inputs are validated with a schema, user-facing text comes
back as stable codes, and errors look like `{ "error": { "code": "error_...", "params": {} } }`.

| Method | Path | Returns |
|---|---|---|
| `GET` | `/api/health` | Service health and the latest block per chain |
| `GET` | `/api/radar/:address` | Quantum Radar report: three scores and per-chain findings |
| `GET` | `/api/token/:address` | Quantum Check verdict with every check; `?fresh=1` scans again |
| `POST` | `/api/decode` | Quantum Shield verdict: summary, reasons and the next safe step |
| `GET` | `/api/launchpad/tokens` | Launchpad tokens with price, liquidity and stage |
| `GET` | `/api/launchpad/quote`, `/api/launchpad/swap` | Trade quote and the ordered steps to sign |
| `POST` | `/api/bridge/quote` | Quantum Swap quote with fee and arrival estimate |
| `GET` | `/api/live` | The newest classified events on chain 4663 |
| `GET` | `/api/campaign` | Quantum Rewards rounds, rules and board |

The full contract, with rate limits and every code, is in [`docs/specs/api.md`](docs/specs/api.md).

## Security

Please do not open a public issue for a vulnerability. Report it privately through
**Security > Report a vulnerability** on this repository. [SECURITY.md](SECURITY.md) covers scope,
safe harbor and the current status:

- **Audited (internal):** `QuantumVault.sol` and `Lamport.sol` at commit `03576fa`, by manual review
  from two reviewers and a check against the latest compiler and dependency security patches
  ([report](contracts/reviews/2026-12-09-quantum-vault.md), with reproduction tests): 0 critical,
  0 high, 2 medium, 5 low and 9 informational findings. Vault v2 (commit `2c4afce`) fixes both medium
  findings and the contract side of four low ones; its fix review is in the same report.
- **Quantum Vault v3** (commit `ff397ab`) has our own tests only: 46 contract tests of its own, the published
  reference signatures, and 19 of 19 live checks on testnet 46630 and on chain 4663.
- No external audit has been done yet. The project rules ask for one before a mainnet deployment; the owner set
  that aside for vault v3 on 2026-12-19, with the cap of 0.05 ETH per vault. The app takes deposits.
  [`contracts/AUDIT.md`](contracts/AUDIT.md) is the internal self-review of the account modules.
- Vault v3 runs at `0x9192B9Eb5336DD8FEeb965a083e7DF2aFd76dfd6` on chain 4663 and at
  `0x8fEF00A27736528381F22C27BA4336E7872763C9` on testnet 46630, source verified on both.
- The account modules are built and tested, and not deployed anywhere.
- Our services run on a standard cloud host and are not TEE-attested.

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md) for setup, commit style and
the pull request checklist, and read its [ground rules](CONTRIBUTING.md#ground-rules), which bind every change. Security has a
veto over `contracts/`, `packages/risk-engine/` and anything that touches keys. Everyone taking part
follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Community

- X: [x.com/qiwallet](https://x.com/qiwallet)
- Telegram: [t.me/qi_wallet](https://t.me/qi_wallet)
- QIW token on chain 4663: `0x6143cc761677c5C536D3Fd7Aae74644FBD8e8b79` (the only official contract)
- Website: [qiwallet.tech](https://qiwallet.tech)
- Docs: [qiwallet.tech/docs](https://qiwallet.tech/docs)
- Changes: [CHANGELOG.md](CHANGELOG.md)

## License

Copyright (c) 2026 Qi Wallet. All rights reserved. The code is published for reading, review and audit; see [LICENSE](LICENSE) for the terms.

## Disclaimer

Qi Wallet is an independent project. It is not affiliated with, endorsed by, sponsored by or
connected to any third party. All product names and marks are the property of their respective
owners. Nothing here is financial advice. See the Terms of Use and Risk Disclosure in the app.
