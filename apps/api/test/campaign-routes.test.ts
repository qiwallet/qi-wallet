import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { getAddress, type Address, type Hex } from "viem";
import { buildApp } from "../src/app";
import type { CampaignApi, RecordRequest } from "../src/campaign/store";
import { loadConfig } from "../src/env";
import type { Services } from "../src/services";

const ADDRESS: Address = getAddress("0x18377963f664284213ceb9be91909b28852657f4");
const HASH: Hex = `0x${"ab".repeat(32)}`;
const TOKEN = "t".repeat(40);
const base = { radarRateLimit: 30, decodeRateLimit: 120, trustProxy: 0, webDist: null };
const round = { id: 1, start: 1_765_324_800, end: 1_767_744_000, pool: 1_750_000, status: "live" as const };

function campaign(seen: { summary: number; records: RecordRequest[]; lookups: Address[]; exports: number[] }): CampaignApi {
  return {
    summary: async () => (
      seen.summary++,
      {
        token: "QIW",
        allocation: { total: 10_000_000, staking: 3_000_000, volume: 7_000_000 },
        round,
        rounds: [round],
        rules: { topN: 100, maxSharePct: 10, minVolumeEth: 0.01 },
        totals: { volumeWei: "2000000000000000000", participants: 1, trades: 1 },
        leaderboard: [{ rank: 1, address: "0x1837…57F4", volumeWei: "2000000000000000000", sharePct: 10, estimatedReward: 175_000 }],
      }
    ),
    lookup: async (address) => (seen.lookups.push(address), { round: 1, volumeWei: "0", trades: 0, rank: null, sharePct: 0, estimatedReward: 0, eligible: false }),
    record: async (request) => (seen.records.push(request), { credited: true, volumeWei: "1" }),
    exportRound: async (id) => (
      seen.exports.push(id),
      id === 1
        ? {
            token: "QIW",
            round,
            rules: { topN: 100, maxSharePct: 10, minVolumeEth: 0.01 },
            totals: { volumeWei: "2000000000000000000", participants: 1, trades: 1 },
            rows: [{ rank: 1, address: ADDRESS, volumeWei: "2000000000000000000", trades: 1, sharePct: 10, estimatedReward: 175_000, eligible: true }],
          }
        : null
    ),
  };
}

async function app(options: { adminToken?: string | null; logger?: pino.Logger } = {}) {
  const seen = { summary: 0, records: [] as RecordRequest[], lookups: [] as Address[], exports: [] as number[] };
  const services = { campaign: campaign(seen) } as unknown as Services;
  const server = await buildApp({ ...base, services, campaignAdminToken: options.adminToken ?? null, ...(options.logger ? { logger: options.logger } : {}) });
  return { server, seen };
}

