import { getAddress, type Address, type Hex } from "viem";
import { fetchJson, jsonRpc, SourceError } from "./http";

export interface LogFilter {
  address?: Address;
  /** Positional topics; null leaves that position unfiltered. */
  topics: (Hex | null)[];
  fromBlock?: bigint;
  /** Last block to read; the chain head when absent or beyond it. */
  toBlock?: bigint;
}

export interface RawLog {
  address: Address;
  topics: Hex[];
  data: Hex;
  blockNumber: bigint;
  transactionHash: Hex;
  logIndex: number;
}

export interface LogsResult {
  /** `partial` when a result cap or request budget cut the history short. */
  status: "ok" | "partial";
  logs: RawLog[];
}

export interface LogsQueryOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface LogsSource {
  readonly kind: "archive_rpc" | "explorer";
  getLogs(filter: LogFilter, options?: LogsQueryOptions): Promise<LogsResult>;
}

interface RpcLog {
  address: string;
  topics: (string | null)[];
  data: string;
  blockNumber: string;
  transactionHash: string;
  logIndex: string;
}

function toRawLog(log: RpcLog): RawLog {
  return {
    address: getAddress(log.address),
    topics: log.topics.filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase() as Hex),
    data: (log.data || "0x") as Hex,
    blockNumber: BigInt(log.blockNumber),
    transactionHash: log.transactionHash as Hex,
    logIndex: log.logIndex === "0x" || log.logIndex === "" ? 0 : Number(BigInt(log.logIndex)),
  };
}

function isRpcLogArray(value: unknown): value is RpcLog[] {
  return Array.isArray(value) && value.every((l) => typeof l === "object" && l !== null && "topics" in l && "blockNumber" in l);
}

const RATE_LIMIT_BACKOFF_MS = [300, 900] as const;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new SourceError("timeout", "timeout"));
    });
  });
}

export interface ArchiveRpcOptions {
  url: string;
  /** Largest block span one eth_getLogs may cover; undefined means the provider takes the full range. */
  maxRange?: bigint;
  /** Upper bound on eth_getLogs requests per query, including splits after a result-cap refusal. */
  maxRequests?: number;
  concurrency?: number;
}

/** eth_getLogs against an archive RPC, split into windows and bisected when the provider refuses. */
export function archiveRpcLogs(options: ArchiveRpcOptions): LogsSource {
  const maxRequests = options.maxRequests ?? 48;
  const concurrency = options.concurrency ?? 4;
  return {
    kind: "archive_rpc",
    async getLogs(filter, query = {}) {
      const timeoutMs = query.timeoutMs ?? 8000;
      const head = BigInt((await jsonRpc(options.url, "eth_blockNumber", [], timeoutMs, query.signal)) as string);
      const start = filter.fromBlock ?? 0n;
      const end = filter.toBlock !== undefined && filter.toBlock < head ? filter.toBlock : head;
      const windows: [bigint, bigint][] = [];
      if (options.maxRange === undefined) {
        windows.push([start, end]);
      } else {
        for (let from = start; from <= end; from += options.maxRange) {
          const to = from + options.maxRange - 1n;
          windows.push([from, to > end ? end : to]);
        }
      }

      let requests = 0;
      let partial = false;
      const logs: RawLog[] = [];

      const fetchWindow = async (from: bigint, to: bigint, attempt = 0): Promise<void> => {
        if (requests >= maxRequests) {
          partial = true;
          return;
        }
        requests += 1;
        try {
          const result = await jsonRpc(
            options.url,
            "eth_getLogs",
            [
              {
                ...(filter.address ? { address: filter.address } : {}),
                topics: filter.topics,
                fromBlock: `0x${from.toString(16)}`,
                toBlock: `0x${to.toString(16)}`,
              },
            ],
            timeoutMs,
            query.signal,
          );
          if (!isRpcLogArray(result)) throw new SourceError("parse", "logs");
          logs.push(...result.map(toRawLog));
        } catch (error) {
          const backoff = RATE_LIMIT_BACKOFF_MS[attempt];
          if (error instanceof SourceError && error.kind === "rate" && backoff !== undefined) {
            await sleep(backoff, query.signal);
            await fetchWindow(from, to, attempt + 1);
            return;
          }
          if (error instanceof SourceError && error.kind === "range" && to > from) {
            const mid = from + (to - from) / 2n;
            await fetchWindow(from, mid);
            await fetchWindow(mid + 1n, to);
            return;
          }
          throw error;
        }
      };

      const queue = [...windows];
      const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) await fetchWindow(next[0], next[1]);
      });
      await Promise.all(workers);
      logs.sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
      return { status: partial ? "partial" : "ok", logs };
    },
  };
}

