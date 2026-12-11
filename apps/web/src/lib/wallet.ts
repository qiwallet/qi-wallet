import { store } from "./store";

export type Hex = `0x${string}`;

type RequestArgs = { method: string; params?: unknown[] | Record<string, unknown> };
export type Eip1193 = {
  request: (args: RequestArgs) => Promise<unknown>;
  on?: (event: string, fn: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, fn: (...args: unknown[]) => void) => void;
};

declare global {
  interface Window {
    ethereum?: Eip1193;
  }
}

export const CHAIN = {
  id: 4663,
  hex: "0x1237",
  name: "Robinhood Chain",
  rpc: "https://rpc.mainnet.chain.robinhood.com",
  explorer: "https://robinhoodchain.blockscout.com",
} as const;

export const ORIGINS = [
  { id: 1, name: "Ethereum", explorer: "https://eth.blockscout.com" },
  { id: 42161, name: "Arbitrum", explorer: "https://arbitrum.blockscout.com" },
  { id: 8453, name: "Base", explorer: "https://base.blockscout.com" },
  { id: 10, name: "Optimism", explorer: "https://optimism.blockscout.com" },
] as const;

export type OriginId = (typeof ORIGINS)[number]["id"];

/** A wallet that announced itself in this browser (EIP-6963). */
export type DetectedWallet = { id: string; name: string; provider: Eip1193 };

/** Wallets announced in this browser, in the order they answered. */
export const detectedWallets = store<DetectedWallet[]>([]);

const CHOSEN_KEY = "qi-wallet-choice";

function readChoice(): string | null {
  try {
    return localStorage.getItem(CHOSEN_KEY);
  } catch {
    return null;
  }
}

let chosen: string | null = typeof window === "undefined" ? null : readChoice();

const accountListeners = new Set<(accounts: Hex[]) => void>();
let attached: Eip1193 | null = null;

const relayAccounts = (...args: unknown[]): void => {
  const list = ((args[0] as string[] | undefined) ?? []).map((a) => a.toLowerCase() as Hex);
  for (const fn of accountListeners) fn(list);
};

/** Keeps one accountsChanged listener on whichever wallet is current. */
function attachAccounts(): void {
  const p = accountListeners.size > 0 ? provider() : null;
  if (p === attached) return;
  attached?.removeListener?.("accountsChanged", relayAccounts);
  attached = p;
  p?.on?.("accountsChanged", relayAccounts);
}

