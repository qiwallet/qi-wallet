// Runs the built worker, content and page scripts against a small stand-in for the browser's extension
// API: a page finds the wallet, connects and signs, all through the files that ship. Run after build.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

const dist = new URL("../dist/", import.meta.url);
const source = (name) => readFileSync(new URL(name, dist), "utf8");
const ID = "qiwalletsmoketest";
const SELF = `chrome-extension://${ID}`;
const SITE = "https://dapp.example";
const PASSWORD = "correct horse battery";
const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const ADDRESS = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";

const event = () => {
  const list = [];
  return { addListener: (fn) => list.push(fn), fire: (...args) => list.map((fn) => fn(...args)) };
};
const storage = () => {
  const data = new Map();
  return {
    data,
    get: async (key) => (data.has(key) ? { [key]: structuredClone(data.get(key)) } : {}),
    set: async (o) => Object.entries(o).forEach(([k, v]) => data.set(k, structuredClone(v))),
    remove: async (key) => void data.delete(key),
  };
};
const until = async (read, what) => {
  for (let i = 0; i < 600; i++) {
    const value = read();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
};

const globals = { console, crypto, TextEncoder, TextDecoder, URL, AbortSignal, AbortController, setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask, structuredClone, performance, Event, CustomEvent, atob, btoa };

// ---- Worker -----------------------------------------------------------------------------------

const onMessage = event();
const onConnect = event();
const onAlarm = event();
const onRemoved = event();
const onInstalled = event();
const local = storage();
const session = storage();
const toTabs = event();
const opened = [];
const requests = [];
let badge = "";

const answers = {
  eth_getTransactionCount: "0x5",
  eth_estimateGas: "0x5208",
  eth_getBlockByNumber: { baseFeePerGas: "0x2faf080" },
  eth_maxPriorityFeePerGas: "0x0",
  eth_sendRawTransaction: `0x${"ab".repeat(32)}`,
};
const fakeFetch = async (url, init) => {
  const body = JSON.parse(init.body);
  requests.push({ url, method: body.method });
  return { ok: true, status: 200, json: async () => ({ jsonrpc: "2.0", id: body.id, result: answers[body.method] }) };
};

const chrome = {
  runtime: { id: ID, getURL: (path) => `${SELF}/${path}`, onMessage, onConnect, onInstalled },
  storage: { local, session },
  alarms: { create: async () => undefined, onAlarm },
  action: { setBadgeText: async ({ text }) => void (badge = text), setBadgeBackgroundColor: async () => undefined },
  windows: { create: async (o) => (opened.push(o), { id: 7 }), update: async () => ({ id: 7 }), onRemoved },
  tabs: { create: async (o) => void opened.push(o), query: async () => [{ id: 1 }], sendMessage: async (_tab, message) => void toTabs.fire(message, { id: ID }) },
};
// A worker has no window or document: anything that reaches for them fails here.
const worker = createContext({ ...globals, chrome, fetch: fakeFetch });
worker.self = worker;
runInContext(source("background.js"), worker, { filename: "background.js" });

/** Hands a message to the worker the way the browser would, with a sender the browser filled in. */
const deliver = (message, sender) =>
  new Promise((resolve) => {
    const kept = onMessage.fire(structuredClone(message), { id: ID, ...sender }, (r) => resolve(structuredClone(r)));
    if (!kept.includes(true)) resolve(undefined);
  });
const screen = async (op, args) => {
  const r = await deliver({ to: "wallet", op, args }, { origin: SELF });
  assert.ok(r, `${op} was not answered`);
  return r;
};

let state = null;
const port = { name: "qi-ui", sender: { id: ID, origin: SELF }, postMessage: (s) => void (state = structuredClone(s)), disconnect: () => undefined, onDisconnect: event(), onMessage: event() };
onConnect.fire(port);

// ---- Page -------------------------------------------------------------------------------------

const target = new EventTarget();
const page = createContext({
  ...globals,
  location: { origin: SITE },
  addEventListener: target.addEventListener.bind(target),
  removeEventListener: target.removeEventListener.bind(target),
  dispatchEvent: target.dispatchEvent.bind(target),
  postMessage: (data, to) => {
    assert.equal(to, SITE);
    const copy = structuredClone(data);
    queueMicrotask(() => target.dispatchEvent(Object.assign(new Event("message"), { data: copy, source: page.window })));
  },
  chrome: { runtime: { id: ID, sendMessage: (m) => deliver(m, { origin: SITE, tab: { id: 1 }, frameId: 0 }), onMessage: toTabs } },
});
page.window = runInContext("globalThis", page);
runInContext(source("content.js"), page, { filename: "content.js" });

const found = [];
target.addEventListener("eip6963:announceProvider", (e) => found.push(e.detail));
runInContext(source("inpage.js"), page, { filename: "inpage.js" });
target.dispatchEvent(new Event("eip6963:requestProvider"));

// ---- The run ----------------------------------------------------------------------------------

assert.ok(found.length >= 1, "the wallet announced itself");
const { info, provider } = found[0];
assert.equal(info.name, "Qi Wallet");
assert.equal(info.rdns, "tech.qiwallet");
assert.match(info.icon, /^data:image\/png;base64,/);
assert.equal(page.window.ethereum, provider);

const seen = [];
provider.on("accountsChanged", (a) => seen.push(structuredClone(a)));

// No wallet yet: the site is refused and setup opens.
await assert.rejects(provider.request({ method: "eth_requestAccounts" }), { code: 4100 });
assert.ok(opened.some((o) => o.url === `${SELF}/index.html?view=setup`));

// A page cannot reach what only the extension's own screens may call.
assert.equal(await deliver({ to: "wallet", op: "reveal", args: { password: PASSWORD } }, { origin: SITE, tab: { id: 1 }, frameId: 0 }), undefined);
assert.equal(await deliver({ to: "provider", args: { method: "eth_accounts" } }, { origin: SITE, tab: { id: 1 }, frameId: 3 }), undefined);

const made = await screen("save", { from: "phrase", phrase: PHRASE, index: 0, password: PASSWORD, replace: false });
assert.deepEqual(made, { ok: true, value: ADDRESS });
assert.ok(!JSON.stringify([...local.data]).includes("abandon"), "nothing readable on disk");

const connecting = provider.request({ method: "eth_requestAccounts" });
await until(() => state?.pending[0]?.kind === "connect", "the connect request");
assert.equal(state.pending[0].origin, SITE);
assert.equal(badge, "1");
assert.ok(opened.some((o) => o.type === "popup" && o.url === `${SELF}/index.html?view=approve`));
await screen("answer", { id: state.pending[0].id, ok: true });
assert.deepEqual([...(await connecting)], [ADDRESS]);
await until(() => seen.some((a) => a[0] === ADDRESS), "accountsChanged");

const sending = provider.request({ method: "eth_sendTransaction", params: [{ from: ADDRESS, to: "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4", value: "0x1" }] });
await until(() => state?.pending[0]?.kind === "review", "the signing request");
await screen("answer", { id: state.pending[0].id, ok: true });
assert.equal(await sending, answers.eth_sendRawTransaction);
await until(() => state?.history.length === 1, "the activity entry");

const unlimited = provider.request({ method: "eth_sendTransaction", params: [{ from: ADDRESS, to: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", data: `0x095ea7b3${"0".repeat(24)}3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad${"f".repeat(64)}` }] });
await until(() => state?.pending[0]?.verdict?.tone === "blocked", "the blocked approval");
assert.equal((await screen("answer", { id: state.pending[0].id, ok: true })).error.message, "blocked");
onRemoved.fire(7);
await assert.rejects(unlimited, { code: 4001 });

await screen("lock", null);
assert.equal(session.data.size, 0, "the key left memory");
await until(() => seen.at(-1)?.length === 0, "the page to lose the account");

assert.deepEqual([...new Set(requests.map((r) => r.url))], ["https://qiwallet.tech/api/rpc/4663"], "one host only");
assert.equal(requests.filter((r) => r.method === "eth_sendRawTransaction").length, 1);
process.stdout.write("smoke: announce, setup, connect, sign, block and lock passed on the built files\n");
process.exit(0);
