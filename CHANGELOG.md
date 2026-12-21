# Changelog

All notable changes to Qi Wallet are recorded here, newest first. Each release groups its entries
under Added, Changed, Fixed and Security. Dates are UTC. Quantum Check keeps its own rule changelog in
[`packages/risk-engine/README.md`](packages/risk-engine/README.md#changelog).

## [Unreleased]

### Added

- **Verify Receipt.** Paste any Quantum Transfer hash, or open a receipt's Verify button: the app rebuilds the signed message
  from chain data and runs the leanSPHINCS check on your device, no wallet needed. A button flips one bit to show it refuses.
- **Poison Guard.** Quantum Shield now blocks a recipient that copies the start and end of any address this device paid before,
  not only your contacts.
- **Private pay link.** With Quantum Stealth on, share a QR code or link that opens a private payment to you, already filled in.
  Payments waiting for you are counted on the card.
- **Q-Day Drill.** Quantum Upgrade reads your account and shows how much of your ETH needs a hash-based signature to move,
  with a dated network roadmap toward a same-address upgrade.
- **Quantum Stealth, private receiving.** Turn it on once and people can pay your usual address while the ETH lands on a fresh
  one. Readers of the chain cannot tell that it was you, and neither can a later quantum computer as long as ML-KEM-768 holds.
  It follows ERC-8441, a draft standard, passes all its published vectors, and uses the public announcer and registry. The
  [docs](https://qiwallet.tech/docs/quantum-stealth) list who can still learn what.
- **Quantum Shield reads private payments and key registrations.** Anything hidden next to the payment keeps it a batch.
- **Quantum Vault is open in the app.** Open a vault, deposit up to 0.05 ETH and send Quantum Transfers on chain 4663. The
  contract and its signature scheme have no external audit.
- **Quantum Shield reads the Quantum Vault.** Opening, deposits, Quantum Transfers, key changes and exits are shown in plain words.
  A request to empty the vault to an address that is not yours is blocked.
- **Trading fee in Quantum Trade**, measured on the token's pool and shown apart from the price impact.
- **The Quantum Key**, one reusable hash-based key in place of one-time keys. It uses leanSPHINCS v0.1: signatures shrink
  from 16,384 to 6,772 bytes. The app builds it in a background worker, counts every signing request and verifies each
  signature on the device. Quantum Transfer rehearses with it.
- **Quantum Vault v3**, deployed on testnet 46630 and on chain 4663 at `0x9192B9Eb5336DD8FEeb965a083e7DF2aFd76dfd6`, source verified.
  A spend needs the wallet and the Quantum Key, and costs about 295,000 gas, 56% less than v2. No admin, a cap of
  0.05 ETH per vault, and no external audit yet.
- **24-word recovery phrases for new wallets**, in the app and the extension. The same words bring back the Quantum Key.
  Wallets with 12 words keep working.
- **The browser extension**, version 0.1.0 (`apps/extension`), not in a web store yet. Sites find it through EIP-6963.
  Every request is read on your device and shown in plain words; dangerous ones are stopped while Quantum Shield is on.
  It opens the same recovery phrases and backup files as the web app and asks for two browser permissions.
- **The official QIW contract** `0x6143cc761677c5C536D3Fd7Aae74644FBD8e8b79` on chain 4663, shown with a copy button on
  the website and in the docs, first on the Quantum Trade screen and marked Official on its token page.
- **A wallet inside the app.** Create one with a recovery phrase (you confirm three words),
  or import one by recovery phrase, private key or Qi backup file. It is sealed on your device with
  your password, locks itself after the auto-lock time, and asks before every signature with the
  network, amount, fee and the Quantum Shield reading. Show the phrase or key again, or download an
  encrypted backup that also holds your Quantum key, from Settings.
- **Wallet picker.** Connect lists the wallets in your browser by name; on a phone it opens Qi Wallet
  inside a wallet app's own browser, and on a desktop it shows a QR code of the app link.
- **Quantum Upgrade**, four steps from today's keys toward Q-Day: check exposure, Quantum Keys,
  Quantum Vault (testnet) and the planned Qi account.
- **Qi Mind refuses secrets.** A recovery phrase or private key typed or pasted into Qi Mind is never
  sent.
- **Qi Mind chat.** Ask in your own words: Qi Mind answers about Qi Wallet, quantum security, tokens and
  the market, shows each step while it works (thinking, every search with its query), types the answer
  out and lists numbered sources. Pasted addresses and requests still go to our own checks first.
- **Quantum Vault v2 on testnet 46630** at `0x8CC131857864c84b87300De4b711a4C7582585d4`, source verified on the testnet explorer. A
  verified one-time signature always retires its key (an action that cannot run is skipped with a
  reason and the ETH stays), spends can be relayed with the owner's EIP-712 signature, deposits are
  refused during a classical exit, and `previewSend`, `exitState` and `ROTATE` are new.
- **Held tokens show their 24h move**, and the token chart shows the price next to the change.
- **Quantum Transfer guide**, a short step-by-step the first time, with "Do not show this again".

### Changed

- **A new Quantum Radar screen.** Live addresses appear on the radar disc and can be tapped to check them. A result opens
  with the one finding that matters most, then the scores, every finding with a short title, and one row per network.
- **Radar scores no longer read missing data as a good result.** A low score is shown only when every network was read;
  otherwise the app says Not read. Address checks also stopped sending searches the archive RPC always refuses.
- **A shorter landing page.** Five motion cards with the current logo, fewer feature cards, claims and
  questions, and shorter pinned scenes. The signature figures stay in the docs.
- **The launch index lives on disk.** Every launch stays known to Quantum Check and search, while the
  server holds only the active part of the market in memory and prices the rest when someone opens it.
  Chain readers run only while the app is in use.
- **Prices on screen are read once an hour**, when someone asks for them. Quotes and swaps still read
  the pool at that moment.
- Token links on Quantum Trade come from the launchpad feed.
- The Quantum Shield switch and the Quantum Keys status moved to Settings.
- The live ETH price moved from the landing page to the wallet dashboard.

### Fixed

- **Quantum Vault screens, ready for real vaults.** The app can finish a classical exit after its delay and shows an exit that
  pays another address. A key change survives a closed page, each wallet on a device keeps its own vault key, and a mined
  spend the vault skipped is shown as failed. Vault reads go through our API, so the wallet's current network does not
  matter. A vault opens only with a Quantum Key that is backed up. The live feed reads the events of vault v3.
- **Trading costs were understated.** Quantum Check (rules 2026.12.6) counts what a token's own pool keeps, which it used to
  report as 0%, and the price impact is measured against the price now with fees left out.
- **The signing sheet showed native amounts in wei.** It now reads "Sends 0.001 ETH" instead of the raw number.

### Security

- Internal audit of the Quantum Vault with a fix review for v2 in
  [`contracts/reviews/2026-12-09-quantum-vault.md`](contracts/reviews/2026-12-09-quantum-vault.md).

## [0.1.0] - 2026-12-09

First tagged release: what is live at qiwallet.tech today.

### Added

- **qiwallet.tech** as the public address. `www.qiwallet.tech` and the platform address redirect to it.
- **Qi Wallet app** at `/app`. It installs to the home screen, locks with a passkey, and has Wallet,
  Trade, Quantum, Radar and Settings tabs.
- **Quantum Shield.** Every request is decoded into plain words and judged before you sign: safe,
  needs attention or blocked, with a reason and a next safe step for every block. Unlimited approvals,
  blind permits and look-alike recipients are refused. An on and off switch lives on the Shield screen.
- **Quantum Check.** Ten checks on a token before you buy, under versioned rules (now `2026.12.5`). A
  mandatory check that cannot run means reject. Launchpad tokens and manual deploys are judged
  differently, holder concentration accounts for wallets funded from one source, and **Scan again**
  asks for a fresh verdict.
- **Quantum Radar.** A free exposure check for any address on chain 4663 and three other EVM chains,
  with quantum, drain and approval scores, plus a live feed of keys being exposed on chain 4663. No
  connection, no signature.
- **Quantum Trade.** Every launchpad token on chain 4663, across every launch factory, with live price,
  market value, liquidity, a price chart (5 minute, 1 hour and 1 day), token logos and a top by market
  cap strip. Every token shows its Quantum Check before you buy, trades are confirmed with a hold, and
  approvals are for the exact amount.
- **Quantum Swap.** Bring ETH to chain 4663 from other networks in one flow, with the full cost up front
  and every step tracked to arrival.
- **Quantum Receive.** A payment QR that carries the chain id, so the sender pays on the right network.
- **Quantum Transfer.** A five-step flow with a Quantum Receipt for every transfer. It runs in rehearsal
  mode in the app until a mainnet Quantum Vault exists.
- **Quantum Vault on testnet 46630** at `0x0b3e713f00Ef4c75dc87e7abD6a8Ac2D0DfcFb76`, with source
  verified on the testnet explorer. No owner, no admin, no upgrade path and no fees; 0.05 ETH cap per
  vault and a 7-day timelock on the classical exit.
- **Quantum Keys.** The one-time seed is created on the device, sealed there, and leaves only as an
  encrypted backup you export.
- **Qi Mind.** Plain-language answers about an address, a token or a request, built on what Quantum
  Shield, Quantum Check and Quantum Radar found. It reads; it cannot sign or change a rule.
- **Quantum Rewards.** A round-based volume campaign for trades and swaps made through Qi Wallet,
  verified on chain. Round 1 starts 2026-12-18 03:00 UTC. Rounds, rules and the board are public at
  `GET /api/campaign`. Quantum Staking is announced and not live.
- **Invite event** with personal invite links and a public board.
- **Live ETH price** in the site navigation.
- **Docs** at `/docs` with search, and legal pages: Terms of Use, Privacy, Cookies and Risk Disclosure.
- **API** on the same origin as the app: health, Radar, Quantum Check, decode, launchpad index, quotes
  and swap steps, balances, transaction status, bridge quotes, live feed, ETH price, invites and the
  campaign. See [`docs/specs/api.md`](docs/specs/api.md).

### Security

- Contracts for the Quantum Vault and the account modules (validator, policy hook, escape hatch, swap
  gate and registries) with 247 tests across unit, fuzz, invariant and attack suites. Internal
  self-review in [`contracts/AUDIT.md`](contracts/AUDIT.md). **Not audited.** Only the Quantum Vault is
  deployed, on testnet 46630.
- Chain reads accept a list of RPC endpoints tried in order, so the API keeps answering when one
  endpoint stops.
- The API never stores or logs a checked address; request logs keep the route, status and duration
  only. Invite data is stored as digests.
- The container image runs as an unprivileged user.

[Unreleased]: https://github.com/qiwallet/qi-wallet/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/qiwallet/qi-wallet/releases/tag/v0.1.0
