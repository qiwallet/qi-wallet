# Spec: Qi Wallet browser extension (v0.2)

Status: **proposed**, waiting for approval. No code lands before approval.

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
| Keys | one account created on the device | several accounts, hardware keys, passkey unlock |
| Recovery | encrypted backup file plus password | social recovery through the Qi account |
| Requests | connect, send, sign message, sign typed data | batch calls (EIP-5792) |
| Protection | Quantum Shield on every request, Quantum Check before a buy | Second Key co-signing, on-chain PolicyGuard |
| Screens | wallet, send, receive, connected sites, activity, Shield switch, lock | swaps inside the popup (the app handles them) |

## Flow

```
dApp -> inpage provider (EIP-1193, announced with EIP-6963)
     -> content script -> service worker
     -> decode locally with @qi/core (intent, policy, domain and look-alike checks)
     -> verdict from POST /api/decode, and GET /api/token/:address before a buy
     -> approval window: plain words, safe / needs attention / blocked, reason, next safe step
     -> user signs (blocked requests cannot be signed while Shield is on)
     -> signed with the key unlocked in the service worker -> RPC
```

## Interfaces

**Provider.** Announced through EIP-6963 with the name Qi Wallet, rdns `tech.qiwallet` and the mark
as its icon. It sets `window.ethereum` only when no other wallet has, so it never fights another
wallet for the page.

| Method | Behaviour |
|---|---|
| `eth_requestAccounts`, `eth_accounts` | connect prompt per origin; the list of connected sites is revocable |
| `eth_chainId`, `net_version`, `wallet_switchEthereumChain` | 4663 and 46630 only; any other chain is refused with code 4901 |
| `wallet_addEthereumChain` | refused unless the chain is 4663 or 46630 |
| `eth_sendTransaction` | decode, verdict, approval window, sign, send |
| `personal_sign` | readable text only; unreadable hex is refused |
| `eth_signTypedData_v4` | the domain chain id must match; permits to an unverified spender are blocked |
| `eth_sign`, EIP-7702 authorizations | always refused |
| `wallet_getPermissions`, `wallet_revokePermissions` | standard behaviour |
| read methods (`eth_call`, `eth_getBalance`, `eth_estimateGas` and others) | forwarded to the RPC endpoint |

**RPC.** A new allowlisted endpoint `POST /api/rpc/:chainId` on our API for 4663 and 46630, with
per-client rate limits and the existing fallback list of RPC endpoints. The API never logs
addresses or calldata from it.

**Key storage.** A 32-byte secp256k1 key from the browser's random source, encrypted at rest with a
key derived from the user's password (scrypt) and AES-GCM. The plain key lives only in the service
worker's memory while unlocked; it is cleared on lock, after 15 minutes idle by default, and when the
browser closes. Backup uses the same encrypted file format as the web app's built-in wallet
(`docs/specs/web-wallet.md`), so a wallet moves between them with one file. Importing a recovery
phrase follows the same rules as the web app's import screen.

**Code.** `apps/extension`, built with WXT, React and TypeScript, reusing `@qi/core` (decoder,
policy, domain and look-alike checks) and `@qi/pq-crypto` (backup format). Signing uses the
library the web app already depends on. No remote code: every script ships in the package.

## Threat model

| Threat | Answer |
|---|---|
| Malicious or phishing dApp | domain check on connect, decode and verdict on every request, blocks with a reason |
| Unlimited approval, blind permit, setApprovalForAll | blocked by the Shield rules; exact-amount approval offered as the next step |
| Look-alike recipient (address poisoning) | look-alike check against the address book and history |
| Token that traps the sell | Quantum Check before a buy; a REJECT blocks the buy; selling stays open |
| Clickjacking of the approval | approval opens in its own extension window, never inside the page |
| Key theft from disk | password-derived encryption; the stored file alone is useless |
| Key theft from memory | key only in the service worker while unlocked; auto-lock |
| Another extension or page script | messages are checked by origin and tab; the inpage script never sees the key |
| RPC answering with false data | our API with fallback endpoints; chain id checked on every response |
| Signature replay | EIP-155 on transactions, EIP-712 domain chain id must match the active chain |
| Decode or verdict service down | fail closed: the request is blocked with the reason "could not be checked" |
| Supply chain | lockfile, Dependabot, code scanning, no remote code, reproducible build in CI |

Honest limits: the extension cannot protect a user who turns Shield off and signs; the verdict
service runs on a standard cloud host and is not TEE-attested; nothing here is audited yet.

## Test plan

- Unit: key generation and encryption round trip, backup compatibility with the web app, provider
  method routing, refusal of every method in the refused list, chain id checks.
- Shield: the attack set from `packages/core` replayed through the extension path (unlimited
  approval, Permit and Permit2 phishing, setApprovalForAll, look-alike recipient, 7702 to an unknown
  contract, transfer to a new address) must all end blocked.
- End to end: a local test dApp loaded in a headless browser with the built extension. These runs
  happen in CI, not on a developer laptop.

## Release

CI builds the extension zip on every push and attaches it to each GitHub release. Publishing in the
browser's web store needs the owner's developer account and a store listing; that step is the
owner's.
