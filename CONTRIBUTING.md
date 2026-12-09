# Contributing to Qi Wallet

Thanks for helping. This guide covers setup, how we name branches and commits, what a pull request
needs, the code style, and how to add a Quantum Check rule.

The ground rules below bind every change: code, docs, copy, commits, issues and pull requests. If a
change would break one of them, the change is wrong. Read them once before your first pull request.

## Ground rules

- **Spec before code.** A new feature starts as `docs/specs/<feature>.md` with goal, flow, interfaces,
  threat model and test plan, and waits for approval before code lands.
- **Security has a veto** over `contracts/`, `packages/risk-engine/` and anything that touches keys
  (including `packages/pq-crypto/` and key handling in `apps/web`).
- **Deny by default, fail closed.** When a check errors, times out or cannot be verified, the answer is
  a refusal.
- **Never guess an address, ABI or chain id.** Read it from a primary source or from the chain, then
  record it in `config/` with the source link and the verification date.
- **No secrets.** `.env` and `.secrets/` are ignored. `.env.example` carries names only.
- **Non-custodial.** Keys are created and kept on the user's device. No service of ours holds a key,
  a seed phrase or the ability to move funds alone, and nothing ever asks for a seed phrase.
- **No home-made cryptography.** Post-quantum and classical primitives come from vetted libraries.
- **No mainnet deploy** without an external audit. "Audited" appears only next to a linked report,
  its scope and the commit hash.
- **No other brands.** No other wallet, company, product or protocol is named anywhere public. Swap
  venues are numbered (Venue I, II, III). Technical names from manifests, the chain a user must select
  and open standards (ERC and EIP numbers, FIPS names) are fine.
- **Plain words.** No em dashes, no exclamation marks, no returns talk, and status stays accurate:
  planned is planned, testnet is testnet.
- **One author per commit.** Commits are authored by the person who wrote them, with no extra trailers
  or tool watermarks.

## Setup

Requirements: Node.js 22 or later with npm. For contracts, Foundry with forge 1.8 or later.

```bash
npm ci
npm run typecheck
npm test
```

Run the app locally in two terminals:

```bash
npm run dev:api   # API on http://localhost:8787
npm run dev:web   # dev server on http://localhost:5173, proxies /api
```

Contracts live outside the npm workspaces and keep their own lockfile:

```bash
cd contracts
npm ci
forge build
forge test
```

