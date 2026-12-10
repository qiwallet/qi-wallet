import { decodeFunctionResult, encodeFunctionData, getAddress, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { z } from "zod";
import { errorKind, type Logger } from "@qi/core";
import { LogsRpcError, type ChainLog, type LogsClient } from "../logs/client";
import { aggregate, decoded, type Call } from "../multicall";
import { readJsonFile, ThrottledWriter } from "../persist";
import { sleep } from "../sleep";
import { ASSETS, FACTORY_ABI, LAUNCH_TOKEN_ABI, ZERO_ADDRESS } from "./contracts";
import type { FeedItem } from "./feed";
import { curveProgress, decodeMarket, marketCalls, pairLiquidity, spotPrice, type MarketState, type MarketTarget } from "./market";
import { cleanDescription, cleanName, cleanSymbol, normalizeLogo, normalizeSocials, SOCIAL_KEYS, type Socials } from "./metadata";
import { poolIdOf, type PoolKey } from "./pool";
import type { IndexingStatus, LaunchpadHealth, TokenDetailResponse, TokenListResponse, TokenSort, TokenStage, TokenSummary, VersionCounts } from "./types";
import { decodeLaunch, EARLIEST_DEPLOY_BLOCK, FACTORY_ADDRESSES, factoryOf, factoryPoolKey, LAUNCH_FACTORIES, LAUNCH_TOPICS, LAUNCHPAD_TOKEN, type LaunchFactory, type LaunchRecord } from "./venues";

const TAIL_MS = 3_000;
/** Chain reads for the top tokens, viewed tokens and tokens the feed saw trade. */
const HOT_MS = 12_000;
/** Every other token is read at least this often. */
const COLD_CYCLE_MS = 10 * 60_000;
const HOT_COUNT = 120;
const MIN_COLD_SLICE = 50;
const UNREAD_PER_TICK = 300;
const VIEW_MS = 3 * 60_000;
const ACTIVE_S = 30 * 60;
/** A chain read younger than this wins over the feed. */
const CHAIN_FRESH_MS = 30_000;
const FEED_STALE_MS = 10 * 60_000;
const PAIR_USD_STALE_MS = 30 * 60_000;
const PACE_MS = 150;
const QUICK_RETRIES = 12;
const MAX_BACKOFF_MS = 60_000;
const META_BATCH = 25;
const META_MAX_ATTEMPTS = 6;
const TIMESTAMP_BATCH = 40;
const SNAPSHOT_MS = 5 * 60_000;
const MAX_SNAPSHOTS = 16;
const SNAPSHOT_TOKENS = 3_000;
const HOUR_MS = 60 * 60_000;
const CHANGE_WINDOW_MS = 15 * 60_000;
const SAVE_INTERVAL_MS = 30_000;
const BALANCE_TOP = 2_000;
const BALANCE_NEWEST = 1_000;
const VERIFY_QUEUE_MAX = 2_000;
const VERIFY_RETRY_MS = 60_000;
const VERIFY_MAX_TRIES = 3;
const REJECT_MS = 60 * 60_000;

const ERC20_DECIMALS_ABI = parseAbi(["function decimals() view returns (uint8)"]);

interface TokenMeta {
  name: string;
  symbol: string;
  decimals: number;
  totalSupply: string;
  logo: string | null;
  description: string;
  socials: Socials;
  /** Launch hook read from the factory; instant launches only. */
  hook: Address | null;
}

interface FeedQuote {
  priceEth: number | null;
  circulating: number | null;
  lastTradeAt: number | null;
  socials: Socials | null;
  at: number;
}

interface IndexedToken extends LaunchRecord {
  meta: TokenMeta | null;
  market: MarketState | null;
  key: PoolKey | null;
  poolId: Hex | null;
  feed: FeedQuote | null;
  attempts: number;
  retryAt: number;
  viewedAt: number;
}

interface Snapshot {
  at: number;
  prices: Map<string, number>;
}

/** Pool state for quoting and swapping a listed token. */
export interface TradableToken {
  address: Address;
  key: PoolKey;
  sqrtPriceX96: bigint;
  pairToken: Address;
}

/** A listed token with what a balance view needs. */
export interface BalanceToken {
  address: Address;
  symbol: string;
  name: string;
  logo: string | null;
  decimals: number;
  priceEth: number | null;
}

/** What the candle builder needs about a listed token. */
export interface CandleContext {
  address: Address;
  tokenDecimals: number;
  pairDecimals: number | null;
  /** ETH per whole pair unit; null while unknown. */
  pairEth: number | null;
  tokenIsFirst: boolean;
  /** Where swap logs are emitted; null on a curve. */
  swaps: { kind: "v4"; poolId: Hex } | { kind: "v3"; pool: Address } | null;
}

const Digits = z.string().regex(/^[0-9]+$/);
const StoredAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((a) => getAddress(a.toLowerCase()));
const StoredSocials = z.object(Object.fromEntries(SOCIAL_KEYS.map((k) => [k, z.string().max(512).optional()])) as Record<(typeof SOCIAL_KEYS)[number], z.ZodOptional<z.ZodString>>);
const StoredMeta = z.object({
  name: z.string().max(64),
  symbol: z.string().max(24),
  decimals: z.number().int().min(0).max(36),
  totalSupply: Digits,
  logo: z.string().max(512).nullable(),
  description: z.string().max(1000),
  socials: StoredSocials,
  hook: StoredAddress.nullable(),
});
const At = z.number().nonnegative();
const StoredMarket = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("v4"), sqrtPriceX96: Digits, tick: z.number().int(), liquidity: Digits, fullRange: z.boolean().optional(), at: At }),
  z.object({ kind: z.literal("v3"), sqrtPriceX96: Digits, tick: z.number().int(), liquidity: Digits, pairBalance: Digits, at: At }),
  z.object({ kind: z.literal("curve"), tokenReserve: Digits, quoteReserve: Digits, realQuote: Digits, threshold: Digits, graduated: z.boolean(), at: At }),
]);
const StoredSnapshots = z.array(z.object({ at: z.number().nonnegative(), prices: z.record(z.string(), z.number().positive()) })).max(MAX_SNAPSHOTS);
const StoredToken = z.object({
  address: StoredAddress,
  factory: StoredAddress,
  deployer: StoredAddress,
  pairToken: StoredAddress,
  createdBlock: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative().nullable(),
  curve: StoredAddress.nullable(),
  pool: StoredAddress.nullable(),
  startTick: z.number().int().nullable(),
  positionId: Digits.nullable(),
  meta: StoredMeta.nullable(),
  market: StoredMarket.nullable(),
});
const StoredIndex = z.object({
  version: z.literal(2),
  low: Digits,
  high: Digits,
  pairDecimals: z.record(z.string().regex(/^0x[0-9a-f]{40}$/), z.number().int().min(0).max(36)),
  tokens: z.array(StoredToken).max(500_000),
  snapshots: StoredSnapshots,
});
/** The first saved format: instant launches of the V3 factory only. */
const StoredIndexV1 = z.object({
  version: z.literal(1),
  high: Digits,
  tokens: z
    .array(
      z.object({
        address: StoredAddress,
        deployer: StoredAddress,
        pairToken: StoredAddress,
        createdBlock: z.number().int().nonnegative(),
        createdAt: z.number().int().nonnegative().nullable(),
        positionId: Digits,
        startTick: z.number().int(),
        meta: StoredMeta.extend({ hook: StoredAddress }).nullable(),
        pool: z.object({ sqrtPriceX96: Digits, tick: z.number().int(), liquidity: Digits }).nullable(),
      }),
    )
    .max(500_000),
  snapshots: StoredSnapshots,
});

