import { describe, expect, it } from "vitest";
import { encodeAbiParameters, parseAbiItem, toEventSelector, type Address, type Hex, type PublicClient } from "viem";
import { bucketCandles, createCandles, swapPoint } from "../src/launchpad/candles";
import { SWAP_EVENT, V4 } from "../src/launchpad/contracts";
import type { FeedCandle, LaunchpadFeed } from "../src/launchpad/feed";
import type { CandleContext } from "../src/launchpad/indexer";
import { sqrtPriceAtTick, tokenPriceInPair } from "../src/launchpad/pool";
import type { ChainLog, LogsClient } from "../src/logs/client";
import { ApiFailure } from "../src/routing";

const TOKEN = "0x2222222222222222222222222222222222222222";
const POOL = "0x10CC6BD38112cAc182db90B6a71d8Bb5939526bA";
const POOL_ID: Hex = `0x${"c9".repeat(32)}`;
const SENDER: Hex = `0x${"0".repeat(24)}${"18".repeat(20)}`;
const V3_SWAP = toEventSelector(parseAbiItem("event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)"));

const v4Context: CandleContext = { address: TOKEN, tokenDecimals: 18, pairDecimals: 18, pairEth: 1, tokenIsFirst: false, swaps: { kind: "v4", poolId: POOL_ID } };
const v3Context: CandleContext = { address: TOKEN, tokenDecimals: 18, pairDecimals: 18, pairEth: 1, tokenIsFirst: true, swaps: { kind: "v3", pool: POOL } };

function v4Swap(tick: number, ethIn: bigint, block = 900n, time: number | null = 1_765_300_100): ChainLog {
  return {
    address: V4.poolManager,
    topics: [toEventSelector(SWAP_EVENT), POOL_ID, SENDER],
    data: encodeAbiParameters([{ type: "int128" }, { type: "int128" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }, { type: "uint24" }], [-ethIn, 5n * 10n ** 26n, sqrtPriceAtTick(tick), 10n ** 20n, tick, 0]),
    blockNumber: block,
    blockTimestamp: time,
    transactionHash: `0x${"ab".repeat(32)}`,
    logIndex: 0,
  };
}

function candleDeps(overrides: { feed?: LaunchpadFeed | null; logs?: Partial<LogsClient>; client?: Partial<PublicClient>; context?: CandleContext | null } = {}) {
  return {
    feed: overrides.feed ?? null,
    logs: (overrides.logs ?? {}) as LogsClient,
    client: (overrides.client ?? {}) as PublicClient,
    context: () => (overrides.context === undefined ? v4Context : overrides.context),
  };
}

describe("candle buckets", () => {
  it("groups points by bucket and opens each bucket at the previous close", () => {
    const candles = bucketCandles(
      [
        { t: 400, price: 1.5, volume: 1 },
        { t: 0, price: 1, volume: 1 },
        { t: 350, price: 3, volume: 2 },
        { t: 100, price: 2, volume: 0.5 },
        { t: 200, price: 0, volume: 9 },
        { t: 250, price: Number.NaN, volume: 9 },
      ],
      300,
    );
    expect(candles).toEqual([
      { t: 0, o: 1, h: 2, l: 1, c: 2, v: 1.5 },
      { t: 300, o: 2, h: 3, l: 1.5, c: 1.5, v: 3 },
    ]);
  });
});

