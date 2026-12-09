import { createPublicClient, defineChain, fallback, http, type PublicClient } from "viem";
import type { ChainConfig } from "../chains";

export interface ClientOptions {
  timeoutMs?: number;
  retryCount?: number;
}

/**
 * viem client for a configured chain, with Multicall3 wired in and JSON-RPC batching on. Several
 * URLs are tried in order: a timeout or transport error moves to the next one, a revert does not.
 */
export function createChainClient(chain: ChainConfig, rpcUrl: string | readonly string[], options: ClientOptions = {}): PublicClient {
  const urls = typeof rpcUrl === "string" ? [rpcUrl] : [...rpcUrl];
  if (urls.length === 0) throw new Error("createChainClient needs at least one RPC URL");
  const definition = defineChain({
    id: chain.chainId,
    name: chain.name,
    nativeCurrency: { name: "Ether", symbol: chain.nativeSymbol, decimals: 18 },
    rpcUrls: { default: { http: urls } },
    contracts: { multicall3: { address: chain.multicall3 } },
  });
  const one = (url: string) => http(url, { timeout: options.timeoutMs ?? 5000, retryCount: options.retryCount ?? 1, batch: { wait: 5 } });
  return createPublicClient({
    chain: definition,
    transport: urls.length === 1 ? one(urls[0]!) : fallback(urls.map(one), { rank: false, retryCount: 0 }),
  }) as PublicClient;
}