Every API setting is optional locally; see `.env.example` for the names and the root
[README](README.md#getting-started) for what they do.

## Branches

Work on a short-lived branch from `main`, named `<type>/<short-topic>` in lowercase with hyphens. The
type matches the commit type:

```
feat/quantum-check-hook-fee
fix/web-nav-wrap
docs/radar-score-weights
test/vault-replay-attack
chore/bump-viem
```

## Commits

We use Conventional Commits. One change per commit, an imperative subject under 60 characters, and a
body that explains why.

```
<type>(<scope>): <subject>

<why this change, what it affects>
```

**Types:** `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`, `security`.

**Scopes:** `web`, `api`, `core`, `pq-crypto`, `radar`, `risk-engine`, `contracts`, `config`, `docs`,
`ci`, `deps`.

Examples from this repository's areas:

```
feat(risk-engine): read snipe exemptions from the launch window
fix(web): keep brand and Open app on one nav line
feat(api): serve token logos through a bounded disk cache
fix(radar): mark a capped approval history as partial
test(contracts): refuse a replayed vault spend
docs(pq-crypto): document the Lamport key schedule
chore(deps): bump viem to 2.58
```

Never amend or force-push a commit that is already on the remote, and never backdate one.

## Pull requests

Keep a pull request to one topic. The template asks for the following; a pull request is ready for
review when every item holds.

- [ ] Title in Conventional Commits form.
- [ ] Linked spec for a new feature, or a linked issue for a fix.
- [ ] `npm run typecheck`, `npm test` and `npm run build` pass.
- [ ] `forge build` and `forge test` pass when `contracts/` changed.
- [ ] New behaviour has tests; a bug fix has a test that failed before it.
- [ ] No secrets, keys, seed phrases, private RPC URLs or personal data in code, fixtures or logs.
- [ ] No other brand names, no em dashes, no returns talk.
- [ ] Docs, package README and [CHANGELOG.md](CHANGELOG.md) updated where behaviour changed.
- [ ] Addresses added to `config/` carry their source and verification date.
- [ ] **Risk summary** for any change to `contracts/`, `packages/risk-engine/`, `packages/pq-crypto/`
      or key handling: what could go wrong, who could exploit it, how the tests cover it, and how to
      roll it back. Security reviews these and can block them.

CI runs typecheck, tests and the build on Node 22 and 24, plus `forge build` and `forge test`.

## Code style

**TypeScript**

- Strict mode with the flags in `tsconfig.base.json` (`noUncheckedIndexedAccess`,
  `verbatimModuleSyntax`, `isolatedModules`). ES modules only; use `import type` for types.
- Two-space indentation, double quotes, semicolons.
- Explicit types at module boundaries. No `any` without a written reason.
- Validate input at the boundary with a `zod` schema.
- User-facing text is a stable code plus params, defined in `packages/core/src/codes.ts`. The API
  never returns prose; the web app owns the strings (`apps/web/src/app/codes.ts`).
- Log through the logger (the `Logger` interface in `@qi/core`, `pino` in the API), never
  `console.log`. Logs never carry keys, seeds, signatures, checked addresses or query strings.
- One responsibility per file. Comments explain a non-obvious why and nothing else.
- No `TODO`, `FIXME`, commented-out code, dead code or unused exports.
- Tests use Vitest, live in each workspace's `test/` folder as `*.test.ts`, and run against fakes and
  recorded fixtures rather than live endpoints.

**Solidity**

- Solidity 0.8.39, Cancun target, formatting from `[fmt]` in `contracts/foundry.toml` (line length
  110, four spaces, double quotes). Run `forge fmt` before you commit.
- Audited libraries only. No inline assembly without a written reason.
- Time logic uses timestamps, never `block.number`. Amounts are measured by balance change.
- Every signature binds the chain id, the account, a nonce and an expiry.
- Every contract has unit, fuzz and invariant tests and an attack test for each item in its threat
  model, with branch coverage at or above 95%.

## Adding a Quantum Check rule

Quantum Check lives in `packages/risk-engine`. Its rules are versioned, and every verdict carries the
version it was made under, so a rule change is always a version change.

1. **Describe it first.** Open an issue or spec with what the rule catches, how it reads the chain,
   whether it is mandatory, and how it behaves for launchpad tokens and manual deploys.
2. **Add the codes.** Add the check id and its result codes to `packages/core/src/codes.ts`, and the
   plain-language strings to `apps/web/src/app/codes.ts`.
3. **Implement it** in `packages/risk-engine/src/` and wire it into the engine. A mandatory check whose
   data source is missing or times out returns `unavailable`, which is a REJECT.
4. **Bump the rule version.** Raise `RULE_VERSION` in `packages/risk-engine/src/config.ts`. The format
   is `YYYY.MM.N`: the year, the month, then a counter that starts at 1 each month.
5. **Update the changelog.** Add an entry at the top of the Changelog in
   [`packages/risk-engine/README.md`](packages/risk-engine/README.md) with the version, the date and
   what changed, and update the Checks table there.
6. **Add tests** in `packages/risk-engine/test/` for pass, fail and unavailable, and for launchpad and
   manual tokens where they differ. A malicious example must be rejected.
7. **Update the public docs:** the check ids in [`docs/specs/api.md`](docs/specs/api.md) and the rule
   version and check table on the Quantum Check docs page (`apps/web/src/docs/pages/protection.tsx`).
8. **Write the risk summary** in the pull request. Quantum Check is under the security veto.

## Reporting security issues

Do not open a public issue. Use **Security > Report a vulnerability** on this repository, as described
in [SECURITY.md](SECURITY.md).

## Code of Conduct

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
