import { ERR, KeyringError, ProviderRpcError } from "@qi/keyring";
import { API_ORIGIN } from "../shared/config";
import { UI_PORT, type PageMessage, type Reply, type Snapshot, type UiMessage } from "../shared/protocol";
import type { Area, DiskState, MemoryState } from "./state";
import { Wallet } from "./wallet";

const RPC_TIMEOUT_MS = 20_000;
const LOCK_ALARM = "lock";
const SELF = chrome.runtime.getURL("").replace(/\/$/, "");

function area<T>(store: chrome.storage.StorageArea, key: string): Area<T> {
  return {
    read: async () => ((await store.get(key))[key] as T | undefined) ?? null,
    write: (value) => (value === null ? store.remove(key) : store.set({ [key]: value })),
  };
}

let rpcId = 0;

async function rpc(chainId: number, method: string, params: unknown[]): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${API_ORIGIN}/api/rpc/${chainId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      credentials: "omit",
    });
  } catch {
    throw new ProviderRpcError(ERR.disconnected, "The network could not be reached");
  }
  const body = (await res.json().catch(() => null)) as { result?: unknown; error?: { code?: unknown; message?: unknown } } | null;
  if (body && "result" in body) return body.result;
  const code = typeof body?.error?.code === "number" ? body.error.code : ERR.internal;
  const message = typeof body?.error?.message === "string" ? body.error.message : `Network error ${res.status}`;
  throw new ProviderRpcError(code, message.slice(0, 200));
}

// ---- Approval window --------------------------------------------------------------------------

let approvalWindow: number | null = null;
let opening: Promise<void> | null = null;

async function showApproval(): Promise<void> {
  if (approvalWindow !== null) {
    try {
      await chrome.windows.update(approvalWindow, { focused: true });
      return;
    } catch {
      approvalWindow = null;
    }
  }
  const created = await chrome.windows.create({ url: chrome.runtime.getURL("index.html?view=approve"), type: "popup", width: 392, height: 660, focused: true });
  approvalWindow = created?.id ?? null;
}

const openApproval = (): Promise<void> => (opening ??= showApproval().finally(() => (opening = null)));

/** The window is about to close itself: a request that arrives now opens a new one and is not refused with it. */
function releaseApproval(): void {
  approvalWindow = null;
}

chrome.windows.onRemoved.addListener((id) => {
  if (id !== approvalWindow) return;
  approvalWindow = null;
  wallet.rejectAll();
});

async function openSetup(): Promise<void> {
  await chrome.tabs.create({ url: chrome.runtime.getURL("index.html?view=setup") });
}

// ---- Wallet -----------------------------------------------------------------------------------

const screens = new Set<chrome.runtime.Port>();

/** Tells pages that something changed without saying what: each page asks again under its own origin. */
async function notifyPages(): Promise<void> {
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, { to: "page" }, { frameId: 0 }).catch(() => undefined);
  }
}

function changed(snapshot: Snapshot, pagesToo: boolean): void {
  for (const port of screens) port.postMessage(snapshot);
  const waiting = snapshot.pending.length;
  void chrome.action.setBadgeText({ text: waiting > 0 ? String(waiting) : "" });
  if (pagesToo) void notifyPages();
}

const wallet = new Wallet({
  disk: area<DiskState>(chrome.storage.local, "wallet"),
  memory: area<MemoryState>(chrome.storage.session, "unlocked"),
  rpc,
  openApproval,
  releaseApproval,
  openSetup,
  changed,
  now: () => Date.now(),
});

// ---- Messages ---------------------------------------------------------------------------------

async function reply(work: () => Promise<unknown>): Promise<Reply> {
  try {
    return { ok: true, value: (await work()) ?? null };
  } catch (e) {
    if (e instanceof ProviderRpcError) return { ok: false, error: { code: e.code, message: e.message } };
    if (e instanceof KeyringError) return { ok: false, error: { code: ERR.internal, message: e.code } };
    return { ok: false, error: { code: ERR.internal, message: e instanceof Error && e.message ? e.message.slice(0, 200) : "Internal error" } };
  }
}

const isPage = (origin: string | undefined): origin is string => origin !== undefined && /^https?:\/\//.test(origin);

chrome.runtime.onMessage.addListener((message: UiMessage | PageMessage, sender, respond: (r: Reply) => void) => {
  if (sender.id !== chrome.runtime.id) return false;
  // The browser fills in the sender, so a page cannot claim another origin or pose as a screen.
  if (message?.to === "wallet" && sender.origin === SELF) {
    void reply(() => wallet.run(message.op, message.args as never)).then(respond);
    return true;
  }
  if (message?.to === "provider" && isPage(sender.origin) && sender.tab !== undefined && sender.frameId === 0) {
    const origin = sender.origin;
    void reply(() => wallet.request(origin, message.args)).then(respond);
    return true;
  }
  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== UI_PORT || port.sender?.id !== chrome.runtime.id || port.sender.origin !== SELF) return port.disconnect();
  screens.add(port);
  port.onDisconnect.addListener(() => screens.delete(port));
  // The beat itself resets the worker's idle timer; nothing needs to answer it.
  port.onMessage.addListener(() => undefined);
  void wallet.snapshot().then((s) => {
    if (screens.has(port)) port.postMessage(s);
  });
});

void chrome.action.setBadgeBackgroundColor({ color: "#C5F536" });
void chrome.alarms.create(LOCK_ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === LOCK_ALARM) void wallet.tick();
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === "install") void openSetup();
});
