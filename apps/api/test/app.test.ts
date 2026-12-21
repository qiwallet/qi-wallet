import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { encodeFunctionData, getAddress, maxUint256, parseAbi, type Address, type PublicClient } from "viem";
import { noopLogger } from "@qi/core";
import type { RadarReport } from "@qi/radar";
import type { TokenVerdict } from "@qi/risk-engine";
import { API_CSP, APP_CSP, buildApp } from "../src/app";
import { amountOutOfRange } from "../src/bridge";
import { loadCampaignConfig } from "../src/campaign/config";
import { CampaignStore } from "../src/campaign/store";
import { loadConfig } from "../src/env";
import { ReferralStore } from "../src/referral";
import { ApiFailure } from "../src/routing";
import type { Services } from "../src/services";

const CHECKED: Address = "0x7a16Ff8270133F063aAb6C9977183D9e72835428";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const SUMMED = getAddress(CHECKED.toLowerCase());

function services(counter = { radar: 0, token: 0 }): Services {
  const radar: RadarReport = {
    address: CHECKED,
    checkedAt: "2026-12-08T10:00:00.000Z",
    partial: true,
    scores: { quantum: 60, drain: 0, approval: 0 },
    chains: [],
    findings: [],
  };
  const token: TokenVerdict = {
    chainId: 4663,
    token: { address: CHECKED, name: "T", symbol: "T", decimals: 18, totalSupply: "1" },
    verdict: "REJECT",
    origin: "manual",
    ruleVersion: "2026.12.2",
    checks: [{ id: "holders", status: "unavailable", code: "check_holders_unavailable", params: {} }],
    reasons: ["check_holders_unavailable"],
    checkedAt: "2026-12-08T10:00:00.000Z",
    cachedUntil: "2026-12-08T10:01:00.000Z",
  };
  const client = { getBlockNumber: async () => 132_987_820n } as unknown as PublicClient;
  return {
    radar: { check: async () => (counter.radar++, radar) },
    riskEngine: { checkToken: async () => (counter.token++, token) },
    health: [{ chainId: 4663, client }],
    launchpad: {
      health: () => ({ count: 1272, done: false, latestBlock: 133_700_000, byVersion: { v1: 1, v2: 2, v3: 1269 }, feedAt: null }),
      list: () => ({ updatedAt: 1_765_280_000, ethUsd: 1415.7, indexing: { done: false, scannedFrom: 133_000_000, latestBlock: 133_700_000, count: 1272, byVersion: { v1: 1, v2: 2, v3: 1269 } }, total: 0, tokens: [] }),
      detail: () => null,
      candles: async () => null,
      logo: async (address) => (address.toLowerCase() === CHECKED.toLowerCase() ? { body: PNG, type: "image/png" } : null),
      quote: async () => {
        throw new ApiFailure(422, "error_quote_unavailable");
      },
      swap: async () => ({ steps: [], amountIn: "1", amountOut: "2", minAmountOut: "1", deadline: 1_765_280_600 }),
    },
    live: { snapshot: async () => ({ block: 1, at: 1, events: [], stats: { txSeen: 0, uniqueSigners: 0, smartAccountOps: 0, since: 1 } }) },
    stealth: { announcements: async (after) => ({ items: [], next: after, complete: true }) },
    vaultKeys: { keys: async () => ({ keys: [], complete: true }) },
    wallet: {
      balances: async () => ({ eth: "1", ethFormatted: "0.000000000000000001", tokens: [] }),
      tokenBalance: async (_owner, token) => ({ token, decimals: 18, balance: "0" }),
      txStatus: async () => ({ status: "pending", block: null, gasUsed: null }),
    },
    bridge: {
      quote: async () => ({ requestId: `0x${"ab".repeat(32)}`, steps: [], amountOut: "1", feeWei: "0", etaSeconds: 2 }),
      status: async () => ({ status: "waiting", originTx: null, destinationTx: null }),
    },
    referrals: new ReferralStore(null, noopLogger),
    price: { eth: () => ({ ethUsd: 3012.45, at: 1_765_280_000_000 }) },
    campaign: new CampaignStore({
      config: loadCampaignConfig(),
      client,
      isEthLaunchPool: () => false,
      bridgeStatus: async () => ({ status: "waiting", originTx: null, destinationTx: null }),
      file: null,
      logger: noopLogger,
    }),
  };
}

