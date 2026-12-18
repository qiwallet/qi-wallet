import { afterEach, describe, expect, it, vi } from "vitest";
import { noopLogger, type Logger } from "@qi/core";
import { buildApp } from "../src/app";
import { EthUsdFeed } from "../src/price";
import type { Services } from "../src/services";

const NOW = 1_765_300_000_000;
const base = { radarRateLimit: 30, decodeRateLimit: 120, trustProxy: 0, webDist: null };

function source(values: (number | null | Error)[]): { read: () => Promise<number | null>; calls: () => number } {
  let calls = 0;
  return {
    read: async () => {
      const v = values[Math.min(calls, values.length - 1)];
      calls += 1;
      if (v instanceof Error) throw v;
      return v ?? null;
    },
    calls: () => calls,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("eth price feed", () => {
  it("serves the latest reading with its time and nothing before the first one", async () => {
    let now = NOW;
    const feed = new EthUsdFeed(source([3012.456789]), noopLogger, () => now);
    expect(feed.eth()).toEqual({ ethUsd: null, at: null });
    await feed.refresh();
    expect(feed.eth()).toEqual({ ethUsd: 3012.46, at: NOW });
    expect(feed.current()).toBe(3012.456789);
    now += 3 * 60 * 60_000 + 1;
    expect(feed.eth()).toEqual({ ethUsd: null, at: null });
    expect(feed.current()).toBeNull();
  });

  it("keeps the last reading through failures and logs the failure once", async () => {
    let now = NOW;
    const warnings: unknown[] = [];
    const logger: Logger = { ...noopLogger, warn: (obj, msg) => warnings.push({ obj, msg }) };
    const feed = new EthUsdFeed(source([3000, new TypeError("fetch failed"), new TypeError("fetch failed"), null]), logger, () => now);
    await feed.refresh();
    now += 15_000;
    await feed.refresh();
    await feed.refresh();
    expect(feed.eth()).toEqual({ ethUsd: 3000, at: NOW });
    expect(warnings).toEqual([{ obj: { kind: "TypeError", failures: 1 }, msg: "eth price refresh failed" }]);
    await feed.refresh();
    expect(feed.eth()).toEqual({ ethUsd: 3000, at: NOW });
  });

  it("refreshes every hour once started, until stopped", async () => {
    vi.useFakeTimers();
    const s = source([3000]);
    const feed = new EthUsdFeed(s, noopLogger);
    feed.start();
    feed.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls()).toBe(1);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(s.calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(s.calls()).toBe(4);
    feed.stop();
    await vi.advanceTimersByTimeAsync(5 * 60 * 60_000);
    expect(s.calls()).toBe(4);
  });
});

describe("price route", () => {
  function app(eth: () => { ethUsd: number | null; at: number | null }, limit?: number) {
    const services = { price: { eth } } as unknown as Services;
    return buildApp({ ...base, services, ...(limit ? { featureRateLimits: { price: limit } } : {}) });
  }

  it("answers { ethUsd, at } from a short cache", async () => {
    let calls = 0;
    const server = await app(() => (calls++, { ethUsd: 3012.45, at: NOW }));
    const first = await server.inject({ method: "GET", url: "/api/price/eth" });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ ethUsd: 3012.45, at: NOW });
    expect(first.headers["cache-control"]).toBe("no-store");
    await server.inject({ method: "GET", url: "/api/price/eth" });
    expect(calls).toBe(1);
    const empty = await (await app(() => ({ ethUsd: null, at: null }))).inject({ method: "GET", url: "/api/price/eth" });
    expect(empty.json()).toEqual({ ethUsd: null, at: null });
  });

  it("rate limits per client", async () => {
    const server = await app(() => ({ ethUsd: 1, at: NOW }), 2);
    const codes: number[] = [];
    for (let i = 0; i < 3; i += 1) codes.push((await server.inject({ method: "GET", url: "/api/price/eth" })).statusCode);
    expect(codes).toEqual([200, 200, 429]);
  });
});
