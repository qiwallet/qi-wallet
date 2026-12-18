import { decodeAbiParameters, parseAbiItem, toEventSelector, type Address, type PublicClient } from "viem";
import { TtlCache } from "../cache";
import { ApiFailure } from "../routing";
import type { ChainLog, LogQuery, LogsClient } from "../logs/client";
import { SWAP_EVENT, V4 } from "./contracts";
import type { LaunchpadFeed } from "./feed";
import type { CandleContext } from "./indexer";
import { tokenPriceInPair } from "./pool";
import type { Candle, CandlesResponse, CandleTimeframe } from "./types";

const TIMEFRAME_SECONDS: Record<CandleTimeframe, number> = { "5m": 300, "1h": 3_600, "1d": 86_400 };
/** Buckets asked from the feed: a day of 5-minute candles, a week of hourly, a year of daily. */
const FEED_LIMIT: Record<CandleTimeframe, number> = { "5m": 288, "1h": 168, "1d": 365 };
const CACHE_MS: Record<CandleTimeframe, number> = { "5m": 5 * 60_000, "1h": 15 * 60_000, "1d": 60 * 60_000 };
/** Chain fallback window in blocks at about ten blocks a second, read within a request budget. */
const CHAIN_WINDOW: Record<CandleTimeframe, bigint> = { "5m": 864_000n, "1h": 1_728_000n, "1d": 6_048_000n };
const CHAIN_REQUESTS = 8;

const V3_SWAP_EVENT = parseAbiItem("event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)");
const V4_SWAP_TOPIC = toEventSelector(SWAP_EVENT);
const V3_SWAP_TOPIC = toEventSelector(V3_SWAP_EVENT);

export interface PricePoint {
  /** Unix seconds. */
  t: number;
  /** ETH per whole token. */
  price: number;
  /** ETH traded. */
  volume: number;
}

/** OHLC buckets from time-ordered points; each bucket opens at the previous close when there is one. */
export function bucketCandles(points: readonly PricePoint[], seconds: number): Candle[] {
  const out: Candle[] = [];
  const sorted = [...points].sort((a, b) => a.t - b.t);
  for (const p of sorted) {
    if (!(p.price > 0) || !Number.isFinite(p.price)) continue;
    const t = Math.floor(p.t / seconds) * seconds;
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, p.price);
      last.l = Math.min(last.l, p.price);
      last.c = p.price;
      last.v += p.volume;
      continue;
    }
    const open = last ? last.c : p.price;
    out.push({ t, o: open, h: Math.max(open, p.price), l: Math.min(open, p.price), c: p.price, v: p.volume });
  }
  return out;
}

const significant = (n: number): number => Number(n.toPrecision(8));

function rounded(candles: readonly Candle[]): Candle[] {
  return candles.map((c) => ({ t: c.t, o: significant(c.o), h: significant(c.h), l: significant(c.l), c: significant(c.c), v: significant(c.v) }));
}

/** Price and pair-side volume of one swap log; null for a log that is not a swap of the pool. */
export function swapPoint(log: ChainLog, context: CandleContext, time: number): PricePoint | null {
  if (!context.swaps || context.pairEth === null || context.pairDecimals === null) return null;
  try {
    let sqrtPriceX96: bigint;
    let pairAmount: bigint;
    if (context.swaps.kind === "v4") {
      if (log.topics[0] !== V4_SWAP_TOPIC || log.topics[1]?.toLowerCase() !== context.swaps.poolId.toLowerCase()) return null;
      const [amount0, amount1, sqrt] = decodeAbiParameters([{ type: "int128" }, { type: "int128" }, { type: "uint160" }], log.data);
      sqrtPriceX96 = sqrt;
      pairAmount = context.tokenIsFirst ? amount1 : amount0;
    } else {
      if (log.topics[0] !== V3_SWAP_TOPIC || log.address.toLowerCase() !== context.swaps.pool.toLowerCase()) return null;
      const [amount0, amount1, sqrt] = decodeAbiParameters([{ type: "int256" }, { type: "int256" }, { type: "uint160" }], log.data);
      sqrtPriceX96 = sqrt;
      pairAmount = context.tokenIsFirst ? amount1 : amount0;
    }
    const price = tokenPriceInPair(sqrtPriceX96, context.tokenIsFirst, context.tokenDecimals, context.pairDecimals);
    if (price === null) return null;
    const volume = (Number(pairAmount < 0n ? -pairAmount : pairAmount) / 10 ** context.pairDecimals) * context.pairEth;
    return { t: time, price: price * context.pairEth, volume };
  } catch {
    return null;
  }
}

