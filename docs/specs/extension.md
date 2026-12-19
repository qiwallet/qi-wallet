# Spec: Qi Wallet browser extension (v0.3)

Status: **built** in `apps/extension` as version 0.1.0, approved by the owner on 2026-12-19. Not in the browser's web store yet.

## Goal

Qi Wallet as a browser extension that any dApp can connect to. The extension holds the account key on
the device, and Quantum Shield reads every request before the user can sign it. Today the web app
connects to another wallet through an injected provider and keeps only the Quantum seed; the
extension removes that dependency.

## Scope of the first release

| Area | In the first release | Later |
|---|---|---|
| Browsers | desktop browsers that run Manifest V3 extensions | other browsers, mobile |
| Chains | 4663, and testnet 46630 for the Quantum Vault | other EVM chains |
| Keys | one account, created on the device or imported by phrase, private key or backup file | several accounts, hardware keys, passkey unlock |
| Recovery | encrypted backup file plus password | social recovery through the Qi account |
| Requests | connect, send, sign message, sign typed data | batch calls (EIP-5792) |
| Protection | Quantum Shield on every request; buys go through the app, where Quantum Check runs first | Quantum Check inside the extension, Second Key co-signing, on-chain PolicyGuard |
| Screens | wallet, send, receive, connected sites, activity, Shield switch, lock | swaps inside the popup (the app handles them) |

## Flow

```
dApp -> inpage provider (EIP-1193, announced with EIP-6963)
     -> content script -> service worker
     -> decode and judge locally with @qi/core (assessSigning: the rules the web app's signing sheet uses)
     -> approval window: plain words, safe / needs attention / blocked, reason, next safe step
     -> user signs (blocked requests cannot be signed while Shield is on)
     -> signed with the key unlocked in the service worker -> RPC
```

## Interfaces

**Provider.** Announced through EIP-6963 with the name Qi Wallet, rdns `tech.qiwallet` and the mark
as its icon. It sets `window.ethereum` only when no other wallet has, so it never fights another
wallet for the page. The worker takes a page's origin from the browser, never from the message.

| Method | Behaviour |
|---|---|
| `eth_requestAccounts`, `eth_accounts` | connect prompt per origin; the list of connected sites is revocable |
| `eth_chainId`, `net_version`, `wallet_switchEthereumChain` | 4663 and 46630 only; any other chain is refused with code 4901 |
| `wallet_addEthereumChain` | refused unless the chain is 4663 or 46630 |
| `eth_sendTransaction` | decode, verdict, approval window, sign, send; one waiting request per site, refused after four minutes |
| `personal_sign` | readable text only; unreadable hex is refused |
| `eth_signTypedData_v4` | the domain chain id must match; permits to an unverified spender are blocked |
| `eth_sign`, EIP-7702 authorizations | always refused |
| `wallet_getPermissions`, `wallet_revokePermissions` | standard behaviour |
| read methods (`eth_call`, `eth_getBalance`, `eth_estimateGas` and others) | forwarded to the RPC endpoint |

**RPC.** The allowlisted endpoint `POST /api/rpc/:chainId` the web wallet already uses, for 4663 and
46630, with per-client rate limits and the fallback list of RPC endpoints. The API never logs
addresses or calldata from it. The network is kept per site.

**Key storage.** A 24-word phrase from the browser's random source (or an imported phrase or key),
sealed at rest with a key derived from the user's password (scrypt) and AES-256-GCM, together with
a Quantum seed where the phrase has fewer than 24 words (a 24-word phrase brings its own Quantum Key). While unlocked, the account key alone sits in the browser's session store: in memory,
never on disk, readable by the extension's own pages and worker only. Browsers stop an idle worker
after 30 seconds, so worker memory alone would lock the wallet all the time. The key is cleared on
lock, after 15 minutes without use by default (reads by a page do not count as use), and when the
browser closes. Backup uses the same encrypted file format as the web app's built-in wallet
(`docs/specs/web-wallet.md`), so a wallet moves between them with one file. Importing a recovery
phrase follows the same rules as the web app's import screen.

**Code.** `apps/extension`, React and TypeScript, built with the Vite already in this repository
instead of an extension framework: fewer dependencies around a key. It reuses `@qi/core` (decoder and
rules), `@qi/keyring` (provider, phrase, sealing) and the web app's components. No remote code:
every script ships in the package, and the extension's policy allows scripts from itself only.

**Permissions.** `storage`, `alarms` (auto-lock) and one host, `https://qiwallet.tech`. The page
scripts run on https pages and on localhost, because any page may be a dApp; they carry messages and
read nothing from the page.

## Threat model

| Threat | Answer |
|---|---|
| Malicious or phishing dApp | domain check on connect, decode and verdict on every request, blocks with a reason |
| Unlimited approval, blind permit, setApprovalForAll | blocked by the Shield rules; exact-amount approval offered as the next step |
| Look-alike recipient (address poisoning) | look-alike check against the address book and history |
| Token that traps the sell | not checked in the extension yet: a buy in the app runs Quantum Check first; a buy on another site shows as needs attention |
| Clickjacking of the approval | approval opens in its own extension window, never inside the page |
| Key theft from disk | password-derived encryption; the stored file alone is useless |
| Key theft from memory | key only in the in-memory session store while unlocked, out of reach of pages; auto-lock |
| Another extension or page script | messages are checked by origin and tab; the inpage script never sees the key |
| RPC answering with false data | our API with fallback endpoints; chain id checked on every response |
| Signature replay | EIP-155 on transactions, EIP-712 domain chain id must match the active chain |
| Decode or verdict service down | none is used: the verdict is computed on the device, and an unreadable request is blocked |
| A screen that skips the verdict | the worker checks the verdict again and refuses to sign a blocked request while Shield is on |
| Supply chain | lockfile, Dependabot, code scanning, no remote code, a zip with the same bytes for the same sources |

Honest limits: the extension cannot protect a user who turns Shield off and signs; calls to unknown
contracts and first-time recipients are shown as needs attention, not blocked; on connect, only hosts
that imitate ours are recognised, there is no list of phishing sites; signatures are ECDSA, so the account
itself is not quantum-safe; nothing here is audited yet.

## Test plan

- Unit: key generation and encryption round trip, backup compatibility with the web app, provider
  method routing, refusal of every method in the refused list, chain id checks.
- Shield: the attack set from `packages/core` replayed through the extension path (unlimited
  approval, Permit and Permit2 phishing, setApprovalForAll, look-alike recipient, sign-in for another
  site, 7702) must all end blocked or refused.
- Smoke (`npm run smoke -w @qi/extension`): the built files against a stand-in for the browser's API,
  from the page's first request to a signature, a block and a lock.
- In a real browser: not run yet. Load `apps/extension/dist` unpacked and walk through setup, connect,
  send, sign and lock before each store upload.

## Release

`npm run package -w @qi/extension` writes `apps/extension/release/qi-wallet-extension-<version>.zip`;
CI does the same on every push and keeps the zip as an artifact. The version comes from
`apps/extension/package.json` and must rise with every store upload. Publishing needs the owner's
developer account; that step is the owner's. The privacy policy covers the extension and must be live
before the upload.
