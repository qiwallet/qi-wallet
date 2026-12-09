import { afterEach, describe, expect, it, vi } from "vitest";
import { archiveRpcLogs, explorerLogs, explorerTopHolders } from "../src";

const TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const TOKEN = "0x0bd7d308f8e1639fab988df18a8011f41eacad73";

function rpcLog(block: number, index = 0) {
  return { address: TOKEN, topics: [TOPIC], data: "0x01", blockNumber: `0x${block.toString(16)}`, transactionHash: `0x${block.toString(16).padStart(64, "0")}`, logIndex: `0x${index.toString(16)}` };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => vi.unstubAllGlobals());

describe("archive RPC logs", () => {
  it("splits history into windows and bisects when the provider caps results", async () => {
    const ranges: [number, number][] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const req = JSON.parse(String(init.body)) as { method: string; params: { fromBlock: string; toBlock: string }[] };
      if (req.method === "eth_blockNumber") return json({ jsonrpc: "2.0", id: 1, result: "0x63" });
      const from = Number(req.params[0]!.fromBlock);
      const to = Number(req.params[0]!.toBlock);
      ranges.push([from, to]);
      if (to - from > 30) return json({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "logs matched by query exceeds limit of 10000" } });
      return json({ jsonrpc: "2.0", id: 1, result: [rpcLog(from)] });
    });
    const src = archiveRpcLogs({ url: "https://archive.test", maxRange: 50n });
    const r = await src.getLogs({ address: TOKEN, topics: [TOPIC] });
    expect(r.status).toBe("ok");
    expect(ranges[0]).toEqual([0, 49]);
    expect(r.logs.map((l) => Number(l.blockNumber))).toEqual([0, 25, 50, 75]);
  });

  it("stops at the requested last block", async () => {
    const ranges: [number, number][] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const req = JSON.parse(String(init.body)) as { method: string; params: { fromBlock: string; toBlock: string }[] };
      if (req.method === "eth_blockNumber") return json({ jsonrpc: "2.0", id: 1, result: "0x3e8" });
      ranges.push([Number(req.params[0]!.fromBlock), Number(req.params[0]!.toBlock)]);
      return json({ jsonrpc: "2.0", id: 1, result: [] });
    });
    const r = await archiveRpcLogs({ url: "https://archive.test", maxRange: 50n }).getLogs({ address: TOKEN, topics: [TOPIC], fromBlock: 100n, toBlock: 160n });
    expect(r.status).toBe("ok");
    expect(ranges).toEqual([
      [100, 149],
      [150, 160],
    ]);
  });

  it("retries a rate-limited window and reports partial history when the request budget runs out", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const req = JSON.parse(String(init.body)) as { method: string };
      if (req.method === "eth_blockNumber") return json({ result: "0x9" });
      calls += 1;
      if (calls === 1) return new Response("slow down", { status: 429 });
      return json({ result: [] });
    });
    const ok = await archiveRpcLogs({ url: "https://archive.test" }).getLogs({ topics: [TOPIC] });
    expect(ok.status).toBe("ok");
    expect(calls).toBe(2);

    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const req = JSON.parse(String(init.body)) as { method: string };
      if (req.method === "eth_blockNumber") return json({ result: "0xffff" });
      return json({ error: { message: "query spans too many blocks, narrow the block range" } });
    });
    const capped = await archiveRpcLogs({ url: "https://archive.test", maxRequests: 6, concurrency: 1 }).getLogs({ topics: [TOPIC] });
    expect(capped.status).toBe("partial");
  });

  it("throws on plain RPC errors so callers can mark the source unavailable", async () => {
    vi.stubGlobal("fetch", async () => new Response("forbidden", { status: 403 }));
    await expect(archiveRpcLogs({ url: "https://archive.test" }).getLogs({ topics: [TOPIC] })).rejects.toMatchObject({ kind: "http" });
  });
});

describe("explorer logs and holders", () => {
  it("pages forward from the last block and stops on a short page", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      const from = Number(new URL(url).searchParams.get("fromBlock"));
      if (from === 0) return json({ message: "OK", result: [rpcLog(1), rpcLog(2), rpcLog(3)] });
      return json({ message: "OK", result: [rpcLog(3), rpcLog(4)] });
    });
    const r = await explorerLogs({ baseUrl: "https://explorer.test/", pageSize: 3 }).getLogs({ topics: [TOPIC, null, `0x${"0".repeat(24)}${TOKEN.slice(2)}`] });
    expect(r.status).toBe("ok");
    expect(r.logs.map((l) => Number(l.blockNumber))).toEqual([1, 2, 3, 4]);
    const first = new URL(urls[0]!);
    expect(first.pathname).toBe("/api");
    expect(first.searchParams.get("topic0_2_opr")).toBe("and");
    expect(first.searchParams.has("topic1")).toBe(false);
  });

  it("treats 'no logs found' as an empty history and a full last page as partial", async () => {
    vi.stubGlobal("fetch", async () => json({ message: "No logs found", status: "0", result: [] }));
    expect(await explorerLogs({ baseUrl: "https://explorer.test" }).getLogs({ topics: [TOPIC] })).toEqual({ status: "ok", logs: [] });
    let block = 0;
    vi.stubGlobal("fetch", async () => json({ message: "OK", result: [rpcLog(++block), rpcLog(++block)] }));
    expect((await explorerLogs({ baseUrl: "https://explorer.test", pageSize: 2, maxPages: 2 }).getLogs({ topics: [TOPIC] })).status).toBe("partial");
  });

  it("reads and sorts the holders list", async () => {
    vi.stubGlobal("fetch", async () =>
      json({ items: [{ address: { hash: TOKEN, is_contract: true }, value: "5" }, { address: { hash: "0x000000000000000000000000000000000000dead" }, value: "9" }, { address: {}, value: "1" }] }),
    );
    const holders = await explorerTopHolders("https://explorer.test", TOKEN as `0x${string}`, 1000);
    expect(holders.map((h) => h.balance)).toEqual([9n, 5n]);
    expect(holders[1]?.isContract).toBe(true);
  });
});
