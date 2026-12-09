## Summary

<!-- What changes and why, in two or three sentences. Link the spec or issue. -->

Closes #

## Type

- [ ] `feat`: a new capability
- [ ] `fix`: a bug fix
- [ ] `security`: a security hardening or fix
- [ ] `refactor` or `perf`: no behaviour change
- [ ] `docs`, `test`, `build`, `ci` or `chore`

## Risk summary

<!--
Required for any change to contracts/, packages/risk-engine/, packages/pq-crypto/, key handling or
config/ addresses. Security reviews these and can block them. Otherwise write "Low: <one line why>".
-->

- **What could go wrong:**
- **Who could exploit it, and what they would need:**
- **How the tests cover it:**
- **How to roll it back:**

## Tests

<!-- What you ran and what you added. Paste the summary lines. -->

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] `forge build` and `forge test` (when `contracts/` changed)

## Checklist

- [ ] The title follows Conventional Commits, for example `fix(web): keep the nav on one line`.
- [ ] New behaviour has tests; a fix has a test that failed before it.
- [ ] No secrets, keys, seed phrases, private RPC URLs or personal data anywhere in the diff.
- [ ] No other brand names, no em dashes, no returns talk; status claims are accurate.
- [ ] Docs, the package README and `CHANGELOG.md` are updated where behaviour changed.
- [ ] A Quantum Check rule change bumps `RULE_VERSION` and adds a changelog entry.
- [ ] Addresses added to `config/` carry their source and verification date.
