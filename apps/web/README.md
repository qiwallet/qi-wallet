# @qi/web

The website and the Qi Wallet app in one React and Vite build: the landing page at `/`, the docs at
`/docs`, the legal pages at `/legal`, and the app at `/app`, which installs to the home screen and runs
full screen. Keys, the one-time seed and the passkey stay on the device; the app reads the chain only
through `@qi/api` on the same origin, so the browser never talks to a public node. It uses `@qi/core`
for the Quantum Shield decoder and rules, and `@qi/pq-crypto` for one-time keys and the encrypted
backup.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev -w @qi/web` | Dev server on http://localhost:5173; `/api` is proxied to http://localhost:8787 |
| `npm run build -w @qi/web` | Production build into `dist/`, served by `@qi/api` |
| `npm run preview -w @qi/web` | Serves the production build locally |
| `npm run typecheck -w @qi/web` | Type-checks the app |

For the full app locally, run `npm run dev:api` and `npm run dev:web` from the repository root.

## Routes

| Path | Screen |
|---|---|
| `/` | Landing page |
| `/app` | Wallet: balances, Quantum Receive, Quantum Swap, Quantum Rewards card |
| `/app/trade`, `/app/token` | Quantum Trade: launchpad tokens, chart, Quantum Check and the trade panel |
| `/app/quantum` | Quantum Transfer and the Quantum Vault (rehearsal mode until a mainnet vault exists) |
| `/app/radar` | Quantum Radar: address check and the live exposure feed |
| `/app/shield` | Quantum Shield: the request reader and the on and off switch |
| `/app/mind` | Qi Mind: plain-language answers about an address, token or request |
| `/app/keys` | Quantum Keys: one-time key status and the encrypted backup |
| `/app/activity`, `/app/address-book`, `/app/settings` | History, saved contacts, passkey lock and preferences |
| `/docs`, `/docs/<slug>` | Public docs with search |
| `/legal/terms`, `/legal/privacy`, `/legal/cookies`, `/legal/risk` | Terms of Use, Privacy, Cookies and Risk Disclosure |

## Layout

```
src/
  landing/   landing page sections
  docs/      docs shell, search and pages (pages/*.tsx)
  legal/     legal pages and their text
  native/    app shell: tabs, sheets, lock screen, wallet and settings screens
  app/       feature screens: Trade, Quantum, Radar, Shield, Qi Mind, Keys, Activity
  lib/       API client, router, stores, passkey, keystore, quantum and wallet helpers
  styles/    design tokens and base styles
public/      brand files, fonts, media and the web manifest
```

## Keys on the device

- Wallet keys and the one-time seed are created with the device's cryptographic random source.
- The seed is sealed with AES-256-GCM under a non-extractable WebCrypto key kept in the browser's
  IndexedDB, and leaves the device only as the encrypted backup the user exports.
- The passkey lock uses WebAuthn with the biometrics or PIN the device already has; the passkey's
  private key never leaves the authenticator.
- A one-time key signs once. The app records used key indices and refuses a second message with the
  same key.

## Copy rules

Public copy is English, plain and precise. Feature names start with "Quantum", the AI is Qi Mind and
the co-signer is the Second Key. Every user-facing string for an API code lives in
`src/app/codes.ts`. No other brand appears in copy, alt text or file names; see
the [ground rules](../../CONTRIBUTING.md#ground-rules).

## Disclaimer

Qi Wallet is an independent project. It is not affiliated with, endorsed by, sponsored by or
connected to any third party. All product names and marks are the property of their respective
owners. Nothing here is financial advice.
