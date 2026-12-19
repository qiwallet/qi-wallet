import { decodeFunctionResult, encodeFunctionData, erc20Abi, type Hex } from "viem";
import type { WalletBalances, WalletToken } from "../../../web/src/lib/api";
import { safeBig } from "../../../web/src/lib/format";
import { API_ORIGIN, MAINNET } from "../shared/config";
import { call } from "./client";

export type Asset = { address: string | null; symbol: string; name: string; decimals: number; balance: bigint; logo: string | null };

const ether = (balance: bigint): Asset => ({ address: null, symbol: "ETH", name: "Ether", decimals: 18, balance, logo: null });

const token = (t: WalletToken): Asset => ({
  address: t.address,
  symbol: t.symbol,
  name: t.name,
  decimals: t.decimals,
  balance: safeBig(t.balance),
  logo: t.logo ? `${API_ORIGIN}/api/launchpad/logo/${t.address}` : null,
});

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API_ORIGIN}${path}`, { credentials: "omit", signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return (await res.json()) as T;
}

/** ETH first, then tokens. The testnet has no token index, so it shows ETH only. */
export async function loadAssets(address: string, chainId: number): Promise<Asset[]> {
  if (chainId === MAINNET) {
    const b = await get<WalletBalances>(`/api/wallet/${address}/balances`);
    return [ether(safeBig(b.eth)), ...b.tokens.map(token)];
  }
  return [ether(safeBig((await call("request", { method: "eth_getBalance", params: [address, "latest"] })) as string))];
}

export async function ethPrice(): Promise<number | null> {
  return (await get<{ ethUsd: number | null }>("/api/price/eth")).ethUsd;
}

/** Symbol and decimals read from the token itself, for the amount on the signing screen. */
export async function tokenInfo(chainId: number, address: string): Promise<{ symbol: string; decimals: number }> {
  const read = async (data: string): Promise<Hex> => {
    const res = await fetch(`${API_ORIGIN}/api/rpc/${chainId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: address, data }, "latest"] }),
      credentials: "omit",
      signal: AbortSignal.timeout(20_000),
    });
    return ((await res.json()) as { result: Hex }).result;
  };
  const [symbol, decimals] = await Promise.all([
    read(encodeFunctionData({ abi: erc20Abi, functionName: "symbol" })),
    read(encodeFunctionData({ abi: erc20Abi, functionName: "decimals" })),
  ]);
  return {
    symbol: decodeFunctionResult({ abi: erc20Abi, functionName: "symbol", data: symbol }).replace(/[^\p{L}\p{N} .$\-]/gu, "").slice(0, 16) || "token",
    decimals: decodeFunctionResult({ abi: erc20Abi, functionName: "decimals", data: decimals }),
  };
}

/** What a full ETH send must leave behind: the fee cap of a plain transfer, with room for the estimate. */
export async function feeReserve(): Promise<bigint> {
  const price = safeBig((await call("request", { method: "eth_gasPrice" })) as string);
  return price * 4n * 60_000n;
}
