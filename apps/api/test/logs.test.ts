import { afterEach, describe, expect, it, vi } from "vitest";
import { AdaptiveChunk, nextWindow } from "../src/logs/chunk";
import { LogsClient } from "../src/logs/client";

describe("adaptive chunk", () => {
  it("halves on errors down to the minimum", () => {
    const chunk = new AdaptiveChunk(100n, 200_000n);
    const sizes: bigint[] = [chunk.current];
    while (!chunk.atMinimum()) {
      chunk.failure();
      sizes.push(chunk.current);
    }
    expect(sizes).toEqual([200_000n, 100_000n, 50_000n, 25_000n, 12_500n, 6_250n, 3_125n, 1_562n, 781n, 390n, 195n, 100n]);
    chunk.failure();
    expect(chunk.current).toBe(100n);
  });

  it("grows after a run of successes and converges below a hard provider limit", () => {
    const limit = 101n;
    const chunk = new AdaptiveChunk(100n, 200_000n);
    let failures = 0;
    for (let i = 0; i < 400; i += 1) {
      if (chunk.current > limit) {
        chunk.failure();
        failures += 1;
      } else {
        chunk.success();
      }
    }
    expect(chunk.current).toBeLessThanOrEqual(limit);
    expect(chunk.current).toBeGreaterThanOrEqual(100n);
    // 11 halvings from the start, then a short binary search between 100 and 195.
    expect(failures).toBeLessThan(20);
  });

  it("doubles freely while nothing has failed, up to the maximum", () => {
    const chunk = new AdaptiveChunk(100n, 1_000n, 100n);
    for (let i = 0; i < 30; i += 1) chunk.success();
    expect(chunk.current).toBe(1_000n);
  });

  it("forgets the failing span after a long run of successes", () => {
    const chunk = new AdaptiveChunk(100n, 1_600n, 1_600n, 1, 10);
    chunk.failure();
    for (let i = 0; i < 9; i += 1) chunk.success();
    expect(chunk.current).toBeLessThan(1_600n);
    for (let i = 0; i < 10; i += 1) chunk.success();
    expect(chunk.current).toBe(1_600n);
  });

  it("halves from a clipped window rather than the nominal size", () => {
    const chunk = new AdaptiveChunk(100n, 200_000n);
    chunk.failure(400n);
    expect(chunk.current).toBe(200n);
    chunk.failure(150n);
    expect(chunk.current).toBe(100n);
  });

  it("builds inclusive windows in both directions", () => {
    expect(nextWindow("forward", 10n, 1_000n, 100n)).toEqual([10n, 109n]);
    expect(nextWindow("forward", 950n, 1_000n, 100n)).toEqual([950n, 1_000n]);
    expect(nextWindow("backward", 1_000n, 0n, 100n)).toEqual([901n, 1_000n]);
    expect(nextWindow("backward", 50n, 10n, 100n)).toEqual([10n, 50n]);
  });
});

interface RpcCall {
  url: string;
  method: string;
  params: { fromBlock?: string; toBlock?: string }[];
}

function stubRpc(handler: (call: RpcCall) => unknown): RpcCall[] {
  const calls: RpcCall[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { id: number; method: string; params: RpcCall["params"] };
    const call = { url, method: body.method, params: body.params };
    calls.push(call);
    const result = handler(call);
    if (result instanceof Error) throw new TypeError("fetch failed");
    const { status = 200, ...rest } = result as { status?: number };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...rest }), { status });
  });
  return calls;
}

const span = (c: RpcCall) => BigInt(c.params[0]!.toBlock!) - BigInt(c.params[0]!.fromBlock!) + 1n;

describe("logs client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shrinks the span after a range refusal and moves on from an unreachable endpoint", async () => {
    const calls = stubRpc((call) => {
      if (call.url.includes("blocked")) return new Error("network");
      if (call.method === "eth_blockNumber") return { result: "0x3e8" };
      // This provider sends its range refusal as HTTP 400 with a JSON-RPC error body.
      if (span(call) > 101n) return { status: 400, error: { code: 35, message: "ranges over 100 blocks are not supported" } };
      return { result: [] };
    });
    const client = new LogsClient({ urls: ["https://blocked.example", "https://limited.example"] });
    await expect(client.head()).rejects.toThrow();
    expect(await client.head()).toBe(1000n);
    const query = { address: "0x134216dE473810945cD63d6c874e7a5c42E64ced" as const, topics: [] };
    let cursor = 100_000n;
    let ok = 0;
    for (let i = 0; i < 20 && ok < 3; i += 1) {
      try {
        const step = await client.step(query, cursor, 0n, "backward");
        expect(step.to).toBe(cursor);
        cursor = step.from - 1n;
        ok += 1;
      } catch {
        // refused ranges shrink the span; the next attempt covers fewer blocks
      }
    }
    expect(ok).toBe(3);
    const used = calls.filter((c) => c.method === "eth_getLogs" && c.url.includes("limited"));
    expect(span(used[used.length - 1]!)).toBeLessThanOrEqual(101n);
    expect(calls.some((c) => c.url.includes("blocked") && c.method === "eth_getLogs")).toBe(false);
  });

  it("halves from the window that failed when the tail is short, and rotates only on non-RPC failures", async () => {
    let head = 400n;
    const calls = stubRpc((call) => {
      if (call.url.includes("down")) return { status: 503 };
      if (call.method === "eth_blockNumber") return { result: `0x${head.toString(16)}` };
      return span(call) > 101n ? { status: 400, error: { code: 35, message: "too wide" } } : { result: [] };
    });
    const client = new LogsClient({ urls: ["https://limited.example", "https://down.example"] });
    const query = { address: "0x134216dE473810945cD63d6c874e7a5c42E64ced" as const, topics: [] };
    const attempt = () => client.step(query, 1n, head, "forward").then(() => "ok", (e: Error) => e.message);
    expect([await attempt(), await attempt(), await attempt()]).toEqual(["refused", "refused", "ok"]);
    expect(calls.filter((c) => c.method === "eth_getLogs").map(span)).toEqual([400n, 200n, 100n]);
    expect(calls.every((c) => c.url.includes("limited"))).toBe(true);
    head = 500n;
    stubRpc(() => ({ status: 503 }));
    expect(await attempt()).toBe("unreachable");
    stubRpc((call) => (call.url.includes("down") ? { result: [] } : { status: 503 }));
    expect(await attempt()).toBe("ok");
  });

  it("reads a short range forward and parses log fields", async () => {
    stubRpc((call) => ({
      result:
        call.params[0]!.fromBlock === "0xa"
          ? [
              {
                address: "0x134216de473810945cd63d6c874e7a5c42e64ced",
                topics: ["0xAB"],
                data: "0x",
                blockNumber: "0xb",
                blockTimestamp: "0x6b18e43d",
                transactionHash: `0x${"1".repeat(64)}`,
                logIndex: "0x13",
              },
            ]
          : [],
    }));
    const client = new LogsClient({ urls: ["https://one.example"], minSpan: 5n, maxSpan: 5n });
    const logs = await client.range({ address: "0x134216dE473810945cD63d6c874e7a5c42E64ced", topics: [null] }, 10n, 24n);
    expect(logs).toEqual([
      {
        address: "0x134216dE473810945cD63d6c874e7a5c42E64ced",
        topics: ["0xab"],
        data: "0x",
        blockNumber: 11n,
        blockTimestamp: 0x6b18e43d,
        transactionHash: `0x${"1".repeat(64)}`,
        logIndex: 19,
      },
    ]);
  });
});
