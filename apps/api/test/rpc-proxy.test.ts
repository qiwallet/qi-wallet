import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerRpcProxy } from "../src/rpc-proxy";

type Call = { url: string; method: string; params: unknown[] };

function fakeFetch(behaviour: Record<string, { chain?: string; fail?: boolean; result?: unknown; error?: unknown }>, calls: Call[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    calls.push({ url, method: body.method, params: body.params });
    const b = behaviour[url];
    if (!b || b.fail) throw new Error("network down");
    if (body.method === "eth_chainId") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: b.chain ?? "0x1237" }));
    return new Response(JSON.stringify(b.error ? { jsonrpc: "2.0", id: 1, error: b.error } : { jsonrpc: "2.0", id: 1, result: b.result ?? "0x1" }));
  }) as typeof fetch;
}

async function proxy(behaviour: Parameters<typeof fakeFetch>[0], urls = ["https://a.example", "https://b.example"]) {
  const calls: Call[] = [];
  const app = Fastify();
  registerRpcProxy(app, { upstreams: new Map([[4663, urls]]), rateLimit: 100, fetchImpl: fakeFetch(behaviour, calls) });
  await app.ready();
  const send = (body: unknown, chain = "4663") => app.inject({ method: "POST", url: `/api/rpc/${chain}`, payload: body as Record<string, unknown> });
  return { app, calls, send };
}

const req = (method: string, params: unknown[] = [], id: number | string = 7) => ({ jsonrpc: "2.0", id, method, params });

describe("POST /api/rpc/:chainId", () => {
  it("forwards an allowed read and keeps the client's id", async () => {
    const { send, calls } = await proxy({ "https://a.example": { result: "0xabc" } });
    const res = await send(req("eth_getBalance", ["0x0000000000000000000000000000000000000001", "latest"], "x1"));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ jsonrpc: "2.0", id: "x1", result: "0xabc" });
    expect(calls.map((c) => c.method)).toEqual(["eth_chainId", "eth_getBalance"]);
  });

  it("answers the chain id itself and checks each upstream only once", async () => {
    const { send, calls } = await proxy({ "https://a.example": {} });
    expect((await send(req("eth_chainId"))).json().result).toBe("0x1237");
    await send(req("eth_blockNumber"));
    await send(req("eth_blockNumber"));
    expect(calls.filter((c) => c.method === "eth_chainId")).toHaveLength(1);
  });

  it("refuses methods outside the allowlist, batches and unknown chains", async () => {
    const { send, calls } = await proxy({ "https://a.example": {} });
    for (const method of ["eth_sign", "eth_sendTransaction", "personal_sign", "eth_accounts", "debug_traceCall", "admin_peers"]) {
      expect((await send(req(method))).json().error.code).toBe(-32601);
    }
    expect((await send([req("eth_blockNumber")])).statusCode).toBe(400);
    expect((await send(req("eth_blockNumber"), "1")).statusCode).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it("limits eth_getLogs to a block hash or a narrow numeric range", async () => {
    const { send } = await proxy({ "https://a.example": { result: [] } });
    expect((await send(req("eth_getLogs", [{ fromBlock: "0x1", toBlock: "latest" }]))).json().error.code).toBe(-32602);
    expect((await send(req("eth_getLogs", [{ fromBlock: "0x1", toBlock: "0x2000" }]))).json().error.code).toBe(-32602);
    expect((await send(req("eth_getLogs", [{ fromBlock: "0x100", toBlock: "0x200" }]))).json().result).toEqual([]);
    expect((await send(req("eth_getLogs", [{ blockHash: `0x${"1".repeat(64)}` }]))).json().result).toEqual([]);
  });

  it("falls back when an endpoint is down or serves another chain", async () => {
    const down = await proxy({ "https://a.example": { fail: true }, "https://b.example": { result: "0x9" } });
    expect((await down.send(req("eth_blockNumber"))).json().result).toBe("0x9");
    const wrong = await proxy({ "https://a.example": { chain: "0x1" }, "https://b.example": { result: "0x8" } });
    expect((await wrong.send(req("eth_blockNumber"))).json().result).toBe("0x8");
    expect(wrong.calls.some((c) => c.url === "https://a.example" && c.method === "eth_blockNumber")).toBe(false);
  });

  it("passes a node error through and answers 502 when nothing is reachable", async () => {
    const reverted = await proxy({ "https://a.example": { error: { code: 3, message: "execution reverted", data: "0x08c379a0" } } });
    expect((await reverted.send(req("eth_call", [{ to: "0x0000000000000000000000000000000000000001", data: "0x" }, "latest"]))).json().error).toEqual({ code: 3, message: "execution reverted", data: "0x08c379a0" });
    const none = await proxy({ "https://a.example": { fail: true }, "https://b.example": { fail: true } });
    const res = await none.send(req("eth_blockNumber"));
    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe(-32603);
  });
});
