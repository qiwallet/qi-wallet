import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicClient } from "viem";
import { noopLogger } from "@qi/core";
import { touchActivity, waitForActivity } from "../src/activity";
import { buildApp } from "../src/app";
import { LaunchpadIndexer } from "../src/launchpad/indexer";
import { LaunchStore } from "../src/launchpad/store";
import type { LogsClient } from "../src/logs/client";
import { EthUsdFeed } from "../src/price";
import type { Services } from "../src/services";

// The mode is read once, when the module loads.
vi.hoisted(() => {
  process.env.BACKGROUND_ON_DEMAND = "1";
});

const base = { radarRateLimit: 30, decodeRateLimit: 120, trustProxy: 0, webDist: null };

describe("on-demand mode", () => {
  // Long ago: nobody uses the app.
  beforeEach(() => touchActivity(0));

  it("answers health checks without reading the chains while nobody uses the app", async () => {
    let reads = 0;
    const client = { getBlockNumber: async () => BigInt((reads += 1)) } as unknown as PublicClient;
    const launchpad = { health: () => ({ count: 1 }), list: () => ({ tokens: [] }) };
    const app = await buildApp({ ...base, services: { health: [{ chainId: 4663, client }], launchpad } as unknown as Services });
    const health = async () => (await app.inject({ method: "GET", url: "/api/health" })).json();
    expect(await health()).toMatchObject({ ok: true, chains: {}, launchpad: { count: 1 } });
    await app.inject({ method: "GET", url: "/" });
    await health();
    expect(reads).toBe(0);
    await app.inject({ method: "GET", url: "/api/launchpad/tokens" });
    expect(await health()).toMatchObject({ ok: true, chains: { "4663": { ok: true, block: 1 } } });
    expect(reads).toBe(1);
  });

  it("holds background work until a request needs it", async () => {
    const { signal } = new AbortController();
    let awake = false;
    const waiting = waitForActivity(signal).then(() => (awake = true));
    await Promise.resolve();
    expect(awake).toBe(false);
    touchActivity();
    await waiting;
    expect(awake).toBe(true);
    touchActivity(0);
    const stop = new AbortController();
    const stopped = waitForActivity(stop.signal);
    stop.abort();
    await stopped;
  });

  it("prices the launch list when a request comes and the last read is an hour old, never in between", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "idle-")), "launchpad.db");
    const store = new LaunchStore(file, noopLogger);
    const token = "0x1111111111111111111111111111111111111111";
    const meta = { name: "One", symbol: "ONE", decimals: 18, totalSupply: "1000000000000000000000000000", logo: null, description: "", socials: {}, hook: null };
    store.insert([{ address: token, factory: "0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e", deployer: token, pairToken: "0x0000000000000000000000000000000000000000", createdBlock: 9_000_000, createdAt: 1, curve: token, pool: null, startTick: null, positionId: null, meta, market: null, poolId: null, cap: null }]);
    store.setState("range", JSON.stringify({ low: "8000000", high: "10000000" }));
    let reads = 0;
    let scans = 0;
    const fail = { success: false, returnData: "0x" };
    const client = { readContract: async ({ args }: { args: [unknown[]] }) => ((reads += 1), args[0].map(() => fail)) } as unknown as PublicClient;
    const logs = { head: async () => ((scans += 1), 10_000_000n) } as unknown as LogsClient;
    const run = async (now: number): Promise<number> => {
      reads = 0;
      const idx = new LaunchpadIndexer({ client, logs, multicall3: token, logger: noopLogger, dataFile: file, ethUsd: () => 3000, now: () => now });
      touchActivity(0);
      idx.start();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect([reads, scans]).toEqual([0, 0]);
      touchActivity();
      await idx.ready();
      await vi.waitFor(() => expect(scans).toBeGreaterThan(0));
      await new Promise((resolve) => setTimeout(resolve, 50));
      await idx.stop();
      scans = 0;
      return reads;
    };
    const start = 1_800_000_000_000;
    expect(await run(start)).toBeGreaterThan(0);
    // A restart within the hour keeps the prices it has; after the hour the next request reads them.
    expect(await run(start + 30 * 60_000)).toBeLessThanOrEqual(1);
    expect(await run(start + 61 * 60_000)).toBeGreaterThan(1);
  });

  it("reads the ETH price when asked after an idle stretch, once for simultaneous requests", async () => {
    let now = 1_000_000;
    let reads = 0;
    const feed = new EthUsdFeed({ read: async () => 3000 + (reads += 1) }, noopLogger, () => now);
    await Promise.all([feed.ensure(), feed.ensure()]);
    expect([reads, feed.eth()]).toEqual([1, { ethUsd: 3001, at: now }]);
    now += 10_000;
    await feed.ensure();
    expect(reads).toBe(1);
    now += 60 * 60_000;
    await feed.ensure();
    expect(feed.eth()).toEqual({ ethUsd: 3002, at: now });
  });
});
