# Qi Wallet browser extension

A wallet any site can connect to. It reads each request on your device, says what it does in plain words
and stops the dangerous ones while Quantum Shield is on. Spec and threat model:
[`docs/specs/extension.md`](../../docs/specs/extension.md).

```sh
npm run package -w @qi/extension   # dist/ and release/qi-wallet-extension-<version>.zip
npm run smoke -w @qi/extension     # the built scripts against a stand-in for the browser's API
npm run test -w @qi/extension
```

To try it, open your browser's extensions page, turn on developer mode and load `apps/extension/dist`.

| Path | What it holds |
|---|---|
| `src/background/wallet.ts` | storage, lock, site permissions and the approval queue: the only path to a signature |
| `src/background/index.ts` | the service worker: wires the wallet to the browser and checks who sends each message |
| `src/page/` | the provider a page sees, and the script that carries its messages |
| `src/ui/` | setup, popup and approval screens, built from the web app's components |

The extension talks to `https://qiwallet.tech` only. It is not audited.
