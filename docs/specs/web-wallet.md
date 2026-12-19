# Spec: built-in wallet and Quantum Upgrade (v0.1)

Status: **approved** by the owner on 2026-12-11 (decisions at the end) and **built**: sections 1 to
6 ship in the web app. Quantum Upgrade step 3 opens once the vault v2 client update ships.

## Goal

Anyone can use Qi Wallet without installing another wallet first: create a wallet in the app,
import one they already have, export it again at any time, and follow one guided path toward
quantum-safe signatures. A connected outside wallet keeps working exactly as today.

## 1. Entry points

| Where | What |
|---|---|
| Connect sheet | "Create a new wallet", "Import a wallet", "Restore from backup file", then the outside wallets (section 6) |
| Settings, Wallet | Lock now, Show recovery phrase or private key, Download backup file, Remove from this device |
| Settings, Quantum | Quantum Upgrade (section 5), Quantum Keys, Quantum Shield switch |
| Wallet tab | the active wallet's name: "Qi Wallet on this device" or the outside wallet's own name |

## 2. Create

1. A 24-word recovery phrase from 256 bits of the platform's secure random source (BIP-39,
   English list). The account is the first standard Ethereum path, `m/44'/60'/0'/0/0`, so the
   phrase also opens the same address in any other wallet.
2. The phrase is shown once, behind a tap, as numbered words. The user confirms three
   words picked at random before going on. Copy is allowed; screenshots cannot be blocked on the
   web and nothing pretends otherwise.
3. The user sets a password (at least 12 characters, `PASSWORD_MIN_LENGTH` in `@qi/keyring`).
4. A Quantum seed (32 bytes, separate random) is made at the same time, so a new wallet is ready
   for Quantum Transfer from the first minute. It is not derived from the phrase: the vault's
   promise rests on two independent secrets.
5. Done screen: address, Receive, and "Download backup file" (the phrase plus the Quantum seed in
   one encrypted file).

Libraries: `@scure/bip39` and `@scure/bip32`, the audited packages viem already depends on, at
the same versions. `@qi/keyring` lists them directly because viem does not export phrase checks.
No new crypto code.

## 3. Import and restore

| Method | Input | Checks |
|---|---|---|
| Recovery phrase | 12, 15, 18, 21 or 24 words | every word from the list, checksum valid; account 0 by default, accounts 1 to 4 listed with their address to pick from |
| Private key | 64 hex characters, with or without 0x | inside the secp256k1 range |
| Backup file | a Qi Wallet backup (version 1 Quantum seed only, version 2, or the new version 3) | password opens it; a different unbacked wallet on the device is never replaced without an explicit confirm |

Rules for the phrase field: one text area, no autocomplete, no spellcheck, no autocapitalize, the
text is never sent over the network, never logged and never kept in plain form after the
password step. The words exist only on `/app/import`, typed or pasted by the user. Nothing in
Qi Wallet ever asks for a phrase anywhere else: not Qi Mind, not a link, not a pop-up, not
support. Qi Mind refuses to send a message that contains a valid recovery phrase or a private key
and tells the user to keep it private (a client-side check before the request leaves the page).

## 4. Storage, lock and export

- **At rest:** the phrase or key sealed with the password (scrypt N = 2^17, r = 8, p = 1, then
  AES-256-GCM: the envelope `@qi/keyring` already uses), in this origin's browser storage
  (`qi-local-wallet`). The Quantum seed keeps its own device-key storage from Quantum Keys. The
  stored record alone is useless without the password.
- **Unlocked:** the key lives only in the page's memory. It is cleared on Lock, after the
  auto-lock time in Settings (default 15 minutes), and when the tab closes. The passkey lock, if
  set, gates the app as today; the password still opens the key.
- **Signing:** the built-in EIP-1193 provider from `@qi/keyring`, for chains 4663, 46630 and
  the Quantum Swap origins 1, 42161 and 8453. A locked wallet asks for the password first. Every
  signature opens a confirm sheet with the network, recipient, amount, the most the fee can be,
  and the Quantum Shield reading. While Shield is on, the sheet refuses requests that are never
  part of the app's own flows: unlimited approvals, approval for all, permits and marketplace
  orders to unverified spenders, delegatecall, unknown 7702 delegates, blind signatures,
  look-alike recipients, chain or sign-in mismatches. The account-level rules that deny unknown
  contracts and new recipients belong to the Qi account's on-chain policy and are shown, not
  enforced, here: the trade, swap and transfer flows check those targets themselves. Chain reads
  and broadcasts go through `POST /api/rpc/:chainId`. Blind signatures, EIP-7702 authorizations
  and raw sends are refused (`REFUSED_METHODS`).
