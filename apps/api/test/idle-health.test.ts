import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicClient } from "viem";
import { noopLogger } from "@qi/core";
import { touchActivity, waitForActivity } from "../src/activity";
import { buildApp } from "../src/app";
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
