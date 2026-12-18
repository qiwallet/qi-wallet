import { existsSync } from "node:fs";
import { setImmediate as yieldLoop } from "node:timers/promises";
import { decodeFunctionResult, encodeFunctionData, getAddress, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { z } from "zod";
import { errorKind, type Logger } from "@qi/core";
import { waitForActivity } from "../activity";
import { LogsRpcError, type ChainLog, type LogsClient } from "../logs/client";
import { aggregate, decoded, type Call } from "../multicall";
import { sleep } from "../sleep";
import { ASSETS, FACTORY_ABI, LAUNCH_TOKEN_ABI, ZERO_ADDRESS } from "./contracts";
import type { FeedItem } from "./feed";
import { readSavedIndex } from "./legacy";
import { curveProgress, decodeMarket, marketCalls, pairLiquidity, spotPrice, type MarketState, type MarketTarget } from "./market";
import { cleanDescription, cleanName, cleanSymbol, normalizeLogo, normalizeSocials, SOCIAL_KEYS, type Socials } from "./metadata";
import { poolIdOf, type PoolKey } from "./pool";
import { LaunchStore, type StoredLaunch, type TokenMeta } from "./store";
import type { IndexingStatus, LaunchpadHealth, TokenDetailResponse, TokenListResponse, TokenSort, TokenStage, TokenSummary } from "./types";
import { decodeLaunch, EARLIEST_DEPLOY_BLOCK, FACTORY_ADDRESSES, factoryOf, factoryPoolKey, LAUNCH_FACTORIES, LAUNCH_TOPICS, LAUNCHPAD_TOKEN, type LaunchFactory, type LaunchRecord } from "./venues";

/** Looking for new launches, while someone uses the app. */
const TAIL_MS = 30_000;
/** The scan counts as caught up this long after it last reached the head. */
const TAIL_CURRENT_MS = 2 * 60_000;
/**
 * This is a wallet, not an exchange: prices on screen are read once an hour, and only when a request
 * asks for them. Quotes and swaps read their pool at that moment instead.
 */
const PRICE_MS = 60 * 60_000;
const PRICE_RETRY_MS = 60_000;
const PRICE_CHUNK = 200;
/** The part of each list read first, so a page opened after a quiet spell is current. */
const PRICE_FIRST = 100;
const QUOTE_FRESH_MS = 15_000;
const READY_TIMEOUT_MS = 4_000;
const VIEW_MS = 3 * 60_000;
/** A chain read younger than this wins over the feed. */
const CHAIN_FRESH_MS = 30_000;
const FEED_STALE_MS = 2 * 60 * 60_000;
const PAIR_USD_STALE_MS = 2 * 60 * 60_000;
const PACE_MS = 150;
const QUICK_RETRIES = 12;
const MAX_BACKOFF_MS = 60_000;
const META_BATCH = 25;
const META_MAX_ATTEMPTS = 6;
const META_QUEUE_MAX = 5_000;
const TIMESTAMP_BATCH = 40;
const SNAPSHOT_MS = 5 * 60_000;
const MAX_SNAPSHOTS = 16;
const SNAPSHOT_TOKENS = 3_000;
const HOUR_MS = 60 * 60_000;
const CHANGE_WINDOW_MS = 15 * 60_000;
const SAVE_INTERVAL_MS = 60_000;
const BALANCE_TOP = 2_000;
const BALANCE_NEWEST = 1_000;
const VERIFY_QUEUE_MAX = 2_000;
const VERIFY_RETRY_MS = 60_000;
const VERIFY_MAX_TRIES = 3;
const REJECT_MS = 60 * 60_000;

// The working set: what is held in memory and kept priced. Every other launch stays on disk and is
// loaded when someone asks for it or the feed sees it trade.
const HELD_TOP = BALANCE_TOP;
const HELD_NEWEST = BALANCE_NEWEST;
const HELD_MAX = 6_000;
const HELD_VIEW_MS = 30 * 60_000;
/** List pages past these ranks come from disk: the working set is complete only above them. */
const MEMORY_RANKS: Record<TokenSort, number> = { top: 1_000, movers: 1_000, new: 500 };
const OPEN_TIMEOUT_MS = 5_000;
/** After a start, launches this recent (about a day of blocks) still get their metadata unasked. */
const UNREAD_LOOKBACK_BLOCKS = 864_000;
const UNREAD_AT_START = 1_000;
const RANK_BATCH = 250;
const HOLD_BATCH = 50;

const ERC20_DECIMALS_ABI = parseAbi(["function decimals() view returns (uint8)"]);

interface FeedQuote {
  priceEth: number | null;
  circulating: number | null;
  lastTradeAt: number | null;
  socials: Socials | null;
  at: number;
}

/** A launch with its metadata and last market read, as far as they are known. */
type KnownLaunch = LaunchRecord & { meta: TokenMeta | null; market: MarketState | null };

interface IndexedToken extends KnownLaunch {
  key: PoolKey | null;
  poolId: Hex | null;
  feed: FeedQuote | null;
  viewedAt: number;
  /** When the feed was last asked for it by address. */
  askedAt: number;
  /** When it entered the working set. */
  heldAt: number;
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
/** The formats saved as one JSON file before the index moved to a database: what precedes the token list. */
const SavedHeader = z.discriminatedUnion("version", [
  z.object({ version: z.literal(2), low: Digits, high: Digits, pairDecimals: z.record(z.string().regex(/^0x[0-9a-f]{40}$/), z.number().int().min(0).max(36)) }),
  z.object({ version: z.literal(1), high: Digits }),
]);
/** The first saved format: instant launches of the V3 factory only. */
const StoredTokenV1 = z.object({
  address: StoredAddress,
  deployer: StoredAddress,
  pairToken: StoredAddress,
  createdBlock: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative().nullable(),
  positionId: Digits,
  startTick: z.number().int(),
  meta: StoredMeta.extend({ hook: StoredAddress }).nullable(),
  pool: z.object({ sqrtPriceX96: Digits, tick: z.number().int(), liquidity: Digits }).nullable(),
});

const INSTANT_FACTORY: Address = (() => {
  const factory = LAUNCH_FACTORIES.find((f) => f.kind === "instant");
  if (!factory) throw new Error("no instant launch factory registered");
  return factory.address;
})();

function savedV1(raw: unknown): KnownLaunch | undefined {
  const t = StoredTokenV1.safeParse(raw).data;
  if (!t) return undefined;
  const { pool, ...launch } = t;
  return { ...launch, factory: INSTANT_FACTORY, curve: null, pool: null, market: pool ? { kind: "v4", ...pool, at: 0 } : null };
}

function significant(value: number | null, digits = 6): number | null {
  return value === null || !Number.isFinite(value) ? null : Number(value.toPrecision(digits));
}

const lower = (a: string): string => a.toLowerCase();
const isEthLike = (pair: Address): boolean => lower(pair) === ZERO_ADDRESS || lower(pair) === lower(ASSETS.weth);

/** Whether two reads of a market say the same, whenever they were taken. */
function sameMarket(a: MarketState | null, b: MarketState): boolean {
  return a !== null && JSON.stringify({ ...a, at: 0 }) === JSON.stringify({ ...b, at: 0 });
}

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
  /** `${DATA_DIR}/launchpad.db`, or null to keep the index in memory only. */
  dataFile: string | null;
  /** The JSON index saved by earlier versions; read once, while the database is new. */
  savedFile?: string | null;
  /** Current USD per ETH, used to price USDG pairs; null while unknown. */
  ethUsd?: () => number | null;
  now?: () => number;
}

/**
 * Discovers launches from the creation events of every launchpad factory (backfill toward the
 * earliest deploy block plus a tail of new blocks) and records all of them on disk. A bounded
 * working set (the top of the list, the newest launches, what people open and what the feed sees
 * trade) is held in memory with its metadata and prices, read once an hour while the app is in use.
 * Any other launch is loaded, and its metadata read, when someone asks for it.
 * Prices from the launchpad's public feed are merged in; the chain decides which tokens exist.
 * Every failure is retried with backoff; whatever is indexed keeps being served.
 */
export class LaunchpadIndexer {
  private readonly store: LaunchStore;
  /** The working set. */
  private readonly tokens = new Map<string, IndexedToken>();
  private readonly unsaved = new Set<IndexedToken>();
  private readonly pairDecimals = new Map<string, number>();
  private readonly pairUsd = new Map<string, { value: number; at: number }>();
  private feedEthUsd: { value: number; at: number } | null = null;
  private feedAt: number | null = null;
  private readonly verify = new Map<string, { factory: LaunchFactory; block: bigint; tries: number; at: number }>();
  private readonly rejected = new Map<string, number>();
  /** Launches whose metadata is to be read, latest last. */
  private readonly metaQueue = new Map<string, { attempts: number; retryAt: number }>();
  private readonly opening = new Map<string, Promise<void>>();
  private snapshots: Snapshot[] = [];
  private low: bigint | null = null;
  private high: bigint | null = null;
  private rangeChanged = false;
  private nextTailAt = 0;
  private caughtUpAt = 0;
  /** When the working set was last priced (ms). */
  private pricedAt = 0;
  /** When the first rows of each list were last priced (ms). */
  private headPricedAt = 0;
  private ranking = false;
  private view: TokenSummary[] | null = null;
  private readonly sorted = new Map<TokenSort, TokenSummary[]>();
  private metaRunning = false;
  private saveTimer: NodeJS.Timeout | null = null;
  private readonly savedFile: string | null;
  private readonly controller = new AbortController();
  private running: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: IndexerOptions) {
    this.now = options.now ?? Date.now;
    const saved = options.savedFile ?? null;
    this.savedFile = saved !== null && existsSync(saved) ? saved : null;
    // Indexes are built after a saved index is loaded: many times faster than keeping them current.
    this.store = new LaunchStore(options.dataFile, options.logger, this.savedFile !== null);
    this.record([LAUNCHPAD_TOKEN]);
    this.held(LAUNCHPAD_TOKEN.address);
  }

  start(): void {
    if (this.running) return;
    this.running = this.run().catch((error: unknown) => this.options.logger.error({ kind: errorKind(error) }, "launchpad indexer stopped"));
  }

  async stop(): Promise<void> {
    this.controller.abort();
    await this.running;
    this.save();
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.store.checkpoint();
  }

  health(): LaunchpadHealth {
    const status = this.indexing();
    return { count: status.count, done: status.done, latestBlock: status.latestBlock, byVersion: status.byVersion, feedAt: this.feedAt };
  }

  indexing(): IndexingStatus {
    return {
      done: this.low !== null && this.low <= EARLIEST_DEPLOY_BLOCK,
      scannedFrom: this.low === null || this.high === null || this.low > this.high ? null : Number(this.low),
      latestBlock: this.high === null ? null : Number(this.high),
      count: this.store.count,
      byVersion: this.store.byVersion,
    };
  }

  currentEthUsd(): number | null {
    return this.options.ethUsd?.() ?? null;
  }

  /**
   * Whether a pool id belongs to an indexed launch paired with native ETH (ETH is then currency0).
   * Null when the pool is not indexed yet and the scan does not cover the chain up to now, so the
   * answer may still change.
   */
  isEthLaunchPool(poolId: Hex): boolean | null {
    this.save();
    const pair = this.store.pairOfPool(lower(poolId));
    if (pair !== null) return pair === ZERO_ADDRESS;
    return this.indexing().done && this.now() - this.caughtUpAt <= TAIL_CURRENT_MS ? false : null;
  }

  /**
   * Waits a moment for the first prices and the newest launches when a list is asked for after a
   * quiet spell; never rejects. Afterwards whatever is known is served.
   */
  async ready(): Promise<void> {
    const { signal } = this.controller;
    const until = Date.now() + READY_TIMEOUT_MS;
    const current = (): boolean => this.now() - this.headPricedAt <= PRICE_MS + PRICE_RETRY_MS && this.now() - this.caughtUpAt <= TAIL_CURRENT_MS;
    while (this.running && !current() && Date.now() < until && !signal.aborted) await sleep(100, signal);
  }

  private get updatedAt(): number | null {
    return this.headPricedAt === 0 ? null : Math.floor(this.headPricedAt / 1000);
  }

  list(query: { sort: TokenSort; q?: string; limit: number; offset: number }): TokenListResponse {
    const typed = query.q?.trim().toLowerCase() ?? "";
    const needle = typed === "0x" ? "" : typed;
    const { sort, limit, offset } = query;
    const ranked = needle ? [] : this.sortedBy(sort);
    let total = this.store.listed;
    let tokens: TokenSummary[];
    if (!needle && (offset + limit <= MEMORY_RANKS[sort] || ranked.length >= total)) {
      tokens = ranked.slice(offset, offset + limit);
    } else {
      // Saved first, so the disk answers with what memory knows.
      this.save();
      const order = sort === "new" ? "new" : "top";
      const found = needle ? this.store.search(needle, order, limit, offset) : { total: this.store.listed, launches: this.store.page(order, limit, offset) };
      const now = this.now();
      total = found.total;
      tokens = found.launches
        .map((t) => this.summarize(this.tokens.get(lower(t.address)) ?? this.tokenOf(t), now))
        .filter((t) => t !== null)
        .sort(COMPARATORS[sort]);
    }
    return { updatedAt: this.updatedAt, ethUsd: significant(this.currentEthUsd()), indexing: this.indexing(), total, tokens };
  }

  /** True when the token was admitted from a verified launch event of a known launchpad factory. */
  isLaunched(address: Address): boolean {
    return this.tokens.has(lower(address)) || this.store.has(address);
  }

  /** Launch block of a listed token, or null for any other address. */
  launchBlock(address: Address): number | null {
    return this.tokens.get(lower(address))?.createdBlock ?? this.store.launchBlock(address);
  }

  /** The largest listed tokens by market cap. */
  topAddresses(count: number): Address[] {
    return this.sortedBy("top")
      .slice(0, count)
      .map((s) => s.address);
  }

  /** The logo URL recorded for a listed token (its own logo(), else the feed's image), or null. */
  logoSource(address: Address): string | null {
    return (this.tokens.get(lower(address)) ?? this.store.get(address))?.meta?.logo ?? null;
  }

  /**
   * Brings a launch someone asks for up to date before it is served: its metadata when that was
   * never read, its price when the last chain read is older than `maxAgeMs`. Never rejects; a slow
   * chain leaves what is known.
   */
  async open(address: Address, maxAgeMs: number = PRICE_MS): Promise<void> {
    const token = this.held(address);
    if (!token) return;
    token.viewedAt = this.now();
    if (token.meta && token.market && this.now() - token.market.at <= maxAgeMs) return;
    const key = lower(address);
    let reading = this.opening.get(key);
    if (!reading) {
      reading = this.readToken(token)
        .catch((error: unknown) => this.options.logger.warn({ kind: errorKind(error) }, "launchpad token read failed"))
        .finally(() => this.opening.delete(key));
      this.opening.set(key, reading);
    }
    const timeout = new AbortController();
    await Promise.race([reading, sleep(OPEN_TIMEOUT_MS, timeout.signal)]);
    timeout.abort();
  }

  /** As `open`, with the pool read moments ago: what a quote or a swap is measured against. */
  openForTrade(address: Address): Promise<void> {
    return this.open(address, QUOTE_FRESH_MS);
  }

  private async readToken(token: IndexedToken): Promise<void> {
    if (!token.meta) await this.fetchMetadata([token]);
    if (token.meta) await this.refreshMarkets([token]);
    this.changed();
  }

  /** Detail of a listed token; also keeps its price on the fast refresh for a few minutes. */
  detail(address: Address): TokenDetailResponse | null {
    const token = this.held(address);
    if (!token?.meta) return null;
    token.viewedAt = this.now();
    const summary = this.summarize(token, this.now());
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
    const token = this.held(address);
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
    const token = this.held(address);
    if (!token?.meta || !factoryOf(token.factory)) return null;
    const { priceEth } = this.observed(token, this.now());
    return { address: token.address, symbol: token.meta.symbol, name: token.meta.name, logo: token.meta.logo, decimals: token.meta.decimals, priceEth: significant(priceEth) };
  }

  candleContext(address: Address): CandleContext | null {
    const token = this.held(address);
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
    return this.record(logs.map(decodeLaunch).filter((r) => r !== null)).length;
  }

  /**
   * Merges a page of the public feed. Prices apply only to tokens the chain index knows with the
   * same factory and pair; unknown launches of a registered factory are queued for a check of
   * their creation event on chain.
   */
  applyFeed(items: readonly FeedItem[], at: number = this.now()): void {
    for (const item of items) {
      if (item.pairUsd === null) continue;
      if (isEthLike(item.pairToken)) this.feedEthUsd = { value: item.pairUsd, at };
      else this.pairUsd.set(lower(item.pairToken), { value: item.pairUsd, at });
    }
    for (const item of items) {
      const token = this.held(item.address);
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
        this.unsaved.add(token);
      }
      if (!token.meta) this.wantMetadata(lower(token.address));
      else if (!token.meta.logo && item.logo) {
        token.meta.logo = item.logo;
        this.unsaved.add(token);
      }
    }
    this.feedAt = Math.floor(at / 1000);
    this.changed();
    void this.rankUnpriced();
  }

  /** Viewed tokens the feed has not given this hour, each asked for once. */
  feedWanted(): Address[] {
    const now = this.now();
    const out: Address[] = [];
    for (const t of this.tokens.values()) {
      if (now - t.viewedAt > VIEW_MS || now - Math.max(t.feed?.at ?? 0, t.askedAt) <= PRICE_MS) continue;
      t.askedAt = now;
      out.push(t.address);
    }
    return out;
  }

  /** Writes launches to disk; returns the ones not known before. */
  private record(records: readonly LaunchRecord[]): StoredLaunch[] {
    const added = this.store.insert(records.map((r) => ({ ...r, meta: null, market: null, poolId: this.tokenOf({ ...r, meta: null, market: null }).poolId, cap: null })));
    for (const t of added) this.verify.delete(lower(t.address));
    return added;
  }

  /** The token from the working set, taken into it from disk when it is not there; null when no factory launched it. */
  private held(address: Address): IndexedToken | null {
    const existing = this.tokens.get(lower(address));
    if (existing) return existing;
    const stored = this.store.get(address);
    return stored ? this.hold(stored) : null;
  }

  private hold(stored: StoredLaunch): IndexedToken {
    const key = lower(stored.address);
    const existing = this.tokens.get(key);
    if (existing) return existing;
    const token = this.tokenOf(stored);
    this.tokens.set(key, token);
    if (token.meta) this.invalidate();
    return token;
  }

  private tokenOf(t: KnownLaunch): IndexedToken {
    const token: IndexedToken = {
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
      key: null,
      poolId: null,
      feed: null,
      viewedAt: 0,
      askedAt: 0,
      heldAt: this.now(),
    };
    this.attachPool(token);
    return token;
  }

  private storedOf(t: IndexedToken, now: number): StoredLaunch {
    return {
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
      poolId: t.poolId,
      cap: this.summarize(t, now)?.marketCapEth ?? null,
    };
  }

  /** Takes the head of the list from disk into the working set. */
  private async holdHead(): Promise<void> {
    // The best of each list first, and between requests: right after a start the disk is slow.
    for (const [sort, count] of [["top", PRICE_FIRST], ["new", PRICE_FIRST], ["top", HELD_TOP], ["new", HELD_NEWEST]] as const) {
      for (const rows of this.store.pages(sort, count, HOLD_BATCH)) {
        for (const t of rows) this.hold(t);
        await yieldLoop();
        if (this.controller.signal.aborted) return;
      }
    }
  }

  /**
   * Gives a market cap to launches on disk that were saved while the price of their pair was not
   * known, a few at a time, so they take their place in the list.
   */
  private async rankUnpriced(): Promise<void> {
    if (this.ranking) return;
    this.ranking = true;
    try {
      for (const pair of [ASSETS.usdg, ...this.pairUsd.keys()] as Address[]) {
        while (!this.controller.signal.aborted && this.pairEth(pair) !== null && this.pairDecimalsOf(pair) !== null) {
          const found = this.store.unranked(pair, RANK_BATCH);
          if (found.length === 0) break;
          const now = this.now();
          // An empty market ranks last, and is not looked at again.
          this.store.rank(found.map((t) => ({ address: t.address, cap: this.summarize(this.tokens.get(lower(t.address)) ?? this.tokenOf(t), now)?.marketCapEth ?? 0 })));
          await yieldLoop();
        }
      }
    } catch (error) {
      this.options.logger.warn({ kind: errorKind(error) }, "launchpad ranking failed");
    } finally {
      this.ranking = false;
    }
  }

  /** Past the limit, drops the tokens used longest ago from memory; they stay on disk. */
  private trim(): void {
    if (this.tokens.size <= HELD_MAX) return;
    this.save();
    // A failed save keeps its tokens in memory until it succeeds.
    if (this.unsaved.size > 0) return;
    const now = this.now();
    const keep = new Set([lower(LAUNCHPAD_TOKEN.address)]);
    for (const s of this.sortedBy("top").slice(0, HELD_TOP)) keep.add(lower(s.address));
    for (const s of this.sortedBy("new").slice(0, HELD_NEWEST)) keep.add(lower(s.address));
    const used = (t: IndexedToken): number => Math.max(t.viewedAt, t.feed?.at ?? 0, t.heldAt);
    const spare = [...this.tokens].filter(([key, t]) => !keep.has(key) && !this.opening.has(key) && now - t.viewedAt > HELD_VIEW_MS).sort(([, a], [, b]) => used(a) - used(b));
    for (const [key] of spare.slice(0, this.tokens.size - HELD_MAX + HELD_NEWEST)) this.tokens.delete(key);
    this.invalidate();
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
    const signal = this.controller.signal;
    await this.restore();
    void this.priceLoop();
    let failures = 0;
    while (!signal.aborted) {
      await waitForActivity(signal);
      if (signal.aborted) break;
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
        this.discovered(step.logs, true);
        this.high = step.to;
        this.moved();
        if (step.to < head) return PACE_MS;
      }
      this.caughtUpAt = this.now();
      this.nextTailAt = this.caughtUpAt + TAIL_MS;
    }
    if (await this.verifyNext()) return PACE_MS;
    if (this.low !== null && this.low > EARLIEST_DEPLOY_BLOCK) {
      const step = await logs.step(query, this.low - 1n, EARLIEST_DEPLOY_BLOCK, "backward");
      this.discovered(step.logs, false);
      this.low = step.from;
      this.moved();
      if (this.low <= EARLIEST_DEPLOY_BLOCK) this.options.logger.info({ count: this.store.count }, "launchpad backfill complete");
      return PACE_MS;
    }
    return Math.max(100, this.nextTailAt - this.now());
  }

  private moved(): void {
    this.rangeChanged = true;
    this.scheduleSave();
  }

  /** Checks one queued feed launch against its creation event; true when a request was made. */
  private async verifyNext(): Promise<boolean> {
    const now = this.now();
    for (const [key, entry] of this.verify) {
      if (entry.at > now) continue;
      try {
        const logs = await this.options.logs.range({ address: entry.factory.address, topics: [entry.factory.topic] }, entry.block, entry.block, 1);
        this.discovered(logs, true);
        if (!this.store.has(key)) this.rejected.set(key, now + REJECT_MS);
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

  /**
   * Records launches. The ones found at the tail get their metadata now; the backfill reads it only
   * for instant launches, whose pool depends on it. Others are read when someone asks for them.
   */
  private discovered(logs: readonly ChainLog[], live: boolean): void {
    for (const t of this.record(logs.map(decodeLaunch).filter((r) => r !== null))) {
      if (live || factoryOf(t.factory)?.kind === "instant") this.wantMetadata(lower(t.address));
    }
    if (this.metaQueue.size > 0) void this.fillMetadata();
  }

  private wantMetadata(key: string): void {
    if (this.metaQueue.has(key)) return;
    this.metaQueue.set(key, { attempts: 0, retryAt: 0 });
    if (this.metaQueue.size <= META_QUEUE_MAX) return;
    const oldest = this.metaQueue.keys().next().value;
    if (oldest !== undefined) this.metaQueue.delete(oldest);
  }

  /** Prices the working set when a request needs it and the last read is an hour old. */
  private async priceLoop(): Promise<void> {
    const signal = this.controller.signal;
    while (!signal.aborted) {
      await waitForActivity(signal);
      if (signal.aborted) break;
      const due = this.pricedAt + PRICE_MS - this.now();
      if (due <= 0) {
        try {
          await this.refreshPrices();
          continue;
        } catch (error) {
          this.options.logger.warn({ kind: errorKind(error) }, "launchpad price refresh failed");
        }
      }
      await sleep(due > 0 ? Math.min(due, PRICE_RETRY_MS) : PRICE_RETRY_MS, signal);
    }
  }

  private async refreshPrices(): Promise<void> {
    void this.fillMetadata();
    this.save();
    await this.holdHead();
    const first = [...this.sortedBy("top").slice(0, PRICE_FIRST), ...this.sortedBy("new").slice(0, PRICE_FIRST)];
    const keys = [...new Set([...first, ...this.sortedBy("top")].map((s) => lower(s.address)))];
    for (let i = 0; i < keys.length && !this.controller.signal.aborted; i += PRICE_CHUNK) {
      const chunk = keys.slice(i, i + PRICE_CHUNK).flatMap((key) => this.tokens.get(key) ?? []);
      await this.refreshMarkets(chunk);
      if (i === 0) {
        this.headPricedAt = this.now();
        await this.fillTimestamps(chunk);
      }
      this.changed();
    }
    if (this.controller.signal.aborted) return;
    this.pricedAt = this.now();
    this.store.setState("pricedAt", String(this.pricedAt));
    this.invalidate();
    this.takeSnapshot();
    this.changed();
    this.trim();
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
      if (!state) continue;
      if (!sameMarket(r.token.market, state)) this.unsaved.add(r.token);
      r.token.market = state;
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

  /** Reads the metadata of queued launches, the latest first. */
  private async fillMetadata(): Promise<void> {
    if (this.metaRunning) return;
    this.metaRunning = true;
    try {
      while (!this.controller.signal.aborted) {
        const now = this.now();
        const due = [...this.metaQueue].filter(([, entry]) => entry.retryAt <= now).slice(-META_BATCH);
        if (due.length === 0) break;
        const batch: IndexedToken[] = [];
        for (const [key] of due) {
          const token = this.held(key as Address);
          if (token && !token.meta) batch.push(token);
          else this.metaQueue.delete(key);
        }
        if (batch.length === 0) continue;
        try {
          await this.fetchMetadata(batch);
          await this.refreshMarkets(batch.filter((t) => t.meta !== null));
          await this.fillTimestamps(batch);
        } catch (error) {
          this.options.logger.warn({ kind: errorKind(error), tokens: batch.length }, "launchpad metadata failed");
        }
        for (const t of batch) this.settleMetadata(t);
        this.changed();
      }
    } catch (error) {
      this.options.logger.warn({ kind: errorKind(error) }, "launchpad metadata stopped");
    } finally {
      this.metaRunning = false;
    }
  }

  /** Takes a token off the queue once it is read, or after a few tries further and further apart. */
  private settleMetadata(token: IndexedToken): void {
    const key = lower(token.address);
    const entry = this.metaQueue.get(key);
    if (!entry) return;
    entry.attempts += 1;
    entry.retryAt = this.now() + 30_000 * entry.attempts;
    if (token.meta || entry.attempts >= META_MAX_ATTEMPTS) this.metaQueue.delete(key);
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
      if (symbol === undefined || decimals === undefined || decimals > 36 || totalSupply === undefined || hook === undefined) continue;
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
      this.unsaved.add(t);
    }
  }

  private attachPool(token: IndexedToken): void {
    const factory = factoryOf(token.factory);
    if (!factory) return;
    const key = factoryPoolKey(factory, token.address, token.pairToken, factory.kind === "instant" ? (token.meta?.hook ?? null) : factory.hook);
    if (!key) return;
    token.key = key;
    token.poolId = poolIdOf(key);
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
      if (time === undefined) continue;
      t.createdAt = time;
      this.unsaved.add(t);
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
    this.store.addSnapshot({ at: now, prices: Object.fromEntries(prices) }, MAX_SNAPSHOTS);
  }

  private summaries(): TokenSummary[] {
    if (this.view) return this.view;
    const now = this.now();
    const view = [...this.tokens.values()].map((t) => this.summarize(t, now)).filter((s) => s !== null);
    this.view = view;
    return view;
  }

  private summarize(t: IndexedToken, now: number): TokenSummary | null {
    const factory = factoryOf(t.factory);
    if (!t.meta || !factory) return null;
    const { priceEth, at } = this.observed(t, now);
    const total = Number(BigInt(t.meta.totalSupply)) / 10 ** t.meta.decimals;
    const circulating = t.feed?.circulating ?? null;
    const capSupply = circulating !== null && circulating > 0 && circulating <= total * 1.000001 ? circulating : total;
    const price = significant(priceEth);
    return {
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
      // Against the hour before the price was read, not before now.
      change1h: changeOverHour(this.snapshots, lower(t.address), price, this.pricedAt || now),
    };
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
    if (this.unsaved.size > 0) this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.save(), SAVE_INTERVAL_MS);
    this.saveTimer.unref();
  }

  /** Writes what changed since the last save; a failed write is tried again later. */
  private save(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      if (this.unsaved.size > 0) {
        const now = this.now();
        this.store.update([...this.unsaved].map((t) => this.storedOf(t, now)));
        this.unsaved.clear();
        this.store.setState("pairDecimals", JSON.stringify(Object.fromEntries(this.pairDecimals)));
      }
      if (this.rangeChanged && this.low !== null && this.high !== null) {
        this.store.setState("range", JSON.stringify({ low: this.low.toString(), high: this.high.toString() }));
        this.rangeChanged = false;
      }
    } catch (error) {
      this.options.logger.warn({ kind: errorKind(error) }, "launchpad index save failed");
      this.scheduleSave();
    }
  }

  /** Loads the scan position and the working set, if any; the background run starts with it. */
  async restore(): Promise<void> {
    if (this.store.getState("range") === null && this.savedFile !== null) await this.importSaved(this.savedFile);
    this.store.createIndexes();
    const range = this.store.getState("range");
    if (range !== null) {
      const { low, high } = JSON.parse(range) as { low: string; high: string };
      this.low = BigInt(low);
      this.high = BigInt(high);
    }
    const decimals = this.store.getState("pairDecimals");
    if (decimals !== null) for (const [pair, n] of Object.entries(JSON.parse(decimals) as Record<string, number>)) this.pairDecimals.set(pair, n);
    this.snapshots = this.store.snapshots().map((s) => ({ at: s.at, prices: new Map(Object.entries(s.prices)) }));
    this.pricedAt = this.headPricedAt = Number(this.store.getState("pricedAt") ?? 0);
    // The seeded token was held before its saved state was loaded.
    this.tokens.delete(lower(LAUNCHPAD_TOKEN.address));
    this.held(LAUNCHPAD_TOKEN.address);
    await this.holdHead();
    if (this.high !== null) for (const address of this.store.unread(Number(this.high) - UNREAD_LOOKBACK_BLOCKS, UNREAD_AT_START).reverse()) this.wantMetadata(lower(address));
    if (this.tokens.get(lower(LAUNCHPAD_TOKEN.address))?.meta === null) this.wantMetadata(lower(LAUNCHPAD_TOKEN.address));
    this.invalidate();
    this.options.logger.info({ count: this.store.count, listed: this.store.listed, held: this.tokens.size }, "launchpad index loaded");
  }

  /** Moves an index saved as JSON into the database. Interrupted, it starts over: the scan position is written last. */
  private async importSaved(file: string): Promise<void> {
    const started = Date.now();
    const signal = this.controller.signal;
    const read: { header: z.infer<typeof SavedHeader> | null; snapshots: z.infer<typeof StoredSnapshots>; skipped: number } = { header: null, snapshots: [], skipped: 0 };
    this.store.beginImport();
    const complete = await readSavedIndex(file, {
      header: (value) => {
        read.header = SavedHeader.safeParse(value).data ?? null;
        if (read.header?.version === 2) for (const [pair, decimals] of Object.entries(read.header.pairDecimals)) this.pairDecimals.set(pair, decimals);
        return read.header !== null;
      },
      tokens: (batch) => {
        if (signal.aborted) throw new Error("import interrupted");
        const now = this.now();
        const launches: StoredLaunch[] = [];
        for (const raw of batch) {
          const token = read.header?.version === 1 ? savedV1(raw) : StoredToken.safeParse(raw).data;
          // Older saves stored 0 for an unknown launch time.
          if (token) launches.push(this.storedOf(this.tokenOf({ ...token, createdAt: token.createdAt || null }), now));
          else read.skipped += 1;
        }
        this.store.import(launches);
      },
      footer: (value) => {
        read.snapshots = z.object({ snapshots: StoredSnapshots }).safeParse(value).data?.snapshots ?? [];
      },
    });
    const { header } = read;
    if (!complete || !header) {
      this.store.finishImport({});
      this.options.logger.warn({ skipped: read.skipped }, "saved launchpad index ignored");
      return;
    }
    // The first format covered one factory only: keep its tokens and the tail position, and scan
    // every factory again from there down to the earliest deploy block.
    const high = BigInt(header.high);
    const low = header.version === 2 ? BigInt(header.low) : high + 1n;
    const state: Record<string, string> = { pairDecimals: JSON.stringify(Object.fromEntries(this.pairDecimals)) };
    if (high > 0n && low <= high + 1n) state.range = JSON.stringify({ low: low.toString(), high: high.toString() });
    for (const s of read.snapshots) this.store.addSnapshot(s, MAX_SNAPSHOTS);
    this.store.finishImport(state);
    this.options.logger.info({ count: this.store.count, listed: this.store.listed, skipped: read.skipped, ms: Date.now() - started }, "saved launchpad index imported");
  }
}
