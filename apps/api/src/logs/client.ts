import { getAddress, type Address, type Hex } from "viem";
import { AdaptiveChunk, nextWindow, type Direction } from "./chunk";

export interface LogQuery {
  /** One emitter, or several (any of them). */
  address: Address | Address[];
  /** Positional topics; an array means any of them, null leaves the position open. */
  topics: (Hex | Hex[] | null)[];
}

export interface ChainLog {
  address: Address;
  topics: Hex[];
  data: Hex;
  blockNumber: bigint;
  blockTimestamp: number | null;
  transactionHash: Hex;
  logIndex: number;
}

export interface LogsClientOptions {
  urls: string[];
  timeoutMs?: number;
  minSpan?: bigint;
  maxSpan?: bigint;
  now?: () => number;
}

/**
 * unreachable: the endpoint did not answer JSON-RPC (network, TLS, HTTP error without an RPC body).
 * refused: the endpoint answered with an RPC error or timed out, usually a range or result limit.
 * rate: the endpoint asked to slow down.
 */
export type LogsFailure = "unreachable" | "refused" | "rate";

/** Error from a logs endpoint; the message never carries the endpoint URL. */
export class LogsRpcError extends Error {
  override readonly name = "LogsRpcError";
  constructor(readonly reason: LogsFailure) {
    super(reason);
  }
}

const ROTATE_AFTER_FAILURES_AT_MIN = 3;
const RETURN_TO_PRIMARY_MS = 5 * 60_000;
const RATE_LIMITED = /rate limit|too many requests|request limit/i;

interface RpcLog {
  address?: unknown;
  topics?: unknown;
  data?: unknown;
  blockNumber?: unknown;
  blockTimestamp?: unknown;
  transactionHash?: unknown;
  logIndex?: unknown;
}

const isQuantity = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-f]+$/i.test(v);

function parseLog(raw: RpcLog): ChainLog {
  if (typeof raw.address !== "string" || !Array.isArray(raw.topics) || !isQuantity(raw.blockNumber) || typeof raw.transactionHash !== "string") {
    throw new LogsRpcError("refused");
  }
  return {
    address: getAddress(raw.address.toLowerCase()),
    topics: raw.topics.filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase() as Hex),
    data: (typeof raw.data === "string" && raw.data.startsWith("0x") ? raw.data : "0x") as Hex,
    blockNumber: BigInt(raw.blockNumber),
    // Some providers answer 0x0 for an unknown block time; treat it as unknown.
    blockTimestamp: isQuantity(raw.blockTimestamp) && BigInt(raw.blockTimestamp) > 0n ? Number(BigInt(raw.blockTimestamp)) : null,
    transactionHash: raw.transactionHash as Hex,
    logIndex: isQuantity(raw.logIndex) ? Number(BigInt(raw.logIndex)) : 0,
  };
}

const toQuantity = (n: bigint): Hex => `0x${n.toString(16)}`;

let requestId = 0;

/** Reads the JSON-RPC body whatever the HTTP status: some providers send range refusals as HTTP 400. */
async function rpcCall(url: string, method: string, params: unknown[], timeoutMs: number): Promise<unknown> {
  requestId += 1;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new LogsRpcError(error instanceof Error && error.name === "TimeoutError" ? "refused" : "unreachable");
  }
  if (response.status === 429) throw new LogsRpcError("rate");
  const body = (await response.json().catch(() => null)) as { result?: unknown; error?: { message?: unknown } } | null;
  if (body?.error) throw new LogsRpcError(typeof body.error.message === "string" && RATE_LIMITED.test(body.error.message) ? "rate" : "refused");
  if (!response.ok || !body || !("result" in body)) throw new LogsRpcError("unreachable");
  return body.result;
}

/**
 * eth_getLogs over a list of endpoints with an adaptive span per endpoint. An unreachable endpoint,
 * or repeated refusals at the smallest span, moves to the next endpoint; after a while the first
 * endpoint is tried again. Errors are rethrown so callers can back off.
 */
export class LogsClient {
  private index = 0;
  private failuresAtMin = 0;
  private rotatedAt = 0;
  private readonly chunks: AdaptiveChunk[];
  private readonly timeoutMs: number;
  private readonly now: () => number;

  constructor(private readonly options: LogsClientOptions) {
    if (options.urls.length === 0) throw new Error("no logs endpoints");
    const min = options.minSpan ?? 100n;
    const max = options.maxSpan ?? 200_000n;
    this.chunks = options.urls.map(() => new AdaptiveChunk(min, max));
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.now = options.now ?? Date.now;
  }

  async head(): Promise<bigint> {
    this.preferPrimary();
    try {
      const result = await rpcCall(this.options.urls[this.index]!, "eth_blockNumber", [], this.timeoutMs);
      if (!isQuantity(result)) throw new LogsRpcError("unreachable");
      return BigInt(result);
    } catch (error) {
      if (error instanceof LogsRpcError && error.reason === "unreachable") this.rotate();
      throw error;
    }
  }

  /** One request covering the next window from `cursor` toward `bound` (both inclusive). */
  async step(query: LogQuery, cursor: bigint, bound: bigint, direction: Direction): Promise<{ from: bigint; to: bigint; logs: ChainLog[] }> {
    this.preferPrimary();
    const url = this.options.urls[this.index]!;
    const chunk = this.chunks[this.index]!;
    const [from, to] = nextWindow(direction, cursor, bound, chunk.current);
    try {
      const result = await rpcCall(url, "eth_getLogs", [{ address: query.address, topics: query.topics, fromBlock: toQuantity(from), toBlock: toQuantity(to) }], this.timeoutMs);
      if (!Array.isArray(result)) throw new LogsRpcError("refused");
      const logs = result.map((raw) => parseLog(raw as RpcLog));
      chunk.success();
      this.failuresAtMin = 0;
      return { from, to, logs };
    } catch (error) {
      const reason = error instanceof LogsRpcError ? error.reason : "refused";
      if (reason === "unreachable") {
        this.rotate();
      } else if (reason === "refused") {
        if (chunk.atMinimum() && (this.failuresAtMin += 1) >= ROTATE_AFTER_FAILURES_AT_MIN) this.rotate();
        chunk.failure(to - from + 1n);
      }
      throw error;
    }
  }

  /** Every log in [from, to], within a request budget; for short ranges. */
  async range(query: LogQuery, from: bigint, to: bigint, maxRequests = 12): Promise<ChainLog[]> {
    const logs: ChainLog[] = [];
    let cursor = from;
    for (let i = 0; i < maxRequests && cursor <= to; i += 1) {
      const step = await this.step(query, cursor, to, "forward");
      logs.push(...step.logs);
      cursor = step.to + 1n;
    }
    if (cursor <= to) throw new LogsRpcError("refused");
    return logs;
  }

  private rotate(): void {
    if (this.options.urls.length < 2) return;
    this.index = (this.index + 1) % this.options.urls.length;
    this.failuresAtMin = 0;
    this.rotatedAt = this.now();
  }

  private preferPrimary(): void {
    if (this.index !== 0 && this.now() - this.rotatedAt > RETURN_TO_PRIMARY_MS) {
      this.index = 0;
      this.failuresAtMin = 0;
    }
  }
}
