# Security policy

Qi Wallet exists to refuse drains, so we treat every report as important. Thank you for taking the
time to look.

## Current status

Read this first. It is the honest state of the project today.

- **No external audit yet.** The Quantum Vault (`QuantumVault.sol`, `Lamport.sol`, commit `03576fa`)
  has an internal audit: a manual review by two reviewers and a security patch check,
  `contracts/reviews/2026-12-09-quantum-vault.md`. Its 2 medium findings are fixed in vault v2
  (commit `2c4afce`), reviewed in the same report. `contracts/AUDIT.md` is an internal self-review of the account modules against our
  threat model. Neither replaces an external audit by an independent firm.
- **Quantum Vault v3 is deployed without an external audit.** It runs on chain 4663 at
  `0x9192B9Eb5336DD8FEeb965a083e7DF2aFd76dfd6` and on testnet 46630 at
  `0x8fEF00A27736528381F22C27BA4336E7872763C9`, source verified on both. The project rules ask for an
  external audit before a mainnet deployment; the owner set that aside for this contract on 2026-12-19. Each vault is
  capped at 0.05 ETH, there is no admin, and the app does not open deposits: it runs Quantum Transfer in rehearsal mode.
- **Its signature scheme is new.** leanSPHINCS v0.1 is still under review by its authors, who advise against using it in
  production. Every spend therefore also needs the wallet signature, and the classical exit needs no Quantum Key. The
  verifier is their reference contract, unchanged, pinned by code hash. The signer is ours, checked byte for byte
  against their published vectors, and has not been reviewed by a cryptographer. Neither has the Lamport verifier of
  versions 1 and 2. The post-quantum library we wrap has a self-audit only.
- **The Quantum Vault's classical exit is classical.** It needs only the wallet key: after a public
  7-day delay it moves the whole balance unless the Quantum Key cancels it, so owners must watch
  for exit requests they did not make.
- **The account modules are not deployed.** The validator, policy hook, escape hatch, swap gate and
  registries in `contracts/` are built and tested, and run nowhere.
- **Quantum Shield runs in the app today.** Its refusals are enforced by the client, and the user can
  switch it off. The on-chain policy hook that enforces the same rules inside the account is not
  deployed yet.
- **Our services are not TEE-attested.** The API, Quantum Check and Quantum Radar run on a standard
  cloud host. Attestation is a requirement before any mainnet account launch.
- **Chain limits apply.** The outer transaction is still signed with ECDSA, and the chain's sequencer
  can filter transactions. No safety path in Qi Wallet depends on forced inclusion.
- **Quantum Check filters contract-level traps, not market risk.** A token that passes can still lose
  value.

Nothing in this repository or the app asks anyone to place mainnet funds in a contract we wrote. A mainnet
deployment needs an external audit and the owner's explicit approval; vault v3 is the one exception, described above.

## Supported versions

Qi Wallet is pre-1.0 and ships from `main`.

| Version | Supported |
|---|---|
| `main` and the live deployment | Yes |
| Quantum Vault v3 on chain 4663 and testnet 46630 (addresses above) | Yes |
| Older commits, forks and self-hosted copies | No |

## Reporting a vulnerability

**Please do not open a public issue, discussion or pull request for a vulnerability.**

Report it through private vulnerability reporting: open the **Security** tab of this repository and
choose **Report a vulnerability**. Only you and the maintainers can see the report.

A good report includes:

- the affected component (contract, endpoint, package or page) and the commit or URL;
- what an attacker gains, and what they need first;
- steps to reproduce, ideally a failing test or a script against testnet 46630 or a local fork;
- any suggested fix.

Never include a real private key or seed phrase, yours or anyone's.

**What happens next.** We aim to acknowledge a report within five working days, confirm or decline it
with our reasoning, keep you updated while we fix it, and agree a disclosure date with you. We credit
reporters in the advisory unless you ask us not to. We do not offer a bug bounty at this time.

## Scope

In scope:

- **Contracts** (`contracts/`): the Quantum Vault, including its deployments, the Lamport
  verifier, and the account modules (validator, policy hook, escape hatch, swap gate, registries).
  Examples: a spend without both signatures, a one-time key accepted twice, signature replay across
  chains, vaults or nonces, a timelock that can be skipped, a policy rule that can be bypassed.
- **API** (`apps/api` and the live `/api` endpoints). Examples: a Quantum Check verdict that passes when
  a mandatory check could not run, request forgery through the logo fetcher, a checked address or
  other identifying data reaching logs or storage, rate-limit bypass with real impact, campaign
  crediting for a trade that does not qualify.
- **Web app** (`apps/web` and the live site). Examples: a drain request shown as safe by Quantum Shield,
  a look-alike recipient that is not caught, script injection, key or seed material leaving the device,
  a weakness in the encrypted backup or the passkey lock.
- **Packages** (`packages/core`, `packages/pq-crypto`, `packages/radar`, `packages/risk-engine`).
  Examples: a decoder misreading calldata or typed data, an encoding mismatch between `@qi/pq-crypto`
  and the contracts, a Radar finding that hides a real exposure.

Out of scope:

- Third-party services we use (hosting, RPC endpoints, the bridge provider, explorers) and the chain
  itself, including sequencer behaviour.
- Limits already listed under Current status, unless you show an impact beyond what is described.
- The market value of any token, including one that passes Quantum Check.
- Denial of service by traffic volume, spam, and load testing against live services.
- Social engineering, phishing of maintainers or users, and attacks that need physical access to a
  user's device after it has been opened with the user's passkey.
- Reports from automated scanners without a demonstrated impact, missing best-practice headers
  without an exploit, self-XSS, and clickjacking on pages with no sensitive action.

## Safe harbor

We will not pursue or support legal action against research that is done in good faith and within
this policy. That means you:

- test only against your own accounts, testnet 46630, a local fork or a local build;
- never move, freeze or put at risk funds that are not yours, and never touch mainnet funds of others;
- avoid privacy violations, data destruction and degrading a service, and stop as soon as you reach
  data that is not yours;
- report privately and give us reasonable time to fix the issue before any disclosure.

If you are unsure whether something is allowed, ask through the private report first. If a third party
brings a claim against you for research that followed this policy, we will make it known that your
work was authorised.