export interface CandleDeps {
  feed: LaunchpadFeed | null;
  logs: LogsClient;
  client: PublicClient;
  context: (token: Address) => CandleContext | null;
}

/**
 * Candles for a listed token: from the launchpad feed when it is configured and answers, else
 * built from the pool's swap logs over a recent window. Cached per token and timeframe.
 */
export function createCandles(deps: CandleDeps): (token: Address, tf: CandleTimeframe) => Promise<CandlesResponse | null> {
  const caches: Record<CandleTimeframe, TtlCache<CandlesResponse>> = {
    "5m": new TtlCache(CACHE_MS["5m"], 2000),
    "1h": new TtlCache(CACHE_MS["1h"], 2000),
    "1d": new TtlCache(CACHE_MS["1d"], 2000),
  };

  async function fromFeed(feed: LaunchpadFeed, context: CandleContext, tf: CandleTimeframe): Promise<CandlesResponse | null> {
    if (context.pairEth === null) return null;
    const pairEth = context.pairEth;
    const raw = await feed.candles(context.address, tf, FEED_LIMIT[tf]);
    const candles = raw.map((c) => ({ t: c.time, o: c.open * pairEth, h: c.high * pairEth, l: c.low * pairEth, c: c.close * pairEth, v: c.volume * pairEth }));
    return { tf, source: "feed", candles: rounded(candles) };
  }

  async function fromChain(context: CandleContext, tf: CandleTimeframe): Promise<CandlesResponse> {
    const empty: CandlesResponse = { tf, source: "chain", candles: [] };
    if (!context.swaps || context.pairEth === null) return empty;
    const query: LogQuery = context.swaps.kind === "v4" ? { address: V4.poolManager, topics: [V4_SWAP_TOPIC, context.swaps.poolId] } : { address: context.swaps.pool, topics: [V3_SWAP_TOPIC] };
    const head = await deps.logs.head();
    const bound = head > CHAIN_WINDOW[tf] ? head - CHAIN_WINDOW[tf] : 0n;
    const logs: ChainLog[] = [];
    let cursor = head;
    for (let i = 0; i < CHAIN_REQUESTS && cursor >= bound; i += 1) {
      const step = await deps.logs.step(query, cursor, bound, "backward");
      logs.push(...step.logs);
      cursor = step.from - 1n;
    }
    if (logs.length === 0) return empty;
    const times = await blockTimes(logs, head);
    const points: PricePoint[] = [];
    for (const log of logs) {
      const point = swapPoint(log, context, times(log));
      if (point) points.push(point);
    }
    return { tf, source: "chain", candles: rounded(bucketCandles(points, TIMEFRAME_SECONDS[tf])) };
  }

  /** Log time from the log itself, else interpolated between the oldest log block and the head. */
  async function blockTimes(logs: readonly ChainLog[], head: bigint): Promise<(log: ChainLog) => number> {
    if (logs.every((l) => l.blockTimestamp !== null)) return (log) => log.blockTimestamp!;
    const oldest = logs.reduce((min, l) => (l.blockNumber < min ? l.blockNumber : min), head);
    const [a, b] = await Promise.all([deps.client.getBlock({ blockNumber: oldest }), deps.client.getBlock({ blockNumber: head })]);
    const span = Number(head - oldest) || 1;
    const rate = (Number(b.timestamp) - Number(a.timestamp)) / span;
    return (log) => log.blockTimestamp ?? Math.round(Number(a.timestamp) + Number(log.blockNumber - oldest) * rate);
  }

  return async (token, tf) => {
    const context = deps.context(token);
    if (!context) return null;
    return caches[tf].get(token, async () => {
      if (deps.feed) {
        try {
          const fed = await fromFeed(deps.feed, context, tf);
          if (fed) return fed;
        } catch {
          // The feed is optional: fall through to the chain.
        }
      }
      try {
        return await fromChain(context, tf);
      } catch {
        throw new ApiFailure(503, "error_upstream_unavailable");
      }
    });
  };
}

