# @qi/core

The shared core of Qi Wallet. It decodes every kind of signing request into a typed intent, judges it
with the Quantum Shield rule set, and defines the stable codes that every service returns instead of
prose. It also holds the chain configuration, the look-alike and domain checks, the chain data clients
used by the API, the logger interface and the Quantum Vault ABI. The same code runs in the browser (the
client firewall) and in the API (`POST /api/decode`), so a request gets the same verdict in both places.

## Scripts

| Script | What it does |
|---|---|
| `npm run typecheck -w @qi/core` | Type-checks the package |
| `npm test -w @qi/core` | Runs the Vitest suite in `test/` |

The package ships TypeScript source (`exports` points at `src/index.ts`); the web build and the API
bundle compile it.

## Key exports

| Export | Purpose |
|---|---|
| `decodeTransaction`, `decodeCall`, `decodeTypedData`, `decodePersonalSign`, `decodeAuthorization`, `parseSiwe` | Turn a transaction, EIP-712 typed data, a personal message or an EIP-7702 authorization into a typed intent; batches are decoded to `MAX_BATCH_DEPTH` |
| `evaluateRequest`, `buildContext` | Apply the Quantum Shield rules to a decoded request: verdict, reasons (most severe first) and the next safe step |
| `MATURITY_SECONDS`, `DEFAULT_NORMAL_LIMIT_WEI` | Address-book maturity (24 hours) and the default normal-mode limit (0.01 ETH) |
| `VERDICTS`, `RULE_CODES`, `SUMMARY_CODES`, `NEXT_STEP_CODES`, `CHECK_IDS`, `CHECK_CODES`, `FINDING_CODES` | The stable code lists; the web app maps each code to plain words |
| `findLookAlike`, `isLookAlike`, `withoutZeroValueTransfers` | Address-poisoning defence: match the first and last characters people actually read, and hide zero-value transfers |
| `checkDomain`, `normalizeHost`, `skeleton` | Look-alike domain detection: homoglyphs, typos, combos and TLD swaps |
| `CHAINS`, `getChain`, `PRIMARY_CHAIN_ID`, `contract4663` | Chain configuration and the chain 4663 address book read from `config/` |
| `createChainClient`, `archiveRpcLogs`, `explorerLogs`, `explorerTopHolders` | Chain data clients with RPC fallback lists, used by the API, Radar and Quantum Check |
| `Logger`, `noopLogger`, `errorKind` | Logger interface; `errorKind` reports an error's class only, since library messages can carry addresses |
| `QUANTUM_VAULT_ABI` | The Quantum Vault ABI, generated from the contract build output |
| `BRAND` | The single source for the product name, ticker and taglines |

## Verdicts

Every request ends in one of three states: `safe`, `attention` (needs attention) or `blocked`. A
blocked request always carries a reason code and a next safe step, for example
`rule_unlimited_approval` with `next_approve_exact`. The rule set is deny by default: a request passes
because a rule allows it, not because no rule refused it.

## Rules for changes

- A new code goes into `src/codes.ts` and gets its plain-language string in `apps/web/src/app/codes.ts`
  in the same pull request.
- Addresses come from `config/`, each with its source and verification date. Nothing here hard-codes
  an address, an ABI or a chain id from memory.
- The decoder and the rules decide what a user is allowed to sign. A change to either carries a risk
  summary in the pull request and a test for the request it affects.

## Disclaimer

Qi Wallet is an independent project. It is not affiliated with, endorsed by, sponsored by or
connected to any third party. All product names and marks are the property of their respective
owners. Nothing here is financial advice.