const INSTANT_FACTORY: Address = (() => {
  const factory = LAUNCH_FACTORIES.find((f) => f.kind === "instant");
  if (!factory) throw new Error("no instant launch factory registered");
  return factory.address;
})();

function significant(value: number | null, digits = 6): number | null {
  return value === null || !Number.isFinite(value) ? null : Number(value.toPrecision(digits));
}

const lower = (a: string): string => a.toLowerCase();
const isEthLike = (pair: Address): boolean => lower(pair) === ZERO_ADDRESS || lower(pair) === lower(ASSETS.weth);

/** Percent change against the snapshot closest to one hour before `now`, within a quarter hour. */
export function changeOverHour(snapshots: readonly { at: number; prices: ReadonlyMap<string, number> }[], key: string, current: number | null, now: number): number | null {
  if (current === null) return null;
  let best: { distance: number; price: number } | null = null;
  for (const s of snapshots) {
    const distance = Math.abs(now - HOUR_MS - s.at);
    const price = s.prices.get(key);
    if (distance > CHANGE_WINDOW_MS || price === undefined || price <= 0) continue;
    if (!best || distance < best.distance) best = { distance, price };
  }
  return best ? Number((((current - best.price) / best.price) * 100).toFixed(2)) : null;
}

const COMPARATORS: Record<TokenSort, (a: TokenSummary, b: TokenSummary) => number> = {
  new: (a, b) => b.createdBlock - a.createdBlock,
  top: (a, b) => (b.marketCapEth ?? -1) - (a.marketCapEth ?? -1) || b.createdBlock - a.createdBlock,
  movers: (a, b) => (b.change1h === null ? -1 : Math.abs(b.change1h)) - (a.change1h === null ? -1 : Math.abs(a.change1h)) || (b.marketCapEth ?? -1) - (a.marketCapEth ?? -1),
};

export interface IndexerOptions {
  client: PublicClient;
  logs: LogsClient;
  multicall3: Address;
  logger: Logger;
  /** `${DATA_DIR}/launchpad.json`, or null to keep the index in memory only. */
  dataFile: string | null;
  /** Current USD per ETH, used to price USDG pairs; null while unknown. */
  ethUsd?: () => number | null;
  now?: () => number;
}

/**
 * Discovers launches from the creation events of every launchpad factory (backfill toward the
 * earliest deploy block plus a tail of new blocks), loads token metadata, and reads prices from
 * pools and curves: the top of the list every few seconds, the rest in a slow rotation. Prices
 * from the launchpad's public feed are merged in; the chain decides which tokens exist. Every
 * failure is retried with backoff; whatever is indexed keeps being served.
 */