if (typeof window !== "undefined") {
  window.addEventListener("eip6963:announceProvider", (e) => {
    const detail = (e as CustomEvent<{ provider?: Eip1193; info?: { rdns?: unknown; uuid?: unknown; name?: unknown } }>).detail;
    const p = detail?.provider;
    if (!p || detectedWallets.get().some((w) => w.provider === p)) return;
    const rawName = typeof detail.info?.name === "string" ? detail.info.name.replace(/[^\p{L}\p{N} .\-]/gu, "").trim().slice(0, 32) : "";
    const id = typeof detail.info?.rdns === "string" && detail.info.rdns ? detail.info.rdns : typeof detail.info?.uuid === "string" ? detail.info.uuid : `wallet-${detectedWallets.get().length}`;
    detectedWallets.set([...detectedWallets.get(), { id, name: rawName || "Browser wallet", provider: p }]);
    attachAccounts();
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

/** The wallet built into the app, registered by lib/localwallet so this module has no import cycle. */
let local: { id: string; provider: Eip1193; available: () => boolean } | null = null;

export function registerLocalWallet(id: string, p: Eip1193, available: () => boolean): void {
  local = { id, provider: p, available };
  attachAccounts();
}

export const isLocalChosen = (): boolean => local !== null && chosen === local.id && local.available();

export function provider(): Eip1193 | null {
  if (typeof window === "undefined") return null;
  if (isLocalChosen()) return local!.provider;
  const list = detectedWallets.get();
  const outside = list.find((w) => w.id === chosen)?.provider ?? window.ethereum ?? list[0]?.provider ?? null;
  return outside ?? (local?.available() ? local.provider : null);
}

/** Id of the wallet requests go to, or null when there is none. */
export function activeWalletId(): string | null {
  if (isLocalChosen()) return local!.id;
  const list = detectedWallets.get();
  const hit = list.find((w) => w.id === chosen);
  if (hit) return hit.id;
  if (window.ethereum) return list.find((w) => w.provider === window.ethereum)?.id ?? "injected";
  return list[0]?.id ?? (local?.available() ? local.id : null);
}

/** Makes the given announced wallet the one every later request goes to. */
export function chooseWallet(id: string | null): void {
  chosen = id;
  try {
    if (id) localStorage.setItem(CHOSEN_KEY, id);
    else localStorage.removeItem(CHOSEN_KEY);
  } catch {
    // Private mode: the choice lasts for this page only.
  }
  attachAccounts();
}

function need(): Eip1193 {
  const p = provider();
  if (!p) throw new Error("no_wallet");
  return p;
}

const toHexQty = (v: bigint): Hex => `0x${v.toString(16)}`;

export async function connect(walletId?: string): Promise<Hex> {
  if (walletId !== undefined) chooseWallet(walletId);
  const p = need();
  const accounts = (await p.request({ method: "eth_requestAccounts" })) as string[];
  const first = accounts[0];
  if (!first) throw new Error("no_account");
  await switchChain(CHAIN.id);
  return first.toLowerCase() as Hex;
}

export async function connectedAccounts(): Promise<Hex[]> {
  const p = provider();
  if (!p) return [];
  try {
    const list = (await p.request({ method: "eth_accounts" })) as string[];
    return list.map((a) => a.toLowerCase() as Hex);
  } catch {
    return [];
  }
}

export async function revoke(): Promise<void> {
  const p = provider();
  if (!p) return;
  await p.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }).catch(() => undefined);
}

export function onAccountsChanged(fn: (accounts: Hex[]) => void): () => void {
  accountListeners.add(fn);
  attachAccounts();
  return () => {
    accountListeners.delete(fn);
    attachAccounts();
  };
}

async function currentChainId(): Promise<number> {
  return Number.parseInt((await need().request({ method: "eth_chainId" })) as string, 16);
}

export async function switchChain(chainId: number): Promise<void> {
  const p = need();
  if ((await currentChainId()) === chainId) return;
  const hex = toHexQty(BigInt(chainId));
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (e) {
    if (chainId !== CHAIN.id || walletErrorCode(e) === 4001) throw e;
    await p.request({
      method: "wallet_addEthereumChain",
      params: [{
        chainId: CHAIN.hex,
        chainName: CHAIN.name,
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: [CHAIN.rpc],
        blockExplorerUrls: [CHAIN.explorer],
      }],
    });
  }
}

export async function call(to: Hex, data: Hex, from?: Hex, value: bigint = 0n): Promise<Hex> {
  const tx: Record<string, string> = { to, data };
  if (from) tx.from = from;
  if (value > 0n) tx.value = toHexQty(value);
  return (await need().request({ method: "eth_call", params: [tx, "latest"] })) as Hex;
}

export async function sendTx(tx: { from: Hex; to: Hex; data?: Hex; value?: bigint; chainId?: number }): Promise<Hex> {
  const p = need();
  await switchChain(tx.chainId ?? CHAIN.id);
  return (await p.request({
    method: "eth_sendTransaction",
    params: [{ from: tx.from, to: tx.to, data: tx.data ?? "0x", value: toHexQty(tx.value ?? 0n) }],
  })) as Hex;
}

export async function personalSign(account: Hex, message: string): Promise<Hex> {
  const bytes = new TextEncoder().encode(message);
  const hex = `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
  return (await need().request({ method: "personal_sign", params: [hex, account] })) as Hex;
}

export async function waitReceipt(hash: Hex, timeoutMs = 180_000): Promise<{ status: Hex; blockNumber: Hex } | null> {
  const p = need();
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const r = (await p.request({ method: "eth_getTransactionReceipt", params: [hash] }).catch(() => null)) as { status: Hex; blockNumber: Hex } | null;
    if (r) return r;
    await new Promise((res) => setTimeout(res, 1200));
  }
  return null;
}

function walletErrorCode(e: unknown): number | null {
  if (typeof e === "object" && e !== null && "code" in e && typeof (e as { code: unknown }).code === "number") return (e as { code: number }).code;
  return null;
}

export function walletError(e: unknown): string {
  if (e instanceof Error && e.message === "no_wallet") return "No wallet in this browser";
  const code = walletErrorCode(e);
  if (code === 4001) return "Rejected in wallet";
  if (code === -32002) return "Open your wallet to continue";
  if (code === 4902) return "Add this network in your wallet";
  const text = e instanceof Error ? e.message.toLowerCase() : "";
  if (text.includes("insufficient")) return "Insufficient balance";
  if (text.includes("revert")) return "The transaction would fail";
  return "Wallet error. Try again.";
}

export const txUrl = (hash: string): string => `${CHAIN.explorer}/tx/${hash}`;
export const addressUrl = (address: string): string => `${CHAIN.explorer}/address/${address}`;
export const originTxUrl = (chainId: number, hash: string): string =>
  `${ORIGINS.find((o) => o.id === chainId)?.explorer ?? CHAIN.explorer}/tx/${hash}`;
