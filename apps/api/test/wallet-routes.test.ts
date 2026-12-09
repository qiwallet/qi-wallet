import { afterEach, describe, expect, it, vi } from "vitest";
import { getAddress, type Address } from "viem";
import { buildApp } from "../src/app";
import { ApiFailure } from "../src/routing";
import type { Services } from "../src/services";
import type { BalancesResponse, WalletApi } from "../src/wallet";

const OWNER = getAddress("0x7a16ff8270133f063aab6c9977183d9e72835428");
const TOKEN = "0x2222222222222222222222222222222222222222";
const base = { radarRateLimit: 30, decodeRateLimit: 120, trustProxy: 0, webDist: null };
const EMPTY: BalancesResponse = { eth: "0", ethFormatted: "0", tokens: [] };

const tokenAt = (i: number): string => `0x${i.toString(16).padStart(40, "0")}`;

/** Only the wallet service is used by these routes. */
function appWith(wallet: Partial<WalletApi>, featureRateLimits?: { wallet: number }) {
  const services = {
    wallet: {
      balances: async () => EMPTY,
      tokenBalance: async (_owner: Address, token: Address) => ({ token, decimals: 18, balance: "0" }),
      txStatus: async () => ({ status: "unknown", block: null, gasUsed: null }),
      ...wallet,
    },
  } as unknown as Services;
  return buildApp({ ...base, services, featureRateLimits });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/wallet/:address/balances", () => {
  it("passes extra tokens deduplicated and checksummed, and caches per address and token set", async () => {
    const seen: (readonly Address[] | undefined)[] = [];
    const app = await appWith({ balances: async (_owner, extra) => (seen.push(extra), EMPTY) });
    const list = `${TOKEN.toUpperCase().replace("0X", "0x")}, ${TOKEN},${tokenAt(1)}`;
    expect((await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balances?tokens=${encodeURIComponent(list)}` })).statusCode).toBe(200);
    expect(seen).toEqual([[getAddress(tokenAt(1)), getAddress(TOKEN)]]);
    // Same set in another order and case: served from the same entry.
    await app.inject({ method: "GET", url: `/api/wallet/${OWNER.toLowerCase()}/balances?tokens=${tokenAt(1)},${TOKEN}` });
    expect(seen).toHaveLength(1);
    // No list: its own entry, with no extra tokens.
    await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balances` });
    expect(seen).toEqual([[getAddress(tokenAt(1)), getAddress(TOKEN)], []]);
  });

  it("keeps the first 50 extra tokens and refuses malformed lists", async () => {
    const seen: (readonly Address[] | undefined)[] = [];
    const app = await appWith({ balances: async (_owner, extra) => (seen.push(extra), EMPTY) });
    const many = Array.from({ length: 60 }, (_, i) => tokenAt(i + 1)).join(",");
    expect((await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balances?tokens=${many}` })).statusCode).toBe(200);
    expect(seen[0]).toHaveLength(50);
    expect((await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balances?tokens=0x12,${TOKEN}` })).json()).toEqual({ error: { code: "error_invalid_request", params: {} } });
    const tooMany = Array.from({ length: 101 }, (_, i) => tokenAt(i + 1)).join(",");
    expect((await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balances?tokens=${tooMany}` })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balances?fresh=yes` })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/wallet/0x12/balances" })).statusCode).toBe(400);
  });

  it("serves stale balances at once after 60 s and refreshes them in the background", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_765_280_000_000);
    let calls = 0;
    const app = await appWith({ balances: async () => ({ ...EMPTY, eth: String(++calls) }) });
    const get = async (query = "") => (await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balances${query}` })).json() as BalancesResponse;
    expect((await get()).eth).toBe("1");
    vi.setSystemTime(1_765_280_000_000 + 59_000);
    expect((await get()).eth).toBe("1");
    expect(calls).toBe(1);
    vi.setSystemTime(1_765_280_000_000 + 61_000);
    expect((await get()).eth).toBe("1");
    expect(calls).toBe(2);
    expect((await get()).eth).toBe("2");
    // fresh=1 waits for a new read once the cached one is 5 s old.
    vi.setSystemTime(1_765_280_000_000 + 64_000);
    expect((await get("?fresh=1")).eth).toBe("2");
    vi.setSystemTime(1_765_280_000_000 + 67_000);
    expect((await get("?fresh=1")).eth).toBe("3");
  });

  it("keeps serving the last balances when a refresh fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_765_280_000_000);
    let fail = false;
    const app = await appWith({
      balances: async () => {
        if (fail) throw new ApiFailure(503, "error_upstream_unavailable");
        return { ...EMPTY, eth: "7" };
      },
    });
    expect((await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balances` })).json()).toMatchObject({ eth: "7" });
    fail = true;
    vi.setSystemTime(1_765_280_000_000 + 120_000);
    const res = await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balances` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ eth: "7" });
    // A cold address has nothing to fall back on: the error is answered.
    const cold = await app.inject({ method: "GET", url: `/api/wallet/${TOKEN}/balances` });
    expect(cold.statusCode).toBe(503);
    expect(cold.json()).toEqual({ error: { code: "error_upstream_unavailable", params: {} } });
  });
});

describe("GET /api/wallet/:address/balance/:token", () => {
  it("validates both addresses and answers one checksummed token balance", async () => {
    const seen: [Address, Address][] = [];
    const app = await appWith({ tokenBalance: async (owner, token) => (seen.push([owner, token]), { token, decimals: 6, balance: "42" }) });
    const ok = await app.inject({ method: "GET", url: `/api/wallet/${OWNER.toLowerCase()}/balance/${TOKEN}` });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(ok.json()).toEqual({ token: getAddress(TOKEN), decimals: 6, balance: "42" });
    expect(seen).toEqual([[getAddress(OWNER), getAddress(TOKEN)]]);
    await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balance/${TOKEN}` });
    expect(seen).toHaveLength(1);
    expect((await app.inject({ method: "GET", url: `/api/wallet/${OWNER}/balance/0x12` })).json()).toEqual({ error: { code: "error_invalid_address", params: {} } });
    expect((await app.inject({ method: "GET", url: `/api/wallet/0x12/balance/${TOKEN}` })).statusCode).toBe(400);
  });

  it("maps service failures and rate limits like the other wallet routes", async () => {
    const app = await appWith(
      {
        tokenBalance: async () => {
          throw new ApiFailure(404, "error_not_found");
        },
      },
      { wallet: 2 },
    );
    const url = `/api/wallet/${OWNER}/balance/${TOKEN}`;
    expect((await app.inject({ method: "GET", url })).json()).toEqual({ error: { code: "error_not_found", params: {} } });
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
    const limited = await app.inject({ method: "GET", url });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: { code: "error_rate_limited" } });
  });
});
