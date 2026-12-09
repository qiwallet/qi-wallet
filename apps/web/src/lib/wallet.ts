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

const announced: Eip1193[] = [];

if (typeof window !== "undefined") {
  window.addEventListener("eip6963:announceProvider", (e) => {
    const detail = (e as CustomEvent<{ provider?: Eip1193 }>).detail;
    if (detail?.provider && !announced.includes(detail.provider)) announced.push(detail.provider);
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

export function provider(): Eip1193 | null {
  if (typeof window === "undefined") return null;
  return window.ethereum ?? announced[0] ?? null;
}

function need(): Eip1193 {
  const p = provider();
  if (!p) throw new Error("no_wallet");
  return p;
}

const toHexQty = (v: bigint): Hex => `0x${v.toString(16)}`;

export async function connect(): Promise<Hex> {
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
  const p = provider();
  if (!p?.on) return () => undefined;
  const handler = (...args: unknown[]): void => fn(((args[0] as string[] | undefined) ?? []).map((a) => a.toLowerCase() as Hex));
  p.on("accountsChanged", handler);
  return () => p.removeListener?.("accountsChanged", handler);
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