- **Export:** "Show recovery phrase" (or "Show private key" for an imported key) needs the
  password again, then a hold to reveal; copied text is cleared from the clipboard after 60
  seconds where the browser allows it. "Download backup file" writes the version 3 file.
- **Backup version 3:** body `{ v: 3, kind: "qi-wallet-backup", mnemonic | accountKey,
  quantumSeed, createdAt }`. Versions 1 and 2 still open.
- **Remove from this device:** a hold to confirm, then the record is wiped. Replacing a wallet
  with another one on the same device always asks first.

Honest limits, for the docs and legal pages (never as UI notes): a key held by a web page is
exposed to anything that can run script on this origin (a compromised dependency or host) and to
browser extensions with access to the page. The planned browser extension is the stronger home
for larger amounts. Nothing here is audited yet.

## 5. Quantum Upgrade

One guided screen for the active wallet, built-in or outside, with four steps and a live status on
each:

| Step | What it does | Status today |
|---|---|---|
| 1. Check exposure | Quantum Radar on your own address: has its public key been exposed by a past transaction | live |
| 2. Quantum Keys | make the one-time seed on this device and back it up | live |
| 3. Quantum Vault | open a vault and move ETH in, so a spend needs both your wallet and a one-time hash signature | vault v2 on testnet 46630; the app's client update for v2 comes first (per-vault keys, preview, exit state, skipped spends); chain 4663 only after an external audit and the owner's yes |
| 4. Qi account | move into the smart account and later make the Quantum Switch to ML-DSA | built and tested, not deployed |

What it does not do: it cannot make the old address quantum-safe, and tokens left in an ordinary
address stay exposed. The vault holds ETH only, up to its cap.

## 6. Outside wallets in the connect sheet (live)

- Wallets that announce themselves in this browser (EIP-6963) are listed by the name they
  announce; the user picks one and every later request goes to it. The choice is remembered on
  this device.
- On a phone without a wallet, four wallet apps are listed as links that open Qi Wallet inside the
  app's own browser. Link formats come from each wallet's developer docs (checked 2026-12-11) and
  live in `apps/web/src/native/Connect.tsx`.
- On a desktop, a QR code of the app link for a wallet app's scanner, plus Copy app link.
- Names only, no logos. Showing outside wallet names here is an owner-approved exception to the
  no-other-brands rule, limited to this sheet (2026-12-11).
- Inside a wallet app's own browser the sheet is skipped and the app connects at once.

## Threat model additions

| Threat | Answer |
|---|---|
| Phishing page copying the import screen | the phrase is only ever typed on `/app/import` of the canonical host; every other surface says Qi Wallet never asks for it; Qi Mind refuses phrases |
| Script injection on the origin | strict Content Security Policy already in place, no third-party scripts, lockfile and code scanning; key in memory only while unlocked |
| Stolen device, browser profile copied | password-sealed record; scrypt cost makes guessing slow; minimum length 12 |
| Shoulder surfing on reveal | password, then hold to reveal; hidden again when released |
| Clipboard readers | clipboard cleared after 60 seconds where allowed |
| Wrong account after import | address shown before the password step; accounts 0 to 4 listed |

## Test plan

- Unit: the BIP-39 test vector `abandon abandon ... about` gives
  `0x9858EfFD232B4033E47d90003D41EC34EcaEda94` at account 0; checksum and word-list rejection; key
  range; envelope round trip and wrong password; backup versions 1, 2 and 3 open; an unbacked
  wallet is never replaced silently; Qi Mind's phrase and key guard.
- Shield: the `packages/core` attack set through the built-in provider must end blocked.
- No headless browser runs on the owner's laptop; browser runs happen in CI.

## Decisions (owner, 2026-12-11)

1. New wallets use a 24-word phrase (2026-12-19; 12 words before that), so they move to any other wallet and
   their Quantum Key comes back with the phrase. Wallets with 12 words keep working and can still be imported.
2. Import by recovery phrase is allowed on `/app/import` only. The legal pages now say nobody from
   Qi Wallet ever asks for a phrase anywhere else.
3. Quantum Upgrade step 3 waits for the vault v2 client update, then goes live on testnet.