export interface ExplorerLogsOptions {
  baseUrl: string;
  /** Sent as the `apikey` query parameter; never logged. */
  apiKey?: string;
  /** Pages of up to `pageSize` logs; the explorer API returns the oldest logs first. */
  maxPages?: number;
  pageSize?: number;
}

interface ExplorerLogsResponse {
  message?: string;
  status?: string;
  result?: unknown;
}

/** Etherscan-compatible `module=logs&action=getLogs` on an explorer API. */
export function explorerLogs(options: ExplorerLogsOptions): LogsSource {
  const maxPages = options.maxPages ?? 5;
  const pageSize = options.pageSize ?? 1000;
  const base = options.baseUrl.replace(/\/+$/, "");
  return {
    kind: "explorer",
    async getLogs(filter, query = {}) {
      const timeoutMs = query.timeoutMs ?? 8000;
      const present = filter.topics.map((t, i) => [t, i] as const).filter((e): e is readonly [Hex, number] => e[0] !== null);
      const logs: RawLog[] = [];
      const seen = new Set<string>();
      let from = filter.fromBlock ?? 0n;
      for (let page = 0; page < maxPages; page += 1) {
        const params = new URLSearchParams({ module: "logs", action: "getLogs", fromBlock: from.toString(), toBlock: filter.toBlock?.toString() ?? "latest" });
        if (options.apiKey) params.set("apikey", options.apiKey);
        if (filter.address) params.set("address", filter.address);
        for (const [topic, i] of present) params.set(`topic${i}`, topic);
        for (let a = 0; a < present.length; a += 1) {
          for (let b = a + 1; b < present.length; b += 1) params.set(`topic${present[a]![1]}_${present[b]![1]}_opr`, "and");
        }
        const url = `${base}/api?${params.toString()}`;
        const body = (await fetchJson(url, { method: "GET" }, timeoutMs, query.signal).catch(async (error: unknown) => {
          if (!(error instanceof SourceError) || error.kind !== "rate") throw error;
          await sleep(RATE_LIMIT_BACKOFF_MS[0], query.signal);
          return fetchJson(url, { method: "GET" }, timeoutMs, query.signal);
        })) as ExplorerLogsResponse;
        const result = body.result;
        if (!Array.isArray(result)) {
          if (typeof body.message === "string" && /no (records|logs) found/i.test(body.message)) return { status: "ok", logs };
          throw new SourceError("parse", "explorer logs");
        }
        if (!isRpcLogArray(result)) throw new SourceError("parse", "explorer logs");
        let fresh = 0;
        for (const raw of result) {
          const log = toRawLog(raw);
          const key = `${log.transactionHash}:${log.logIndex}`;
          if (seen.has(key)) continue;
          seen.add(key);
          logs.push(log);
          fresh += 1;
        }
        if (result.length < pageSize) return { status: "ok", logs };
        const last = logs[logs.length - 1];
        if (!last || fresh === 0) return { status: "partial", logs };
        from = last.blockNumber;
      }
      return { status: "partial", logs };
    },
  };
}
