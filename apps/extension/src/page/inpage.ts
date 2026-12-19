import icon from "../../public/icons/icon-96.png?inline";
import { PAGE_CHANGED, PAGE_REQUEST, PAGE_RESPONSE, type Reply, type RpcArgs } from "../shared/protocol";

type Listener = (...args: unknown[]) => void;
type Waiting = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
    this.name = "ProviderRpcError";
  }
}

const waiting = new Map<string, Waiting>();
const listeners = new Map<string, Set<Listener>>();
let seen: { accounts: string; chainId: string } | null = null;

const emit = (event: string, ...args: unknown[]): void => {
  for (const fn of [...(listeners.get(event) ?? [])]) {
    try {
      fn(...args);
    } catch (e) {
      // A page's own listener must not break the others.
      setTimeout(() => {
        throw e;
      });
    }
  }
};

function send(args: RpcArgs): Promise<unknown> {
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    try {
      window.postMessage({ tag: PAGE_REQUEST, id, args: { method: args.method, params: args.params } }, window.location.origin);
    } catch {
      waiting.delete(id);
      reject(new RpcError(-32602, "Invalid params"));
    }
  });
}

/** Asks for accounts and network again and reports what differs from the last reading. */
async function refresh(): Promise<void> {
  const [accounts, chainId] = (await Promise.all([send({ method: "eth_accounts" }), send({ method: "eth_chainId" })])) as [string[], string];
  const next = { accounts: JSON.stringify(accounts), chainId };
  const last = seen;
  seen = next;
  if (!last) return;
  if (last.chainId !== next.chainId) emit("chainChanged", chainId);
  if (last.accounts !== next.accounts) emit("accountsChanged", accounts);
}

const provider = Object.freeze({
  isQiWallet: true,
  async request(args: RpcArgs): Promise<unknown> {
    if (typeof args !== "object" || args === null || typeof args.method !== "string") throw new RpcError(-32602, "Invalid request");
    if (!seen) {
      seen = { accounts: "[]", chainId: "" };
      await refresh().catch(() => undefined);
    }
    return send(args);
  },
  on(event: string, fn: Listener): unknown {
    const set = listeners.get(event) ?? new Set<Listener>();
    listeners.set(event, set.add(fn));
    return provider;
  },
  removeListener(event: string, fn: Listener): unknown {
    listeners.get(event)?.delete(fn);
    return provider;
  },
});

window.addEventListener("message", (event: MessageEvent<{ tag?: unknown; id?: unknown; reply?: Reply }>) => {
  if (event.source !== window) return;
  const { tag, id, reply } = event.data ?? {};
  if (tag === PAGE_CHANGED) {
    // Pages that never talked to the wallet are left alone.
    if (seen) refresh().catch(() => undefined);
    return;
  }
  if (tag !== PAGE_RESPONSE || typeof id !== "string" || !reply) return;
  const w = waiting.get(id);
  if (!w) return;
  waiting.delete(id);
  if (reply.ok) w.resolve(reply.value);
  else w.reject(new RpcError(reply.error.code, reply.error.message));
});

// EIP-6963: every wallet announces itself and the page picks one.
const info = Object.freeze({ uuid: crypto.randomUUID(), name: "Qi Wallet", icon, rdns: "tech.qiwallet" });
const announce = (): void => {
  window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
};
window.addEventListener("eip6963:requestProvider", announce);
announce();

// Older pages read window.ethereum. It is set only when no other wallet has it.
if (!("ethereum" in window)) {
  Object.defineProperty(window, "ethereum", { value: provider, configurable: true, writable: true });
  window.dispatchEvent(new Event("ethereum#initialized"));
}