function capture(): { logger: pino.Logger; lines: string[] } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  return { logger: pino({ level: "info" }, stream), lines };
}

const base = { radarRateLimit: 30, decodeRateLimit: 120, trustProxy: 0, webDist: null };

describe("api routes", () => {
  it("reports health with the version and chain block", async () => {
    const app = await buildApp({ ...base, services: services() });
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      ok: true,
      version: "0.1.0",
      chains: { "4663": { ok: true, block: 132987820 } },
      launchpad: { count: 1272, done: false, latestBlock: 133_700_000, byVersion: { v1: 1, v2: 2, v3: 1269 }, feedAt: null },
    });
    expect(res.headers["referrer-policy"]).toBe("no-referrer");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("validates addresses and serves radar and token results from a 60 s cache", async () => {
    const counter = { radar: 0, token: 0 };
    const app = await buildApp({ ...base, services: services(counter) });
    expect((await app.inject({ method: "GET", url: "/api/radar/0x123" })).json()).toEqual({ error: { code: "error_invalid_address", params: {} } });
    const a = await app.inject({ method: "GET", url: `/api/radar/${CHECKED}` });
    const b = await app.inject({ method: "GET", url: `/api/radar/${CHECKED.toLowerCase()}` });
    expect(a.statusCode).toBe(200);
    expect(b.json()).toEqual(a.json());
    expect(counter.radar).toBe(1);
    const t = await app.inject({ method: "GET", url: `/api/token/${CHECKED}` });
    expect(t.json()).toMatchObject({ verdict: "REJECT", reasons: ["check_holders_unavailable"] });
  });

  it("runs a new token scan for fresh=1 once the cached verdict is 10 s old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const counter = { radar: 0, token: 0 };
      const app = await buildApp({ ...base, services: services(counter) });
      await app.inject({ method: "GET", url: `/api/token/${CHECKED}` });
      await app.inject({ method: "GET", url: `/api/token/${CHECKED}?fresh=1` });
      expect(counter.token).toBe(1);
      vi.setSystemTime(Date.now() + 11_000);
      expect((await app.inject({ method: "GET", url: `/api/token/${CHECKED}?fresh=1` })).statusCode).toBe(200);
      expect(counter.token).toBe(2);
      await app.inject({ method: "GET", url: `/api/token/${CHECKED}` });
      expect(counter.token).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rate limits radar and token per IP", async () => {
    const app = await buildApp({ ...base, radarRateLimit: 2, services: services() });
    const codes: number[] = [];
    for (let i = 0; i < 3; i += 1) codes.push((await app.inject({ method: "GET", url: `/api/token/${CHECKED}` })).statusCode);
    expect(codes).toEqual([200, 200, 429]);
    const limited = await app.inject({ method: "GET", url: `/api/token/${CHECKED}` });
    expect(limited.json()).toMatchObject({ error: { code: "error_rate_limited" } });
  });

  it("serves a token logo from our origin with a long cache, and 404 when there is none", async () => {
    const app = await buildApp({ ...base, services: services() });
    const hit = await app.inject({ method: "GET", url: `/api/launchpad/logo/${CHECKED}` });
    expect(hit.statusCode).toBe(200);
    expect(hit.headers["content-type"]).toBe("image/png");
    expect(hit.headers["cache-control"]).toBe("public, max-age=86400, immutable");
    expect(hit.headers["content-security-policy"]).toBe("default-src 'none'; sandbox");
    expect(hit.headers["x-content-type-options"]).toBe("nosniff");
    expect(hit.rawPayload.equals(PNG)).toBe(true);
    const miss = await app.inject({ method: "GET", url: "/api/launchpad/logo/0x0000000000000000000000000000000000000001" });
    expect(miss.statusCode).toBe(404);
    expect(miss.headers["cache-control"]).toBe("public, max-age=600");
    expect((await app.inject({ method: "GET", url: "/api/launchpad/logo/../../etc" })).statusCode).not.toBe(200);
  });

  it("decodes with the same result as the client firewall", async () => {
    const app = await buildApp({ ...base, services: services() });
    const data = encodeFunctionData({ abi: parseAbi(["function approve(address,uint256)"]), functionName: "approve", args: ["0x00000000ae347930bd1e7b0f35588b92280f9e75", maxUint256] });
    const res = await app.inject({
      method: "POST",
      url: "/api/decode",
      payload: {
        kind: "transaction",
        payload: { to: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", data, value: "0" },
        context: { chainId: 4663, from: CHECKED, origin: "https://example.app", mode: "strict", addressBook: [] },
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.intent).toMatchObject({ type: "erc20_approve", amount: "unlimited" });
    expect(body.verdict).toBe("blocked");
    expect(body.nextStep).toEqual({ code: "next_approve_exact", params: {} });
    const bad = await app.inject({ method: "POST", url: "/api/decode", payload: { kind: "nope" } });
    expect(bad.json()).toEqual({ error: { code: "error_invalid_request", params: {} } });
  });

  it("returns JSON 404 for unknown api paths", async () => {
    const app = await buildApp({ ...base, services: services() });
    const res = await app.inject({ method: "GET", url: "/api/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: "error_not_found", params: {} } });
  });

  it("logs route pattern, status and duration, never the address", async () => {
    const { logger, lines } = capture();
    const app = await buildApp({ ...base, services: services(), logger });
    await app.inject({ method: "GET", url: `/api/radar/${CHECKED}` });
    await app.inject({ method: "GET", url: `/api/token/${CHECKED}` });
    await app.inject({ method: "GET", url: "/api/radar/0xnot-an-address" });
    const joined = lines.join("\n").toLowerCase();
    expect(joined).not.toContain(CHECKED.toLowerCase().slice(2));
    expect(joined).not.toContain("0xnot-an-address");
    const first = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(first).toMatchObject({ route: "/api/radar/:address", method: "GET", status: 200 });
    expect(typeof first.ms).toBe("number");
  });

  it("serves the web build with a single-page fallback when it exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "web-"));
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>app</title>");
    writeFileSync(join(dir, "assets", "app-1a2b.js"), "export {};");
    const app = await buildApp({ ...base, services: services(), webDist: dir });
    const root = await app.inject({ method: "GET", url: "/" });
    expect(root.statusCode).toBe(200);
    expect(root.body).toContain("<title>app</title>");
    const deep = await app.inject({ method: "GET", url: "/radar/some/route" });
    expect(deep.statusCode).toBe(200);
    expect(deep.body).toContain("<title>app</title>");
    const asset = await app.inject({ method: "GET", url: "/assets/app-1a2b.js" });
    expect(asset.headers["cache-control"]).toContain("immutable");
    expect((await app.inject({ method: "GET", url: "/api/nope" })).statusCode).toBe(404);
  });

  it("sends security headers with the app shell, static files and api answers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "web-"));
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>app</title>");
    writeFileSync(join(dir, "assets", "app-1a2b.js"), "export {};");
    const app = await buildApp({ ...base, services: services(), webDist: dir });
    const common = {
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
    };
    for (const url of ["/", "/app/keys", "/assets/app-1a2b.js"]) {
      expect((await app.inject({ method: "GET", url })).headers).toMatchObject({ ...common, "content-security-policy": APP_CSP });
    }
    const directives = APP_CSP.split("; ");
    expect(directives).toEqual(
      expect.arrayContaining(["default-src 'self'", "script-src 'self'", "img-src 'self' data: blob: https:", "connect-src 'self'", "frame-ancestors 'none'", "object-src 'none'"]),
    );
    expect(APP_CSP).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
    for (const url of ["/api/health", "/api/nope", "/api"]) {
      expect((await app.inject({ method: "GET", url })).headers).toMatchObject({ ...common, "content-security-policy": API_CSP });
    }
    expect(API_CSP).toBe("default-src 'none'; frame-ancestors 'none'");
    // A route with its own policy keeps it.
    expect((await app.inject({ method: "GET", url: `/api/launchpad/logo/${CHECKED}` })).headers).toMatchObject({ ...common, "content-security-policy": "default-src 'none'; sandbox" });
  });
});

describe("feature routes", () => {
  it("validates launchpad queries and passes parsed values to the service", async () => {
    const s = services();
    const seen: unknown[] = [];
    s.launchpad.list = (query) => (seen.push(query), { updatedAt: null, ethUsd: null, indexing: { done: false, scannedFrom: null, latestBlock: null, count: 0, byVersion: { v1: 0, v2: 0, v3: 0 } }, total: 0, tokens: [] });
    s.launchpad.swap = async (request) => (seen.push(request), { steps: [], amountIn: "1", amountOut: "2", minAmountOut: "1", deadline: 1 });
    const app = await buildApp({ ...base, services: s });
    expect((await app.inject({ method: "GET", url: "/api/launchpad/tokens" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/launchpad/tokens?sort=top&q=%20sha%20&limit=10&offset=5" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/launchpad/tokens?sort=hot" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/launchpad/tokens?limit=1000" })).statusCode).toBe(400);
    expect(seen.slice(0, 2)).toEqual([
      { sort: "new", limit: 50, offset: 0 },
      { sort: "top", q: "sha", limit: 10, offset: 5 },
    ]);
    const swap = await app.inject({ method: "GET", url: `/api/launchpad/swap?token=${CHECKED.toLowerCase()}&side=sell&amount=1000&recipient=${CHECKED}` });
    expect(swap.statusCode).toBe(200);
    expect(seen[2]).toEqual({ token: SUMMED, side: "sell", amount: 1000n, slippageBps: 100, recipient: SUMMED });
    expect((await app.inject({ method: "GET", url: `/api/launchpad/swap?token=${CHECKED}&side=sell&amount=1000` })).statusCode).toBe(400);
  });

  it("refuses bad trade amounts and maps service failures to error codes", async () => {
    const app = await buildApp({ ...base, services: services() });
    const url = (amount: string) => `/api/launchpad/quote?token=${CHECKED}&side=buy&amount=${amount}`;
    for (const bad of ["0", "-1", "1.5", "1e18", (1n << 128n).toString()]) expect((await app.inject({ method: "GET", url: url(bad) })).statusCode).toBe(400);
    const failed = await app.inject({ method: "GET", url: url("1000") });
    expect(failed.statusCode).toBe(422);
    expect(failed.json()).toEqual({ error: { code: "error_quote_unavailable", params: {} } });
    const missing = await app.inject({ method: "GET", url: `/api/launchpad/token/${CHECKED}` });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: { code: "error_not_found", params: {} } });
    expect((await app.inject({ method: "GET", url: "/api/launchpad/token/0x12" })).statusCode).toBe(400);
  });

  it("validates candle queries and passes the timeframe to the service", async () => {
    const s = services();
    const seen: unknown[] = [];
    s.launchpad.candles = async (token, tf) => (seen.push([token, tf]), tf === "1d" ? null : { tf, source: "feed", candles: [{ t: 1_765_280_000, o: 1, h: 2, l: 1, c: 2, v: 0.5 }] });
    const app = await buildApp({ ...base, services: s });
    const res = await app.inject({ method: "GET", url: `/api/launchpad/token/${CHECKED.toLowerCase()}/candles?tf=1h` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ tf: "1h", source: "feed", candles: [{ t: 1_765_280_000, o: 1, h: 2, l: 1, c: 2, v: 0.5 }] });
    expect((await app.inject({ method: "GET", url: `/api/launchpad/token/${CHECKED}/candles` })).statusCode).toBe(200);
    expect(seen).toEqual([
      [SUMMED, "1h"],
      [SUMMED, "5m"],
    ]);
    expect((await app.inject({ method: "GET", url: `/api/launchpad/token/${CHECKED}/candles?tf=1d` })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/api/launchpad/token/${CHECKED}/candles?tf=4h` })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/launchpad/token/0x12/candles" })).statusCode).toBe(400);
  });

  it("caches balances per address and never logs the address", async () => {
    const { logger, lines } = capture();
    const s = services();
    let calls = 0;
    s.wallet.balances = async () => (calls++, { eth: "0", ethFormatted: "0", tokens: [] });
    const app = await buildApp({ ...base, services: s, logger });
    await app.inject({ method: "GET", url: `/api/wallet/${CHECKED}/balances` });
    const second = await app.inject({ method: "GET", url: `/api/wallet/${CHECKED.toLowerCase()}/balances` });
    expect(second.headers["cache-control"]).toBe("no-store");
    expect(calls).toBe(1);
    expect(lines.join("\n").toLowerCase()).not.toContain(CHECKED.toLowerCase().slice(2));
    expect((await app.inject({ method: "GET", url: "/api/tx/0x1234" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: `/api/tx/0x${"a".repeat(64)}` })).json()).toEqual({ status: "pending", block: null, gasUsed: null });
  });

  it("validates bridge requests", async () => {
    const s = services();
    const seen: unknown[] = [];
    s.bridge.quote = async (request) => (seen.push(request), { requestId: `0x${"ab".repeat(32)}`, steps: [], amountOut: "1", feeWei: "0", etaSeconds: null });
    const app = await buildApp({ ...base, services: s });
    const post = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/bridge/quote", payload });
    expect((await post({ originChainId: 8453, amount: "10000000000000000", user: CHECKED })).statusCode).toBe(200);
    expect(seen[0]).toEqual({ originChainId: 8453, amount: 10_000_000_000_000_000n, user: SUMMED, recipient: SUMMED });
    expect((await post({ originChainId: 56, amount: "10000000000000000", user: CHECKED })).statusCode).toBe(400);
    expect((await post({ originChainId: 8453, amount: "0.01", user: CHECKED })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/bridge/status/0xabc" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: `/api/bridge/status/0x${"cd".repeat(32)}` })).json()).toEqual({ status: "waiting", originTx: null, destinationTx: null });
    s.bridge.quote = async (request) => {
      throw amountOutOfRange(request.originChainId);
    };
    const low = await post({ originChainId: 1, amount: "1000", user: CHECKED });
    expect(low.statusCode).toBe(400);
    expect(low.json()).toEqual({ error: { code: "error_amount_out_of_range", params: { min: "0.002", max: "10" } } });
  });

  it("runs the invite event through the routes", async () => {
    const { privateKeyToAccount, generatePrivateKey } = await import("viem/accounts");
    const { claimMessage } = await import("../src/referral");
    const app = await buildApp({ ...base, services: services() });
    const inviter = privateKeyToAccount(generatePrivateKey());
    const invitee = privateKeyToAccount(generatePrivateKey());
    const lookup = () => app.inject({ method: "GET", url: `/api/referral/${inviter.address}` });
    // The GET is read-only: no code until one is registered on purpose.
    expect((await lookup()).json()).toEqual({ code: null, invited: 0, rank: null, total: 0 });
    expect((await lookup()).json()).toEqual({ code: null, invited: 0, rank: null, total: 0 });
    const register = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/referral/register", payload });
    expect((await register({ address: "0x12" })).json()).toEqual({ error: { code: "error_invalid_address", params: {} } });
    const own = (await register({ address: inviter.address })).json() as { code: string; invited: number; rank: number | null; total: number };
    expect(own).toMatchObject({ invited: 0, rank: null, total: 1 });
    expect((await register({ address: inviter.address.toLowerCase() })).json()).toEqual(own);
    expect((await lookup()).json()).toEqual(own);
    const signature = await invitee.signMessage({ message: claimMessage(own.code) });
    const claim = (payload: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/referral/claim", payload });
    const ok = await claim({ code: own.code.toUpperCase(), address: invitee.address, signature });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ code: own.code, invited: 1 });
    expect((await claim({ code: own.code, address: invitee.address, signature })).json()).toEqual({ error: { code: "error_already_claimed", params: {} } });
    const board = (await app.inject({ method: "GET", url: "/api/referral/leaderboard" })).json() as { entries: unknown[] };
    expect(board).toEqual({ entries: [{ code: own.code, invited: 1 }] });
    expect(JSON.stringify(board).toLowerCase()).not.toContain(inviter.address.toLowerCase().slice(2));
    expect((await lookup()).json()).toEqual({ code: own.code, invited: 1, rank: 1, total: 1 });
  });

  it("rate limits the live feed per client", async () => {
    const app = await buildApp({ ...base, services: services(), featureRateLimits: { live: 2 } });
    const codes: number[] = [];
    for (let i = 0; i < 3; i += 1) codes.push((await app.inject({ method: "GET", url: "/api/live" })).statusCode);
    expect(codes).toEqual([200, 200, 429]);
  });
});

describe("environment", () => {
  it("applies defaults and per-chain overrides", () => {
    const cfg = loadConfig({ RPC_URL_4663: "https://rpc.example/4663", EXPLORER_API_URL_1: "off", ARCHIVE_RPC_URL_4663: "https://archive.example", ARCHIVE_LOGS_MAX_RANGE_4663: "10000000" });
    expect(cfg.port).toBe(8787);
    expect(cfg.radarRateLimit).toBe(30);
    expect(cfg.radarChains.map((c) => c.chain.chainId)).toEqual([4663, 1, 8453, 42161]);
    expect(cfg.primary).toMatchObject({ rpcUrl: "https://rpc.example/4663", archiveRpcUrl: "https://archive.example", archiveMaxRange: 10_000_000n });
    expect(cfg.radarChains[1]?.explorerApiUrl).toBeNull();
    expect(cfg.radarChains[2]?.rpcUrl).toBe("https://base-rpc.publicnode.com");
    // The wallet RPC proxy serves chain 4663, its testnet and the bridge origin chains.
    expect([...cfg.rpcProxy.upstreams.keys()].sort((x, y) => x - y)).toEqual([1, 4663, 8453, 42161, 46630]);
    expect(cfg.rpcProxy.upstreams.get(8453)).toEqual(["https://base-rpc.publicnode.com"]);
  });

  it("accepts several chain RPC URLs, tried in order", () => {
    const cfg = loadConfig({ RPC_URL_4663: " https://a.example/rpc , https://b.example/rpc " });
    expect(cfg.primary).toMatchObject({ rpcUrl: "https://a.example/rpc", rpcUrls: ["https://a.example/rpc", "https://b.example/rpc"] });
    expect(cfg.radarChains[1]?.rpcUrls).toHaveLength(1);
    expect(() => loadConfig({ RPC_URL_4663: "https://a.example/rpc,not-a-url" })).toThrow(/RPC_URL_4663/);
  });

  it("reads the feature settings with safe defaults", () => {
    const cfg = loadConfig({});
    expect(cfg.logsRpcUrls).toEqual(["https://rpc.mainnet.chain.robinhood.com", "https://robinhood.drpc.org"]);
    expect(cfg).toMatchObject({ launchpadIndexer: true, dataDir: null, quantumVault: null, bridge: { apiKey: null } });
    const custom = loadConfig({
      LOGS_RPC_URLS_4663: " https://a.example , https://b.example ",
      LAUNCHPAD_INDEXER: "off",
      DATA_DIR: "/data",
      QUANTUM_VAULT_ADDRESS: CHECKED.toLowerCase(),
      BRIDGE_API_KEY: "",
      RELAY_API_KEY: "k",
    });
    expect(custom).toMatchObject({ logsRpcUrls: ["https://a.example", "https://b.example"], launchpadIndexer: false, dataDir: "/data", quantumVault: SUMMED, bridge: { apiKey: "k" } });
    expect(() => loadConfig({ LOGS_RPC_URLS_4663: "ftp://x" })).toThrow();
    expect(() => loadConfig({ QUANTUM_VAULT_ADDRESS: "0x12" })).toThrow();
  });

  it("refuses bad values instead of guessing", () => {
    expect(() => loadConfig({ PORT: "abc" })).toThrow();
    expect(() => loadConfig({ RPC_URL_1: "ftp://x" })).toThrow();
    expect(() => loadConfig({ RADAR_CHAINS: "4663,999" })).toThrow();
    expect(() => loadConfig({ ARCHIVE_LOGS_MAX_RANGE_4663: "-1" })).toThrow();
  });
});