describe("swap logs", () => {
  it("prices a v4 swap of the pool in ETH with the pair-side volume", () => {
    const point = swapPoint(v4Swap(190_000, 2n * 10n ** 18n), v4Context, 1000);
    expect(point?.t).toBe(1000);
    expect(point!.price / tokenPriceInPair(sqrtPriceAtTick(190_000), false, 18, 18)!).toBeCloseTo(1, 9);
    expect(point?.volume).toBe(2);
    expect(swapPoint(v4Swap(190_000, 1n), { ...v4Context, swaps: { kind: "v4", poolId: `0x${"11".repeat(32)}` } }, 1000)).toBeNull();
    expect(swapPoint(v4Swap(190_000, 1n), { ...v4Context, pairEth: null }, 1000)).toBeNull();
  });

  it("prices a concentrated-liquidity swap only from its own pool", () => {
    const log: ChainLog = {
      address: POOL,
      topics: [V3_SWAP, SENDER, SENDER],
      data: encodeAbiParameters([{ type: "int256" }, { type: "int256" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }], [10n ** 24n, -(3n * 10n ** 17n), sqrtPriceAtTick(-104_000), 10n ** 20n, -104_000]),
      blockNumber: 1n,
      blockTimestamp: 5,
      transactionHash: `0x${"cd".repeat(32)}`,
      logIndex: 1,
    };
    const point = swapPoint(log, v3Context, 5);
    expect(point!.price / tokenPriceInPair(sqrtPriceAtTick(-104_000), true, 18, 18)!).toBeCloseTo(1, 9);
    expect(point?.volume).toBeCloseTo(0.3, 12);
    expect(swapPoint({ ...log, address: "0x9999999999999999999999999999999999999999" }, v3Context, 5)).toBeNull();
  });
});

describe("candle service", () => {
  it("converts feed candles to ETH and caches them per timeframe", async () => {
    let calls = 0;
    const raw: FeedCandle[] = [{ time: 300, open: 2e-5, high: 4e-5, low: 1e-5, close: 3e-5, volume: 10 }];
    const feed = {
      candles: async (address: Address, interval: string, limit: number) => {
        calls += 1;
        expect([address, interval, limit]).toEqual([TOKEN, "1h", 168]);
        return raw;
      },
    } as unknown as LaunchpadFeed;
    const candles = createCandles(candleDeps({ feed, context: { ...v4Context, pairEth: 0.5 } }));
    const first = await candles(TOKEN, "1h");
    expect(first).toEqual({ tf: "1h", source: "feed", candles: [{ t: 300, o: 1e-5, h: 2e-5, l: 5e-6, c: 1.5e-5, v: 5 }] });
    await candles(TOKEN, "1h");
    expect(calls).toBe(1);
  });

  it("falls back to the pool's swap logs when the feed fails", async () => {
    const feed = { candles: async () => Promise.reject(new Error("down")) } as unknown as LaunchpadFeed;
    const logs = {
      head: async () => 1_000n,
      step: async (_query: unknown, cursor: bigint, bound: bigint) => ({ from: bound, to: cursor, logs: [v4Swap(190_000, 10n ** 18n, 990n, 600), v4Swap(189_000, 10n ** 18n, 995n, 650)] }),
    };
    const result = await createCandles(candleDeps({ feed, logs }))(TOKEN, "5m");
    expect(result?.source).toBe("chain");
    expect(result?.candles).toHaveLength(1);
    expect(result?.candles[0]).toMatchObject({ t: 600, v: 2 });
    expect(result!.candles[0]!.c).toBeGreaterThan(result!.candles[0]!.o);
  });

  it("interpolates block times when the logs carry none", async () => {
    const logs = { head: async () => 1_000n, step: async (_q: unknown, cursor: bigint, bound: bigint) => ({ from: bound, to: cursor, logs: [v4Swap(190_000, 10n ** 18n, 500n, null)] }) };
    const client = { getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: blockNumber === 500n ? 10_000n : 10_050n }) } as unknown as Partial<PublicClient>;
    const result = await createCandles(candleDeps({ logs, client }))(TOKEN, "1d");
    expect(result?.candles.map((c) => c.t)).toEqual([0]);
  });

  it("answers null for unknown tokens, empty for a curve and 503 when the chain fails", async () => {
    expect(await createCandles(candleDeps({ context: null }))(TOKEN, "5m")).toBeNull();
    expect(await createCandles(candleDeps({ context: { ...v4Context, swaps: null } }))(TOKEN, "5m")).toEqual({ tf: "5m", source: "chain", candles: [] });
    const logs = { head: async () => Promise.reject(new Error("refused")) };
    const error = await createCandles(candleDeps({ logs }))(TOKEN, "5m").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiFailure);
    expect((error as ApiFailure).status).toBe(503);
  });
});
