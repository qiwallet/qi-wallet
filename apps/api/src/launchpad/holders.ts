import { getAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import { errorKind, type Logger } from "@qi/core";
import { applyTransfers, TRANSFER_TOPIC, type HolderLookup, type Replay } from "@qi/risk-engine";
import { LogsRpcError, type LogsClient } from "../logs/client";
import { readJsonFile, ThrottledWriter } from "../persist";
import { sleep } from "../sleep";
import { waitForActivity } from "../activity";

/** A snapshot this old still answers; the loop refreshes requested tokens long before. */
const READY_MAX_AGE_MS = 15 * 60_000;
/** Requested tokens are brought back to the head this often. */
const REFRESH_MS = 60_000;
/** Warm tokens (the top of the list) are refreshed this often. */
const WARM_REFRESH_MS = 10 * 60_000;
/** A request keeps a token on the active list this long. */
const WANTED_MS = 30 * 60_000;
const HEAD_TTL_MS = 3_000;
const PACE_MS = 150;
const IDLE_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
const SAVE_INTERVAL_MS = 2 * 60_000;
const MAX_TOKENS = 150;
/** A token with more holders than this is left to the other sources (memory and file size). */
const MAX_HOLDERS = 50_000;
/** First-funding records kept per token, for the largest holders only. */
const FIRST_IN_KEPT = 500;

interface TokenHolders {
  address: Address;
  /** Launch block (or the first block searched): the token's whole supply is minted at or after it. */
  from: bigint;
  /** Highest block applied, inclusive; null before the first step. */
  scanned: bigint | null;
  replay: Replay;
  /** When the scan last reached the head (ms); 0 until it first does. */
  caughtUpAt: number;
  /** Last request from a token check (ms). */
  wantedAt: number;
}

export interface HolderIndexOptions {
  /** A logs client of its own, so this scan never slows the launch index. */
  logs: LogsClient;
  /** Launch block of a listed token; null for any other address. */
  launchBlock: (token: Address) => number | null;
  /**
   * First block read for a token that is not listed, whose deploy block is unknown (0 reads its whole
   * history); null or absent leaves such tokens to the other holder sources.
   */
  unlistedFrom?: bigint | null;
  /** Tokens kept warm without a request: the top of the list. */
  warm: () => Address[];
  /** `${DATA_DIR}/holders.json`, or null to keep the index in memory only. */
  dataFile: string | null;
  logger: Logger;
  now?: () => number;
  maxTokens?: number;
  maxHolders?: number;
}

const StoredAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((a) => getAddress(a.toLowerCase()));
const Digits = z.string().regex(/^[0-9]{1,80}$/);
const Hash = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const StoredHolders = z.object({
  version: z.literal(1),
  tokens: z
    .array(
      z.object({
        address: StoredAddress,
        from: Digits,
        scanned: Digits.nullable(),
        caughtUpAt: z.number().nonnegative(),
        wantedAt: z.number().nonnegative(),
        balances: z.array(z.tuple([StoredAddress, Digits])),
        firstIn: z.array(z.tuple([StoredAddress, Hash, StoredAddress])),
      }),
    )
    .max(1_000),
});

const lower = (a: string): string => a.toLowerCase();

/**
 * Complete holder lists of launchpad tokens (and, when `unlistedFrom` is set, of any other token a
 * check asks for), rebuilt from each token's Transfer logs since its launch block and kept current
 * in the background. A token check asks for a token; the index then
 * reads that token's history (requested tokens first, then the top of the list) and answers
 * `indexing` with its progress until it reaches the head. Snapshots are saved, so a restart only
 * reads the blocks since the last save.
 */
export class HolderIndex {
  private readonly tokens = new Map<string, TokenHolders>();
  /** Tokens dropped for having too many holders; not indexed again until a restart. */
  private readonly oversized = new Set<string>();
  private head: { value: bigint; at: number } | null = null;
  private readonly controller = new AbortController();
  private running: Promise<void> | null = null;
  private readonly writer: ThrottledWriter | null;
  private readonly now: () => number;
  private readonly maxTokens: number;
  private readonly maxHolders: number;

  constructor(private readonly options: HolderIndexOptions) {
    this.now = options.now ?? Date.now;
    this.maxTokens = options.maxTokens ?? MAX_TOKENS;
    this.maxHolders = options.maxHolders ?? MAX_HOLDERS;
    this.writer = options.dataFile
      ? new ThrottledWriter(options.dataFile, () => this.serialize(), SAVE_INTERVAL_MS, (error) => options.logger.warn({ kind: errorKind(error) }, "holder index save failed"))
      : null;
  }

  start(): void {
    if (this.running) return;
    this.running = this.run().catch((error: unknown) => this.options.logger.error({ kind: errorKind(error) }, "holder index stopped"));
  }

  async stop(): Promise<void> {
    this.controller.abort();
    await this.running;
    await this.writer?.flush();
  }

  /** The token's holders when its history is read to the head; marks the token as wanted. */
  lookup(token: Address): HolderLookup {
    const entry = this.entryFor(token);
    if (!entry) return { status: "unavailable" };
    entry.wantedAt = this.now();
    if (entry.caughtUpAt > 0 && this.now() - entry.caughtUpAt <= READY_MAX_AGE_MS) {
      const holders = [...entry.replay.balances.entries()]
        .filter(([, balance]) => balance > 0n)
        .map(([address, balance]) => ({ address, balance, isContract: null }))
        .sort((a, b) => (a.balance === b.balance ? 0 : a.balance > b.balance ? -1 : 1));
      return { status: "ready", snapshot: { holders, firstIn: entry.replay.firstIn, source: "chain_index" } };
    }
    return { status: "indexing", progress: this.progress(entry) };
  }

  /** One unit of work: a single logs request for the token that needs it most. True when one ran. */
  async step(): Promise<boolean> {
    const now = this.now();
    for (const address of this.options.warm()) this.entryFor(address);
    const entry = this.next(now);
    if (!entry) return false;
    const head = await this.currentHead();
    const cursor = entry.scanned === null ? entry.from : entry.scanned + 1n;
    if (cursor > head) {
      entry.caughtUpAt = now;
      return false;
    }
    const step = await this.options.logs.step({ address: entry.address, topics: [TRANSFER_TOPIC] }, cursor, head, "forward");
    applyTransfers(entry.replay, step.logs);
    entry.scanned = step.to;
    if (entry.replay.balances.size > this.maxHolders) {
      this.prune(entry);
      if (entry.replay.balances.size > this.maxHolders) {
        this.tokens.delete(lower(entry.address));
        this.oversized.add(lower(entry.address));
        return true;
      }
    }
    if (step.to >= head) {
      entry.caughtUpAt = this.now();
      this.prune(entry);
    }
    this.writer?.schedule();
    return true;
  }

  private async run(): Promise<void> {
    await this.restore();
    const signal = this.controller.signal;
    let failures = 0;
    while (!signal.aborted) {
      await waitForActivity(signal);
      if (signal.aborted) break;
      let wait = IDLE_MS;
      try {
        wait = (await this.step()) ? PACE_MS : IDLE_MS;
        failures = 0;
      } catch (error) {
        failures += 1;
        wait = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(failures, 6));
        if (failures === 1 || failures % 25 === 0) this.options.logger.warn({ kind: error instanceof LogsRpcError ? error.reason : errorKind(error), failures }, "holder index retrying");
      }
      await sleep(wait, signal);
    }
  }

  private entryFor(token: Address): TokenHolders | null {
    const key = lower(token);
    const existing = this.tokens.get(key);
    if (existing) return existing;
    if (this.oversized.has(key)) return null;
    const launch = this.options.launchBlock(token);
    const from = launch !== null ? BigInt(launch) : (this.options.unlistedFrom ?? null);
    if (from === null) return null;
    const entry: TokenHolders = { address: getAddress(token), from, scanned: null, replay: { balances: new Map(), firstIn: new Map() }, caughtUpAt: 0, wantedAt: 0 };
    this.tokens.set(key, entry);
    this.evict();
    return entry;
  }

  /** Requested tokens behind the head first (most recent request first), then warm tokens due a refresh. */
  private next(now: number): TokenHolders | null {
    let best: TokenHolders | null = null;
    for (const entry of this.tokens.values()) {
      if (entry.wantedAt === 0 || now - entry.wantedAt > WANTED_MS) continue;
      if (entry.caughtUpAt > 0 && now - entry.caughtUpAt < REFRESH_MS) continue;
      if (!best || entry.wantedAt > best.wantedAt) best = entry;
    }
    if (best) return best;
    for (const address of this.options.warm()) {
      const entry = this.tokens.get(lower(address));
      if (entry && (entry.caughtUpAt === 0 || now - entry.caughtUpAt >= WARM_REFRESH_MS)) return entry;
    }
    return null;
  }

  private async currentHead(): Promise<bigint> {
    const now = this.now();
    if (this.head && now - this.head.at < HEAD_TTL_MS) return this.head.value;
    const value = await this.options.logs.head();
    this.head = { value, at: now };
    return value;
  }

  private progress(entry: TokenHolders): number | null {
    if (entry.scanned === null || !this.head) return entry.scanned === null ? 0 : null;
    const total = this.head.value - entry.from;
    if (total <= 0n) return 100;
    const done = Number(((entry.scanned - entry.from) * 1000n) / total) / 10;
    return Math.max(0, Math.min(100, done));
  }

  /** Drops zero balances and keeps first funding only for the largest holders, where clusters matter. */
  private prune(entry: TokenHolders): void {
    const { balances, firstIn } = entry.replay;
    for (const [address, balance] of balances) if (balance === 0n) balances.delete(address);
    if (firstIn.size <= FIRST_IN_KEPT) return;
    const keep = new Set(
      [...balances.entries()]
        .sort((a, b) => (a[1] === b[1] ? 0 : a[1] > b[1] ? -1 : 1))
        .slice(0, FIRST_IN_KEPT)
        .map(([address]) => address),
    );
    for (const address of firstIn.keys()) if (!keep.has(address)) firstIn.delete(address);
  }

  /** Past the token budget, forgets the tokens requested longest ago that are not warm. */
  private evict(): void {
    if (this.tokens.size <= this.maxTokens) return;
    const warm = new Set(this.options.warm().map(lower));
    const candidates = [...this.tokens.entries()].filter(([key]) => !warm.has(key)).sort((a, b) => a[1].wantedAt - b[1].wantedAt);
    for (const [key] of candidates) {
      if (this.tokens.size <= this.maxTokens) break;
      this.tokens.delete(key);
    }
  }

  private serialize(): unknown {
    return {
      version: 1,
      tokens: [...this.tokens.values()]
        .filter((t) => t.scanned !== null)
        .map((t) => ({
          address: t.address,
          from: t.from.toString(),
          scanned: t.scanned === null ? null : t.scanned.toString(),
          caughtUpAt: t.caughtUpAt,
          wantedAt: t.wantedAt,
          balances: [...t.replay.balances.entries()].filter(([, b]) => b !== 0n).map(([a, b]) => [a, b < 0n ? "0" : b.toString()]),
          firstIn: [...t.replay.firstIn.entries()].map(([a, f]) => [a, f.tx, f.from]),
        })),
    };
  }

  /** Loads the saved snapshots, if any. */
  async restore(): Promise<void> {
    if (!this.options.dataFile) return;
    const raw = await readJsonFile(this.options.dataFile);
    if (raw === null) return;
    const parsed = StoredHolders.safeParse(raw);
    if (!parsed.success) {
      this.options.logger.warn({ issues: parsed.error.issues.length }, "holder index file ignored");
      return;
    }
    for (const t of parsed.data.tokens) {
      this.tokens.set(lower(t.address), {
        address: t.address,
        from: BigInt(t.from),
        scanned: t.scanned === null ? null : BigInt(t.scanned),
        replay: {
          balances: new Map(t.balances.map(([a, b]) => [a, BigInt(b)])),
          firstIn: new Map(t.firstIn.map(([a, tx, from]) => [a, { tx: tx.toLowerCase() as Hex, from }])),
        },
        caughtUpAt: t.caughtUpAt,
        wantedAt: t.wantedAt,
      });
    }
    this.options.logger.info({ count: this.tokens.size }, "holder index loaded");
  }
}