describe("campaign routes", () => {
  it("serves the campaign summary from a 5 second cache", async () => {
    const { server, seen } = await app();
    const res = await server.inject({ method: "GET", url: "/api/campaign" });
    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json())).toEqual(["token", "allocation", "round", "rounds", "rules", "totals", "leaderboard"]);
    await server.inject({ method: "GET", url: "/api/campaign" });
    expect(seen.summary).toBe(1);
  });

  it("validates lookups and passes checksummed addresses", async () => {
    const { server, seen } = await app();
    expect((await server.inject({ method: "GET", url: "/api/campaign/0x12" })).json()).toEqual({ error: { code: "error_invalid_address", params: {} } });
    const res = await server.inject({ method: "GET", url: `/api/campaign/${ADDRESS.toLowerCase()}` });
    expect(res.json()).toEqual({ round: 1, volumeWei: "0", trades: 0, rank: null, sharePct: 0, estimatedReward: 0, eligible: false });
    expect(seen.lookups).toEqual([ADDRESS]);
  });

  it("validates record bodies by kind", async () => {
    const { server, seen } = await app();
    const post = (payload: Record<string, unknown>) => server.inject({ method: "POST", url: "/api/campaign/record", payload });
    expect((await post({ kind: "trade", hash: HASH })).json()).toEqual({ credited: true, volumeWei: "1" });
    expect((await post({ kind: "bridge", requestId: HASH })).statusCode).toBe(200);
    for (const bad of [{ kind: "trade", requestId: HASH }, { kind: "bridge", hash: HASH }, { kind: "trade", hash: "0x1234" }, { kind: "swap", hash: HASH }, {}]) {
      expect((await post(bad)).json()).toEqual({ error: { code: "error_invalid_request", params: {} } });
    }
    expect(seen.records).toEqual([
      { kind: "trade", hash: HASH },
      { kind: "bridge", requestId: HASH },
    ]);
  });

  it("rate limits records at 20 per minute by default", async () => {
    const { server } = await app();
    const codes: number[] = [];
    for (let i = 0; i < 21; i += 1) codes.push((await server.inject({ method: "POST", url: "/api/campaign/record", payload: { kind: "trade", hash: HASH } })).statusCode);
    expect(codes.slice(0, 20).every((c) => c === 200)).toBe(true);
    expect(codes[20]).toBe(429);
  });

  it("hides the export unless the admin token is configured and presented", async () => {
    const closed = await app();
    const url = "/api/campaign/export?round=1";
    expect((await closed.server.inject({ method: "GET", url })).statusCode).toBe(404);
    expect((await closed.server.inject({ method: "GET", url, headers: { authorization: `Bearer ${TOKEN}` } })).statusCode).toBe(404);

    const open = await app({ adminToken: TOKEN });
    expect((await open.server.inject({ method: "GET", url })).statusCode).toBe(404);
    expect((await open.server.inject({ method: "GET", url, headers: { authorization: `Bearer ${TOKEN}x` } })).statusCode).toBe(404);
    expect((await open.server.inject({ method: "GET", url, headers: { authorization: TOKEN } })).statusCode).toBe(404);
    expect(open.seen.exports).toEqual([]);
    const ok = await open.server.inject({ method: "GET", url, headers: { authorization: `Bearer ${TOKEN}` } });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(ok.json().rows).toEqual([{ rank: 1, address: ADDRESS, volumeWei: "2000000000000000000", trades: 1, sharePct: 10, estimatedReward: 175_000, eligible: true }]);
    const auth = { authorization: `Bearer ${TOKEN}` };
    expect((await open.server.inject({ method: "GET", url: "/api/campaign/export?round=7", headers: auth })).statusCode).toBe(404);
    expect((await open.server.inject({ method: "GET", url: "/api/campaign/export?round=abc", headers: auth })).statusCode).toBe(400);
    expect((await open.server.inject({ method: "GET", url: "/api/campaign/export", headers: auth })).statusCode).toBe(400);
  });

  it("logs route patterns only, never the address, hash or query", async () => {
    const lines: string[] = [];
    const logger = pino({ level: "info" }, new Writable({ write: (chunk: Buffer, _enc, done) => (lines.push(chunk.toString()), done()) }));
    const { server } = await app({ adminToken: TOKEN, logger });
    await server.inject({ method: "GET", url: `/api/campaign/${ADDRESS}` });
    await server.inject({ method: "POST", url: "/api/campaign/record", payload: { kind: "trade", hash: HASH } });
    await server.inject({ method: "GET", url: "/api/campaign/export?round=1", headers: { authorization: `Bearer ${TOKEN}` } });
    const joined = lines.join("\n").toLowerCase();
    expect(joined).toContain("/api/campaign/:address");
    for (const secret of [ADDRESS.slice(2, 18), HASH.slice(2, 18), "round=1", TOKEN]) expect(joined).not.toContain(secret.toLowerCase());
  });
});

describe("campaign admin token", () => {
  it("is optional, and refused when too short", () => {
    expect(loadConfig({}).campaignAdminToken).toBeNull();
    expect(loadConfig({ CAMPAIGN_ADMIN_TOKEN: "" }).campaignAdminToken).toBeNull();
    expect(loadConfig({ CAMPAIGN_ADMIN_TOKEN: TOKEN }).campaignAdminToken).toBe(TOKEN);
    expect(() => loadConfig({ CAMPAIGN_ADMIN_TOKEN: "short" })).toThrow();
  });
});