export class LaunchpadIndexer {
  private readonly tokens = new Map<string, IndexedToken>();
  /** Lowercased v4 pool id to its token, for every token whose pool key is known. */
  private readonly pools = new Map<string, IndexedToken>();
  private readonly pairDecimals = new Map<string, number>();
  private readonly pairUsd = new Map<string, { value: number; at: number }>();
  private feedEthUsd: { value: number; at: number } | null = null;
  private feedAt: number | null = null;
  private readonly verify = new Map<string, { factory: LaunchFactory; block: bigint; tries: number; at: number }>();
  private readonly rejected = new Map<string, number>();
  private snapshots: Snapshot[] = [];
  private low: bigint | null = null;
  private high: bigint | null = null;
  private nextTailAt = 0;
  private updatedAt: number | null = null;
  private view: TokenSummary[] | null = null;
  private readonly sorted = new Map<TokenSort, TokenSummary[]>();
  private coldOrder: string[] = [];
  private coldCursor = 0;
  private metaRunning = false;
  private readonly controller = new AbortController();
  private running: Promise<void> | null = null;
  private readonly writer: ThrottledWriter | null;
  private readonly now: () => number;

  constructor(private readonly options: IndexerOptions) {
    this.now = options.now ?? Date.now;
    this.writer = options.dataFile
      ? new ThrottledWriter(options.dataFile, () => this.serialize(), SAVE_INTERVAL_MS, (error) => options.logger.warn({ kind: errorKind(error) }, "launchpad index save failed"))
      : null;
    this.add(LAUNCHPAD_TOKEN);
  }

  start(): void {
    if (this.running) return;
    this.running = this.run().catch((error: unknown) => this.options.logger.error({ kind: errorKind(error) }, "launchpad indexer stopped"));
  }

  async stop(): Promise<void> {
    this.controller.abort();
    await this.running;
    await this.writer?.flush();
  }

  health(): LaunchpadHealth {
    const status = this.indexing();
    return { count: status.count, done: status.done, latestBlock: status.latestBlock, byVersion: status.byVersion, feedAt: this.feedAt };
  }

  indexing(): IndexingStatus {
    const byVersion: VersionCounts = { v1: 0, v2: 0, v3: 0 };
    for (const t of this.tokens.values()) {
      const version = factoryOf(t.factory)?.version;
      if (version) byVersion[`v${version}`] += 1;
    }
    return {
      done: this.low !== null && this.low <= EARLIEST_DEPLOY_BLOCK,
      scannedFrom: this.low === null || this.high === null || this.low > this.high ? null : Number(this.low),
      latestBlock: this.high === null ? null : Number(this.high),
      count: this.tokens.size,
      byVersion,
    };
  }

  currentEthUsd(): number | null {
    return this.options.ethUsd?.() ?? null;
  }

  /**
   * Whether a pool id belongs to an indexed launch paired with native ETH (ETH is then currency0).
   * Null when the pool is not indexed yet and the backfill has not finished, so the answer may
   * still change.
   */
  isEthLaunchPool(poolId: Hex): boolean | null {
    const token = this.pools.get(lower(poolId));
    if (token) return token.pairToken === ZERO_ADDRESS;
    return this.indexing().done ? false : null;
  }

  list(query: { sort: TokenSort; q?: string; limit: number; offset: number }): TokenListResponse {
    const needle = query.q?.trim().toLowerCase() ?? "";
    const sorted = needle
      ? this.summaries()
          .filter((t) => lower(t.address).startsWith(needle) || t.name.toLowerCase().includes(needle) || t.symbol.toLowerCase().includes(needle))
          .sort(COMPARATORS[query.sort])
      : this.sortedBy(query.sort);
    return {
      updatedAt: this.updatedAt,
      ethUsd: significant(this.currentEthUsd()),
      indexing: this.indexing(),
      total: sorted.length,
      tokens: sorted.slice(query.offset, query.offset + query.limit),
    };
  }

  /** True when the token was admitted from a verified launch event of a known launchpad factory. */
  isLaunched(address: Address): boolean {
    return this.tokens.has(lower(address));
  }

  /** Launch block of a listed token, or null for any other address. */
  launchBlock(address: Address): number | null {
    return this.tokens.get(lower(address))?.createdBlock ?? null;
  }

  /** The largest listed tokens by market cap. */
  topAddresses(count: number): Address[] {
    return this.sortedBy("top")
      .slice(0, count)
      .map((s) => s.address);
  }

  /** The logo URL recorded for a listed token (its own logo(), else the feed's image), or null. */
  logoSource(address: Address): string | null {
    return this.tokens.get(lower(address))?.meta?.logo ?? null;
  }

  /** Detail of a listed token; also keeps its price on the fast refresh for a few minutes. */
  detail(address: Address): TokenDetailResponse | null {
    const token = this.tokens.get(lower(address));
    if (!token?.meta) return null;
    token.viewedAt = this.now();
    const summary = this.summaries().find((s) => s.address === token.address);
    if (!summary) return null;
    // A curve launch has no pool until it graduates.
    const key = summary.stage === "pool" ? token.key : null;
    return {
      ...summary,
      description: token.meta.description,
      // Links come from the launch page the feed mirrors; the strings in the token contract can be
      // stale or stored in another order by older launchpad versions.
      socials: token.feed?.socials ?? {},
      poolKey: key,
      poolId: key ? token.poolId : null,
      hook: key?.hooks ?? null,
      decimals: token.meta.decimals,
      totalSupply: token.meta.totalSupply,
      updatedAt: this.updatedAt,
      ethUsd: significant(this.currentEthUsd()),
    };
  }

  tradable(address: Address): TradableToken | null {
    const token = this.tokens.get(lower(address));
    if (!token || !this.isTradable(token) || !token.key || token.market?.kind !== "v4") return null;
    return { address: token.address, key: token.key, sqrtPriceX96: BigInt(token.market.sqrtPriceX96), pairToken: token.pairToken };
  }

