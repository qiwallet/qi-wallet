import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { limited } from "./routing";

/** Methods the wallet may send through the proxy: reads, and broadcasting an already signed transaction. */
export const RPC_PROXY_METHODS: ReadonlySet<string> = new Set([
  "eth_blockNumber",
  "eth_call",
  "eth_chainId",
  "eth_estimateGas",
  "eth_feeHistory",
  "eth_gasPrice",
  "eth_getBalance",
  "eth_getBlockByHash",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_getLogs",
  "eth_getStorageAt",
  "eth_getTransactionByHash",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_maxPriorityFeePerGas",
  "eth_sendRawTransaction",
  "net_version",
]);

/** Widest eth_getLogs block range a client may ask for. */
export const MAX_LOG_RANGE = 5_000n;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** How long an endpoint that failed or answered for the wrong chain is skipped. */
const BENCH_MS = 60_000;

export interface RpcProxyOptions {
  /** Upstream endpoints per chain id, tried in order. */
  upstreams: ReadonlyMap<number, readonly string[]>;
  /** Requests per minute per client. */
  rateLimit: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const Body = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.number(), z.string().max(64), z.null()]),
  method: z.string().max(64),
  params: z.array(z.unknown()).max(8).default([]),
});

type RpcId = z.infer<typeof Body>["id"];

const rpcError = (id: RpcId, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

const BLOCK = /^0x[0-9a-fA-F]{1,16}$/;

/** eth_getLogs only by block hash or by an explicit numeric range no wider than MAX_LOG_RANGE. */
function logsQueryAllowed(params: unknown[]): boolean {
  const q = params[0];
  if (typeof q !== "object" || q === null || Array.isArray(q)) return false;
  const filter = q as Record<string, unknown>;
  if (typeof filter.blockHash === "string") return filter.fromBlock === undefined && filter.toBlock === undefined;
  if (typeof filter.fromBlock !== "string" || typeof filter.toBlock !== "string") return false;
  if (!BLOCK.test(filter.fromBlock) || !BLOCK.test(filter.toBlock)) return false;
  const from = BigInt(filter.fromBlock);
  const to = BigInt(filter.toBlock);
  return to >= from && to - from <= MAX_LOG_RANGE;
}

/**
 * POST /api/rpc/:chainId: a narrow JSON-RPC proxy for the wallet, so browsers never talk to a public
 * RPC endpoint directly. One request per call (no batches), allowlisted methods only, each upstream's
 * chain id checked before first use, nothing from the body logged.
 */
export function registerRpcProxy(app: FastifyInstance, options: RpcProxyOptions): void {
  const fetcher = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8_000;
  const verified = new Set<string>();
  const benchedUntil = new Map<string, number>();

  const post = async (url: string, payload: unknown): Promise<{ id?: unknown; result?: unknown; error?: unknown }> => {
    const res = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`upstream status ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new Error("upstream answer too large");
    const json: unknown = JSON.parse(text);
    if (typeof json !== "object" || json === null || Array.isArray(json)) throw new Error("upstream answer is not an object");
    return json as { result?: unknown; error?: unknown };
  };

  const checkChain = async (url: string, chainId: number): Promise<boolean> => {
    if (verified.has(url)) return true;
    const answer = await post(url, { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] });
    const ok = typeof answer.result === "string" && /^0x[0-9a-fA-F]+$/.test(answer.result) && Number(BigInt(answer.result)) === chainId;
    if (ok) verified.add(url);
    return ok;
  };

  app.post("/api/rpc/:chainId", { ...limited(options.rateLimit), bodyLimit: 128 * 1024 }, async (request, reply) => {
    const chainId = Number((request.params as { chainId?: string }).chainId);
    const urls = Number.isSafeInteger(chainId) ? options.upstreams.get(chainId) : undefined;
    if (Array.isArray(request.body)) return reply.code(400).send(rpcError(null, -32600, "Batch requests are not supported"));
    const parsed = Body.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send(rpcError(null, -32600, "Invalid request"));
    const { id, method, params } = parsed.data;
    if (!urls || urls.length === 0) return reply.code(404).send(rpcError(id, -32601, "Unsupported chain"));
    if (!RPC_PROXY_METHODS.has(method)) return reply.send(rpcError(id, -32601, "Method not allowed"));
    if (method === "eth_chainId") return reply.send({ jsonrpc: "2.0", id, result: `0x${chainId.toString(16)}` });
    if (method === "net_version") return reply.send({ jsonrpc: "2.0", id, result: String(chainId) });
    if (method === "eth_getLogs" && !logsQueryAllowed(params)) return reply.send(rpcError(id, -32602, "eth_getLogs needs a block hash or a numeric range of at most 5000 blocks"));

    const now = Date.now();
    const usable = urls.filter((u) => (benchedUntil.get(u) ?? 0) <= now);
    for (const url of usable.length > 0 ? usable : urls) {
      try {
        if (!(await checkChain(url, chainId))) {
          benchedUntil.set(url, Date.now() + BENCH_MS);
          continue;
        }
        const answer = await post(url, { jsonrpc: "2.0", id: 1, method, params });
        if (!("result" in answer) && !("error" in answer)) throw new Error("upstream answer without result");
        return reply.send("error" in answer && answer.error !== undefined ? { jsonrpc: "2.0", id, error: answer.error } : { jsonrpc: "2.0", id, result: answer.result ?? null });
      } catch {
        verified.delete(url);
        benchedUntil.set(url, Date.now() + BENCH_MS);
        // A signed transaction may already have reached the first endpoint; sending it again elsewhere
        // is harmless (same hash, same nonce), so the fallback stays on for broadcasts too.
      }
    }
    return reply.code(502).send(rpcError(id, -32603, "No RPC endpoint is available"));
  });
}