  /** The tokens a balance view checks: the largest by market cap and the newest. */
  balanceTokens(): BalanceToken[] {
    const picked = new Map<string, TokenSummary>();
    for (const s of this.sortedBy("top").slice(0, BALANCE_TOP)) picked.set(lower(s.address), s);
    for (const s of this.sortedBy("new").slice(0, BALANCE_NEWEST)) picked.set(lower(s.address), s);
    const out: BalanceToken[] = [];
    for (const [key, s] of picked) {
      const meta = this.tokens.get(key)?.meta;
      if (meta) out.push({ address: s.address, symbol: s.symbol, name: s.name, logo: s.logo, decimals: meta.decimals, priceEth: s.priceEth });
    }
    return out;
  }

  /** One listed token for a balance view, whatever its rank; null when unknown or its metadata is not read yet. */
  balanceToken(address: Address): BalanceToken | null {
    const token = this.tokens.get(lower(address));
    if (!token?.meta || !factoryOf(token.factory)) return null;
    const { priceEth } = this.observed(token, this.now());
    return { address: token.address, symbol: token.meta.symbol, name: token.meta.name, logo: token.meta.logo, decimals: token.meta.decimals, priceEth: significant(priceEth) };
  }

  candleContext(address: Address): CandleContext | null {
    const token = this.tokens.get(lower(address));
    if (!token?.meta) return null;
    const target = this.target(token);
    return {
      address: token.address,
      tokenDecimals: token.meta.decimals,
      pairDecimals: this.pairDecimalsOf(token.pairToken),
      pairEth: this.pairEth(token.pairToken),
      tokenIsFirst: BigInt(token.address) < BigInt(token.pairToken),
      swaps: target?.kind === "v4" ? { kind: "v4", poolId: target.poolId } : target?.kind === "v3" ? { kind: "v3", pool: target.pool } : null,
    };
  }

  /** Records launches from raw factory logs; returns how many were new. */
  ingest(logs: readonly ChainLog[]): number {
    let added = 0;
    for (const log of logs) {
      const record = decodeLaunch(log);
      if (record && this.add(record)) added += 1;
    }
    if (added > 0) this.changed();
    return added;
  }

  /**
   * Merges a page of the public feed. Prices apply only to tokens the chain index knows with the
   * same factory and pair; unknown launches of a registered factory are queued for a check of
   * their creation event on chain.
   */
  applyFeed(items: readonly FeedItem[], at: number = this.now()): void {
    let filled = false;
    for (const item of items) {
      if (item.pairUsd === null) continue;
      if (isEthLike(item.pairToken)) this.feedEthUsd = { value: item.pairUsd, at };
      else this.pairUsd.set(lower(item.pairToken), { value: item.pairUsd, at });
    }
    for (const item of items) {
      const key = lower(item.address);
      const token = this.tokens.get(key);
      if (!token) {
        this.queueVerify(item);
        continue;
      }
      if (lower(token.factory) !== lower(item.factory) || lower(token.pairToken) !== lower(item.pairToken)) continue;
      const pairEth = isEthLike(item.pairToken) ? 1 : item.pairUsd !== null && this.feedEthUsd ? item.pairUsd / this.feedEthUsd.value : null;
      token.feed = {
        priceEth: item.priceQuote !== null && pairEth !== null ? item.priceQuote * pairEth : null,
        circulating: item.circulating,
        lastTradeAt: item.lastTradeAt,
        socials: item.socials ?? token.feed?.socials ?? null,
        at,
      };
      // The chain stays the first source; the feed fills only what the chain did not give.
      if (token.createdAt === null && item.createdAt !== null) {
        token.createdAt = item.createdAt;
        filled = true;
      }
      if (token.meta && !token.meta.logo && item.logo) {
        token.meta.logo = item.logo;
        filled = true;
      }
    }
    this.feedAt = Math.floor(at / 1000);
    if (filled) this.changed();
    else this.invalidate();
  }

  /** Viewed tokens the feed has not refreshed in the last hot interval. */
  feedWanted(): Address[] {
    const now = this.now();
    const out: Address[] = [];
    for (const t of this.tokens.values()) {
      if (now - t.viewedAt <= VIEW_MS && (!t.feed || now - t.feed.at > HOT_MS)) out.push(t.address);
    }
    return out;
  }

  private add(record: LaunchRecord): boolean {
    const key = lower(record.address);
    if (this.tokens.has(key) || !factoryOf(record.factory)) return false;
    const token: IndexedToken = { ...record, meta: null, market: null, key: null, poolId: null, feed: null, attempts: 0, retryAt: 0, viewedAt: 0 };
    this.tokens.set(key, token);
    this.attachPool(token);
    this.verify.delete(key);
    return true;
  }

  private queueVerify(item: FeedItem): void {
    const key = lower(item.address);
    const factory = factoryOf(item.factory);
    if (!factory || item.launchedBlock === null || this.verify.has(key) || this.verify.size >= VERIFY_QUEUE_MAX) return;
    const until = this.rejected.get(key);
    if (until !== undefined && until > this.now()) return;
    this.verify.set(key, { factory, block: BigInt(item.launchedBlock), tries: 0, at: 0 });
  }

  private async run(): Promise<void> {
    await this.restore();
    const signal = this.controller.signal;
    void this.priceLoop();
    let failures = 0;
    while (!signal.aborted) {
      let wait: number;
      try {
        wait = await this.tick();
        failures = 0;
      } catch (error) {
        failures += 1;
        wait = failures <= QUICK_RETRIES ? PACE_MS * 2 : Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(failures - QUICK_RETRIES, 6));
        if (failures === QUICK_RETRIES + 1 || failures % 25 === 0) this.options.logger.warn({ kind: error instanceof LogsRpcError ? error.reason : errorKind(error), failures }, "launchpad scan retrying");
      }
      await sleep(wait, signal);
    }
  }

  private async tick(): Promise<number> {
    const { logs } = this.options;
    const query = { address: [...FACTORY_ADDRESSES], topics: [[...LAUNCH_TOPICS]] };
    if (this.now() >= this.nextTailAt) {
      const head = await logs.head();
      if (this.high === null || this.low === null) {
        this.high = head;
        this.low = head + 1n;
      }
      if (head > this.high) {
        const step = await logs.step(query, this.high + 1n, head, "forward");
        this.discovered(step.logs);
        this.high = step.to;
        this.changed();
        if (step.to < head) return PACE_MS;
      }
      this.nextTailAt = this.now() + TAIL_MS;
    }
    if (await this.verifyNext()) return PACE_MS;
    if (this.low !== null && this.low > EARLIEST_DEPLOY_BLOCK) {
      const step = await logs.step(query, this.low - 1n, EARLIEST_DEPLOY_BLOCK, "backward");
      this.discovered(step.logs);
      this.low = step.from;
      this.changed();
      if (this.low <= EARLIEST_DEPLOY_BLOCK) this.options.logger.info({ count: this.tokens.size }, "launchpad backfill complete");
      return PACE_MS;
    }
    return Math.max(100, this.nextTailAt - this.now());
  }

  /** Checks one queued feed launch against its creation event; true when a request was made. */
  private async verifyNext(): Promise<boolean> {
    const now = this.now();
    for (const [key, entry] of this.verify) {
      if (entry.at > now) continue;
      try {
        const logs = await this.options.logs.range({ address: entry.factory.address, topics: [entry.factory.topic] }, entry.block, entry.block, 1);
        this.discovered(logs);
        if (!this.tokens.has(key)) this.rejected.set(key, now + REJECT_MS);
        this.verify.delete(key);
      } catch {
        entry.tries += 1;
        entry.at = now + VERIFY_RETRY_MS * entry.tries;
        if (entry.tries >= VERIFY_MAX_TRIES) this.verify.delete(key);
      }
      return true;
    }
    return false;
  }

  private discovered(logs: readonly ChainLog[]): void {
    if (this.ingest(logs) > 0) void this.fillMetadata();
  }

  private async priceLoop(): Promise<void> {
    const signal = this.controller.signal;
    while (!signal.aborted) {
      try {
        await this.refreshTick();
      } catch (error) {
        this.options.logger.warn({ kind: errorKind(error) }, "launchpad price refresh failed");
      }
      await sleep(HOT_MS, signal);
    }
  }

  private async refreshTick(): Promise<void> {
    void this.fillMetadata();
    const hot = this.hotSet();
    await this.refreshMarkets([...hot, ...this.coldSlice(hot)]);
    await this.fillTimestamps(hot);
    this.updatedAt = Math.floor(this.now() / 1000);
    this.takeSnapshot();
    this.changed();
  }

  /** The top of the list, viewed tokens, tokens the feed saw trade recently, and never-read ones. */
  private hotSet(): Set<IndexedToken> {
    const now = this.now();
    const hot = new Set<IndexedToken>();
    for (const s of this.sortedBy("top").slice(0, HOT_COUNT)) {
      const t = this.tokens.get(lower(s.address));
      if (t) hot.add(t);
    }
    let unread = 0;
    for (const t of this.tokens.values()) {
      if (!t.meta) continue;
      const lastTrade = t.feed?.lastTradeAt ?? null;
      if (now - t.viewedAt <= VIEW_MS || (lastTrade !== null && now / 1000 - lastTrade <= ACTIVE_S)) hot.add(t);
      else if (!t.market && unread < UNREAD_PER_TICK) {
        hot.add(t);
        unread += 1;
      }
    }
    return hot;
  }

  /** The next slice of a rotation over every token, sized to cover them all once per cold cycle. */
  private coldSlice(hot: ReadonlySet<IndexedToken>): IndexedToken[] {
    const size = Math.max(MIN_COLD_SLICE, Math.ceil((this.tokens.size * HOT_MS) / COLD_CYCLE_MS));
    const out: IndexedToken[] = [];
    for (let seen = 0; out.length < size && seen < this.tokens.size; seen += 1) {
      if (this.coldCursor >= this.coldOrder.length) {
        this.coldOrder = [...this.tokens.keys()];
        this.coldCursor = 0;
      }
      const t = this.tokens.get(this.coldOrder[this.coldCursor++]!);
      if (t?.meta && !hot.has(t)) out.push(t);
    }
    return out;
  }

  private async refreshMarkets(tokens: readonly IndexedToken[]): Promise<void> {
    const reads: { token: IndexedToken; target: MarketTarget; offset: number; count: number }[] = [];
    const calls: Call[] = [];
    for (const token of tokens) {
      const target = this.target(token);
      if (!target) continue;
      const own = marketCalls(target);
      reads.push({ token, target, offset: calls.length, count: own.length });
      calls.push(...own);
    }
    if (calls.length === 0) return;
    const results = await aggregate(this.options.client, this.options.multicall3, calls);
    const at = this.now();
    for (const r of reads) {
      const state = decodeMarket(r.target, results.slice(r.offset, r.offset + r.count), at);
      if (state) r.token.market = state;
    }
  }

  /** Where the token's price is read now; a curve launch moves to its v4 pool once graduated. */
  private target(t: IndexedToken): MarketTarget | null {
    const factory = factoryOf(t.factory);
    if (!factory) return null;
    if (factory.kind === "pool") return t.pool ? { kind: "v3", pool: t.pool, pairToken: t.pairToken } : null;
    if (factory.kind === "curve" && !this.graduated(t)) return t.curve ? { kind: "curve", curve: t.curve } : null;
    // Launches without a known position range read the pool's edge ticks to measure full-range liquidity.
    return t.poolId ? { kind: "v4", poolId: t.poolId, edges: t.startTick === null } : null;
  }

  private graduated(t: IndexedToken): boolean {
    return t.market?.kind === "v4" || (t.market?.kind === "curve" && t.market.graduated);
  }

  private stage(t: IndexedToken): TokenStage {
    return factoryOf(t.factory)?.kind === "curve" && !this.graduated(t) ? "curve" : "pool";
  }

  private isTradable(t: IndexedToken): boolean {
    return (
      factoryOf(t.factory)?.routeVerified === true &&
      t.meta !== null &&
      t.key !== null &&
      t.pairToken === ZERO_ADDRESS &&
      t.market?.kind === "v4" &&
      BigInt(t.market.sqrtPriceX96) > 0n
    );
  }

  private async fillMetadata(): Promise<void> {
    if (this.metaRunning) return;
    this.metaRunning = true;
    try {
      while (!this.controller.signal.aborted) {
        const now = this.now();
        const batch: IndexedToken[] = [];
        for (const t of this.tokens.values()) {
          if (!t.meta && t.attempts < META_MAX_ATTEMPTS && t.retryAt <= now) batch.push(t);
          if (batch.length >= META_BATCH) break;
        }
        if (batch.length === 0) break;
        try {
          await this.fetchMetadata(batch);
          await this.refreshMarkets(batch.filter((t) => t.meta !== null));
          await this.fillTimestamps();
        } catch (error) {
          for (const t of batch) this.deferMetadata(t);
          this.options.logger.warn({ kind: errorKind(error), tokens: batch.length }, "launchpad metadata failed");
        }
        this.changed();
      }
    } finally {
      this.metaRunning = false;
    }
  }

  private deferMetadata(token: IndexedToken): void {
    token.attempts += 1;
    token.retryAt = this.now() + 30_000 * token.attempts;
  }

  private async fetchMetadata(batch: IndexedToken[]): Promise<void> {
    const fns = ["name", "symbol", "decimals", "totalSupply", "logo", "description", "socials"] as const;
    const calls: Call[] = [];
    const layout: { token: IndexedToken; offset: number; hookAt: number | null }[] = [];
    const pairAt = new Map<string, number>();
    for (const t of batch) {
      const offset = calls.length;
      for (const functionName of fns) calls.push({ target: t.address, data: encodeFunctionData({ abi: LAUNCH_TOKEN_ABI, functionName }) });
      let hookAt: number | null = null;
      if (factoryOf(t.factory)?.kind === "instant") {
        hookAt = calls.length;
        calls.push({ target: t.factory, data: encodeFunctionData({ abi: FACTORY_ABI, functionName: "hookOf", args: [t.address] }) });
      }
      const pair = lower(t.pairToken);
      if (this.pairDecimalsOf(t.pairToken) === null && !pairAt.has(pair)) {
        pairAt.set(pair, calls.length);
        calls.push({ target: t.pairToken, data: encodeFunctionData({ abi: ERC20_DECIMALS_ABI, functionName: "decimals" }) });
      }
      layout.push({ token: t, offset, hookAt });
    }
    const results = await aggregate(this.options.client, this.options.multicall3, calls);
    for (const [pair, i] of pairAt) {
      const decimals = decoded(results[i], (data) => decodeFunctionResult({ abi: ERC20_DECIMALS_ABI, functionName: "decimals", data }));
      if (decimals !== undefined && decimals <= 36) this.pairDecimals.set(pair, decimals);
    }
    const abi = LAUNCH_TOKEN_ABI;
    for (const { token: t, offset, hookAt } of layout) {
      const r = (j: number) => results[offset + j];
      const name = decoded(r(0), (data) => decodeFunctionResult({ abi, functionName: "name", data }));
      const symbol = decoded(r(1), (data) => decodeFunctionResult({ abi, functionName: "symbol", data }));
      const decimals = decoded(r(2), (data) => decodeFunctionResult({ abi, functionName: "decimals", data }));
      const totalSupply = decoded(r(3), (data) => decodeFunctionResult({ abi, functionName: "totalSupply", data }));
      const hook = hookAt === null ? null : decoded(results[hookAt], (data) => decodeFunctionResult({ abi: FACTORY_ABI, functionName: "hookOf", data }));
      if (symbol === undefined || decimals === undefined || decimals > 36 || totalSupply === undefined || hook === undefined) {
        this.deferMetadata(t);
        continue;
      }
      const logo = decoded(r(4), (data) => decodeFunctionResult({ abi, functionName: "logo", data }));
      const description = decoded(r(5), (data) => decodeFunctionResult({ abi, functionName: "description", data }));
      const socials = decoded(r(6), (data) => decodeFunctionResult({ abi, functionName: "socials", data }));
      const cleanSym = cleanSymbol(symbol);
      t.meta = {
        name: cleanName(name) || cleanSym,
        symbol: cleanSym,
        decimals,
        totalSupply: totalSupply.toString(),
        logo: normalizeLogo(logo),
        description: cleanDescription(description),
        socials: normalizeSocials(socials ?? []),
        hook: hook === null ? null : getAddress(hook),
      };
      this.attachPool(t);
    }
  }

  private attachPool(token: IndexedToken): void {
    const factory = factoryOf(token.factory);
    if (!factory) return;
    const key = factoryPoolKey(factory, token.address, token.pairToken, factory.kind === "instant" ? (token.meta?.hook ?? null) : factory.hook);
    if (!key) return;
    token.key = key;
    token.poolId = poolIdOf(key);
    this.pools.set(lower(token.poolId), token);
  }

  /** Launch times from block headers, the given tokens (the ones on screen) first. */
  private async fillTimestamps(first: Iterable<IndexedToken> = []): Promise<void> {
    const blocks = new Set<number>();
    for (const source of [first, this.tokens.values()]) {
      for (const t of source) {
        if (blocks.size >= TIMESTAMP_BATCH) break;
        if (t.createdAt === null) blocks.add(t.createdBlock);
      }
    }
    if (blocks.size === 0) return;
    const times = new Map<number, number>();
    await Promise.all(
      [...blocks].map(async (n) => {
        const block = await this.options.client.getBlock({ blockNumber: BigInt(n) }).catch(() => null);
        if (block) times.set(n, Number(block.timestamp));
      }),
    );
    for (const t of this.tokens.values()) {
      const time = t.createdAt === null ? times.get(t.createdBlock) : undefined;
      if (time !== undefined) t.createdAt = time;
    }
  }

  private pairDecimalsOf(pair: Address): number | null {
    if (isEthLike(pair)) return 18;
    if (lower(pair) === lower(ASSETS.usdg)) return ASSETS.usdgDecimals;
    return this.pairDecimals.get(lower(pair)) ?? null;
  }

  /** ETH per whole pair unit: 1 for ETH and WETH, the ETH price for USDG, the feed's ratio otherwise. */
  private pairEth(pair: Address): number | null {
    if (isEthLike(pair)) return 1;
    if (lower(pair) === lower(ASSETS.usdg)) {
      const ethUsd = this.currentEthUsd();
      return ethUsd ? 1 / ethUsd : null;
    }
    const usd = this.pairUsd.get(lower(pair));
    const now = this.now();
    if (!usd || !this.feedEthUsd || now - usd.at > PAIR_USD_STALE_MS || now - this.feedEthUsd.at > PAIR_USD_STALE_MS) return null;
    return usd.value / this.feedEthUsd.value;
  }

  private chainPriceEth(t: IndexedToken): number | null {
    if (!t.meta || !t.market) return null;
    const pairDecimals = this.pairDecimalsOf(t.pairToken);
    const pairEth = this.pairEth(t.pairToken);
    if (pairDecimals === null || pairEth === null) return null;
    const price = spotPrice(t.market, BigInt(t.address) < BigInt(t.pairToken), t.meta.decimals, pairDecimals);
    return price === null ? null : price * pairEth;
  }

  /** The chain read while it is fresh, else whichever of chain and feed was observed last. */
  private observed(t: IndexedToken, now: number): { priceEth: number | null; at: number | null } {
    const chain = this.chainPriceEth(t);
    const chainAt = t.market?.at ?? 0;
    const feed = t.feed && t.feed.priceEth !== null && now - t.feed.at <= FEED_STALE_MS ? t.feed : null;
    if (feed && (chain === null || (now - chainAt > CHAIN_FRESH_MS && feed.at > chainAt))) return { priceEth: feed.priceEth, at: Math.floor(feed.at / 1000) };
    return { priceEth: chain, at: chain === null || chainAt === 0 ? null : Math.floor(chainAt / 1000) };
  }

  private liquidityEth(t: IndexedToken): number | null {
    if (!t.market) return null;
    const pairDecimals = this.pairDecimalsOf(t.pairToken);
    const pairEth = this.pairEth(t.pairToken);
    if (pairDecimals === null || pairEth === null) return null;
    const amount = pairLiquidity(t.market, BigInt(t.address) < BigInt(t.pairToken), t.startTick, pairDecimals);
    return amount === null ? null : amount * pairEth;
  }

  private takeSnapshot(): void {
    const now = this.now();
    const last = this.snapshots[this.snapshots.length - 1];
    if (last && now - last.at < SNAPSHOT_MS) return;
    const prices = new Map<string, number>();
    for (const s of this.sortedBy("top").slice(0, SNAPSHOT_TOKENS)) {
      if (s.priceEth !== null && s.priceEth > 0) prices.set(lower(s.address), s.priceEth);
    }
    this.snapshots.push({ at: now, prices });
    if (this.snapshots.length > MAX_SNAPSHOTS) this.snapshots.splice(0, this.snapshots.length - MAX_SNAPSHOTS);
  }

  private summaries(): TokenSummary[] {
    if (this.view) return this.view;
    const now = this.now();
    const out: TokenSummary[] = [];
    for (const [key, t] of this.tokens) {
      const factory = factoryOf(t.factory);
      if (!t.meta || !factory) continue;
      const { priceEth, at } = this.observed(t, now);
      const total = Number(BigInt(t.meta.totalSupply)) / 10 ** t.meta.decimals;
      const circulating = t.feed?.circulating ?? null;
      const capSupply = circulating !== null && circulating > 0 && circulating <= total * 1.000001 ? circulating : total;
      const price = significant(priceEth);
      out.push({
        address: t.address,
        name: t.meta.name,
        symbol: t.meta.symbol,
        logo: t.meta.logo,
        createdAt: t.createdAt || null,
        createdBlock: t.createdBlock,
        deployer: t.deployer,
        pairToken: t.pairToken,
        version: factory.version,
        stage: this.stage(t),
        curveProgress: t.market && this.stage(t) === "curve" ? curveProgress(t.market) : null,
        tradable: this.isTradable(t),
        priceEth: price,
        priceAt: price === null ? null : at,
        marketCapEth: significant(priceEth === null ? null : priceEth * capSupply),
        liquidity: t.market && t.market.kind !== "curve" ? t.market.liquidity : null,
        liquidityEth: significant(this.liquidityEth(t)),
        change1h: changeOverHour(this.snapshots, key, price, now),
      });
    }
    this.view = out;
    return out;
  }

  private sortedBy(sort: TokenSort): TokenSummary[] {
    const cached = this.sorted.get(sort);
    if (cached) return cached;
    const sorted = [...this.summaries()].sort(COMPARATORS[sort]);
    this.sorted.set(sort, sorted);
    return sorted;
  }

  private invalidate(): void {
    this.view = null;
    this.sorted.clear();
  }

  private changed(): void {
    this.invalidate();
    this.writer?.schedule();
  }

  private serialize(): unknown {
    return {
      version: 2,
      low: (this.low ?? 0n).toString(),
      high: (this.high ?? 0n).toString(),
      pairDecimals: Object.fromEntries(this.pairDecimals),
      tokens: [...this.tokens.values()].map((t) => ({
        address: t.address,
        factory: t.factory,
        deployer: t.deployer,
        pairToken: t.pairToken,
        createdBlock: t.createdBlock,
        createdAt: t.createdAt,
        curve: t.curve,
        pool: t.pool,
        startTick: t.startTick,
        positionId: t.positionId,
        meta: t.meta,
        market: t.market,
      })),
      snapshots: this.snapshots.map((s) => ({ at: s.at, prices: Object.fromEntries(s.prices) })),
    };
  }

  /** Loads the saved index, if any; the background run starts with it. */
  async restore(): Promise<void> {
    if (!this.options.dataFile) return;
    const raw = await readJsonFile(this.options.dataFile);
    if (raw === null) return;
    const parsed = StoredIndex.safeParse(raw);
    if (parsed.success) {
      const low = BigInt(parsed.data.low);
      const high = BigInt(parsed.data.high);
      if (high > 0n && low <= high + 1n) {
        this.low = low;
        this.high = high;
      }
      for (const [pair, decimals] of Object.entries(parsed.data.pairDecimals)) this.pairDecimals.set(pair, decimals);
      for (const t of parsed.data.tokens) this.restoreToken(t, t.meta, t.market);
      this.restoreSnapshots(parsed.data.snapshots);
      return;
    }
    const v1 = StoredIndexV1.safeParse(raw);
    if (!v1.success) {
      this.options.logger.warn({ issues: parsed.error.issues.length }, "launchpad index file ignored");
      return;
    }
    // The first format covered one factory only: keep its tokens and the tail position, and scan
    // every factory again from there down to the earliest deploy block.
    const high = BigInt(v1.data.high);
    if (high > 0n) {
      this.high = high;
      this.low = high + 1n;
    }
    for (const t of v1.data.tokens) {
      const record: LaunchRecord = { address: t.address, factory: INSTANT_FACTORY, deployer: t.deployer, pairToken: t.pairToken, createdBlock: t.createdBlock, createdAt: t.createdAt, curve: null, pool: null, startTick: t.startTick, positionId: t.positionId };
      this.restoreToken(record, t.meta, t.pool ? { kind: "v4", ...t.pool, at: 0 } : null);
    }
    this.restoreSnapshots(v1.data.snapshots);
  }

  private restoreToken(record: LaunchRecord, meta: TokenMeta | null, market: MarketState | null): void {
    const key = lower(record.address);
    const existing = this.tokens.get(key);
    const base = existing ?? record;
    // Older saves stored 0 for an unknown launch time.
    const token: IndexedToken = { ...base, createdAt: base.createdAt || null, meta, market, key: null, poolId: null, feed: null, attempts: 0, retryAt: 0, viewedAt: 0 };
    this.tokens.set(key, token);
    this.attachPool(token);
  }

  private restoreSnapshots(snapshots: readonly { at: number; prices: Record<string, number> }[]): void {
    this.snapshots = snapshots.map((s) => ({ at: s.at, prices: new Map(Object.entries(s.prices)) }));
    this.invalidate();
    this.options.logger.info({ count: this.tokens.size }, "launchpad index loaded");
  }
}
