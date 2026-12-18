import { mkdirSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { getAddress, type Address, type Hex } from "viem";
import { errorKind, type Logger } from "@qi/core";
import type { MarketState } from "./market";
import type { Socials } from "./metadata";
import type { VersionCounts } from "./types";
import { factoryOf, type LaunchRecord } from "./venues";

export interface TokenMeta {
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

/** One launch as it is kept on disk. */
export interface StoredLaunch extends LaunchRecord {
  meta: TokenMeta | null;
  market: MarketState | null;
  poolId: Hex | null;
  /** Market cap in ETH when the row was written; ranks tokens that are not held in memory. */
  cap: number | null;
}

export interface StoredSnapshot {
  at: number;
  prices: Record<string, number>;
}

type Row = Record<string, unknown>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tokens (
  id INTEGER PRIMARY KEY,
  key BLOB NOT NULL UNIQUE,
  version INTEGER NOT NULL,
  factory BLOB NOT NULL,
  deployer BLOB NOT NULL,
  pair BLOB NOT NULL,
  created_block INTEGER NOT NULL,
  created_at INTEGER,
  curve BLOB,
  pool BLOB,
  start_tick INTEGER,
  position_id TEXT,
  pool_id BLOB,
  meta TEXT,
  market TEXT,
  search TEXT,
  cap REAL
);
CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS snapshots (at INTEGER PRIMARY KEY, prices TEXT NOT NULL);
`;

/** `search` (lowercased name and symbol) is set once metadata is read: those rows are the listed tokens. */
const INDEXES = `
CREATE INDEX IF NOT EXISTS tokens_pool ON tokens (pool_id) WHERE pool_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tokens_new ON tokens (created_block) WHERE search IS NOT NULL;
CREATE INDEX IF NOT EXISTS tokens_cap ON tokens (cap, created_block) WHERE search IS NOT NULL;
CREATE INDEX IF NOT EXISTS tokens_search ON tokens (search, cap, created_block) WHERE search IS NOT NULL;
CREATE INDEX IF NOT EXISTS tokens_unranked ON tokens (pair) WHERE search IS NOT NULL AND cap IS NULL;
CREATE INDEX IF NOT EXISTS tokens_unread ON tokens (created_block) WHERE search IS NULL;
CREATE INDEX IF NOT EXISTS tokens_unread_v3 ON tokens (created_block) WHERE search IS NULL AND version = 3;
`;

const SMALL_CACHE_KB = 8_000;
const IMPORT_CACHE_KB = 64_000;

const blob = (hex: string): Buffer => Buffer.from(hex.slice(2), "hex");
const blobOrNull = (hex: string | null): Buffer | null => (hex === null ? null : blob(hex));
const hexOf = (v: unknown): Hex => `0x${Buffer.from(v as Uint8Array).toString("hex")}`;
const addressOf = (v: unknown): Address => getAddress(hexOf(v));
const addressOrNull = (v: unknown): Address | null => (v === null || v === undefined ? null : addressOf(v));
const searchOf = (meta: TokenMeta | null): string | null => (meta ? `${meta.name}\n${meta.symbol}`.toLowerCase() : null);

function launchOf(row: Row): StoredLaunch {
  return {
    address: addressOf(row.key),
    factory: addressOf(row.factory),
    deployer: addressOf(row.deployer),
    pairToken: addressOf(row.pair),
    createdBlock: row.created_block as number,
    createdAt: row.created_at as number | null,
    curve: addressOrNull(row.curve),
    pool: addressOrNull(row.pool),
    startTick: row.start_tick as number | null,
    positionId: row.position_id as string | null,
    meta: row.meta === null ? null : (JSON.parse(row.meta as string) as TokenMeta),
    market: row.market === null ? null : (JSON.parse(row.market as string) as MarketState),
    poolId: row.pool_id === null ? null : hexOf(row.pool_id),
    cap: row.cap as number | null,
  };
}

/**
 * Every launch ever indexed, on disk. The indexer keeps only a small working set in memory and asks
 * this store for the rest, so memory, start-up and saves do not grow with the number of launches.
 */
export class LaunchStore {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private counts: VersionCounts = { v1: 0, v2: 0, v3: 0 };
  private listedCount = 0;

  /** `file` null keeps the database in memory. `deferIndexes`: the caller creates them after a bulk import. */
  constructor(file: string | null, logger: Logger, deferIndexes = false) {
    this.db = LaunchStore.open(file, logger);
    if (!deferIndexes) this.createIndexes();
    const saved = this.getState("counts");
    if (saved) {
      const parsed = JSON.parse(saved) as VersionCounts & { listed: number };
      this.counts = { v1: parsed.v1, v2: parsed.v2, v3: parsed.v3 };
      this.listedCount = parsed.listed;
    }
  }

  private static open(file: string | null, logger: Logger): DatabaseSync {
    const prepare = (path: string): DatabaseSync => {
      const db = new DatabaseSync(path);
      try {
        db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -${SMALL_CACHE_KB}; ${SCHEMA}`);
      } catch (error) {
        db.close();
        throw error;
      }
      return db;
    };
    if (file === null) return prepare(":memory:");
    mkdirSync(dirname(file), { recursive: true });
    try {
      return prepare(file);
    } catch (error) {
      // The index can always be rebuilt from the chain: set an unreadable file aside and start again.
      logger.warn({ kind: errorKind(error) }, "launchpad index unreadable, rebuilding");
      renameSync(file, `${file}.${Date.now()}.bad`);
      return prepare(file);
    }
  }

  createIndexes(): void {
    this.db.exec(INDEXES);
  }

  private sql(text: string): StatementSync {
    let statement = this.statements.get(text);
    if (!statement) {
      statement = this.db.prepare(text);
      this.statements.set(text, statement);
    }
    return statement;
  }

  /** Runs `work` in one transaction together with the counters it changed. */
  private write(work: () => void): void {
    const before = { counts: { ...this.counts }, listed: this.listedCount };
    this.db.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.setState("counts", JSON.stringify({ ...this.counts, listed: this.listedCount }));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      this.counts = before.counts;
      this.listedCount = before.listed;
      throw error;
    }
  }

  get byVersion(): VersionCounts {
    return { ...this.counts };
  }

  get count(): number {
    return this.counts.v1 + this.counts.v2 + this.counts.v3;
  }

  /** Launches whose metadata is read. */
  get listed(): number {
    return this.listedCount;
  }

  has(address: string): boolean {
    return this.sql("SELECT 1 FROM tokens WHERE key = ?").get(blob(address)) !== undefined;
  }

  get(address: string): StoredLaunch | null {
    const row = this.sql("SELECT * FROM tokens WHERE key = ?").get(blob(address));
    return row ? launchOf(row) : null;
  }

  launchBlock(address: string): number | null {
    const row = this.sql("SELECT created_block FROM tokens WHERE key = ?").get(blob(address));
    return row ? (row.created_block as number) : null;
  }

  /** Pair currency of the launch that trades in this v4 pool, or null when no launch does. */
  pairOfPool(poolId: string): Address | null {
    const row = this.sql("SELECT pair FROM tokens WHERE pool_id = ?").get(blob(poolId));
    return row ? addressOf(row.pair) : null;
  }

  /** Adds launches not stored yet and returns those. */
  insert(launches: readonly StoredLaunch[]): StoredLaunch[] {
    if (launches.length === 0) return [];
    const added: StoredLaunch[] = [];
    this.write(() => {
      for (const t of launches) {
        const version = factoryOf(t.factory)?.version;
        if (!version) continue;
        if (Number(this.sql(`${INSERT} ON CONFLICT (key) DO NOTHING`).run(...insertValues(t, version)).changes) === 0) continue;
        this.counts[`v${version}`] += 1;
        if (t.meta) this.listedCount += 1;
        added.push(t);
      }
    });
    return added;
  }

  /** Writes what changes after launch: time, pool, metadata, market and cap. */
  update(launches: Iterable<StoredLaunch>): void {
    this.write(() => {
      for (const t of launches) {
        const key = blob(t.address);
        const row = this.sql("SELECT meta, created_at, pool_id FROM tokens WHERE key = ?").get(key);
        if (!row) continue;
        this.sql("UPDATE tokens SET market = ?, cap = ? WHERE key = ?").run(t.market ? JSON.stringify(t.market) : null, t.cap, key);
        const meta = t.meta ? JSON.stringify(t.meta) : null;
        if (meta !== row.meta || t.createdAt !== row.created_at || (row.pool_id === null) !== (t.poolId === null)) {
          this.sql("UPDATE tokens SET meta = ?, search = ?, created_at = ?, pool_id = ? WHERE key = ?").run(meta, searchOf(t.meta), t.createdAt, blobOrNull(t.poolId), key);
          this.listedCount += Number(meta !== null) - Number(row.meta !== null);
        }
      }
    });
  }

  /** Bulk load of a saved index: rows already present take the saved metadata and market. */
  import(launches: readonly StoredLaunch[]): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const t of launches) {
        const version = factoryOf(t.factory)?.version;
        if (!version) continue;
        this.sql(
          `${INSERT} ON CONFLICT (key) DO UPDATE SET meta = excluded.meta, search = excluded.search, market = excluded.market, cap = excluded.cap, pool_id = excluded.pool_id, created_at = coalesce(created_at, excluded.created_at)`,
        ).run(...insertValues(t, version));
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  beginImport(): void {
    this.db.exec(`PRAGMA cache_size = -${IMPORT_CACHE_KB}`);
  }

  /** Builds the indexes and counters once a bulk load is complete. */
  finishImport(state: Record<string, string>): void {
    this.createIndexes();
    this.write(() => {
      const counts: VersionCounts = { v1: 0, v2: 0, v3: 0 };
      let listed = 0;
      for (const row of this.sql("SELECT version, count(*) AS n, count(search) AS listed FROM tokens GROUP BY version").all()) {
        counts[`v${row.version as 1 | 2 | 3}`] = row.n as number;
        listed += row.listed as number;
      }
      this.counts = counts;
      this.listedCount = listed;
      for (const [k, v] of Object.entries(state)) this.setState(k, v);
    });
    this.db.exec(`PRAGMA cache_size = -${SMALL_CACHE_KB}; PRAGMA wal_checkpoint(TRUNCATE)`);
  }

  /** Listed launches by market cap or by launch block, highest first. */
  page(sort: "top" | "new", limit: number, offset = 0): StoredLaunch[] {
    return this.rows(this.pageIds(sort, limit, offset));
  }

  /** The same page a few rows at a time, for a caller that must not hold up requests. */
  *pages(sort: "top" | "new", limit: number, size: number): Generator<StoredLaunch[]> {
    const ids = this.pageIds(sort, limit, 0);
    for (let i = 0; i < ids.length; i += size) yield this.rows(ids.slice(i, i + size));
  }

  private pageIds(sort: "top" | "new", limit: number, offset: number): Row[] {
    const order = sort === "top" ? "cap DESC, created_block DESC" : "created_block DESC";
    // Ids first: skipping to a deep page then reads the index alone.
    return this.sql(`SELECT id FROM tokens WHERE search IS NOT NULL ORDER BY ${order} LIMIT ? OFFSET ?`).all(limit, offset);
  }

  private rows(ids: readonly Row[]): StoredLaunch[] {
    const launches: StoredLaunch[] = [];
    for (const { id } of ids) {
      const row = this.sql("SELECT * FROM tokens WHERE id = ?").get(id as number);
      if (row) launches.push(launchOf(row));
    }
    return launches;
  }

  /** Listed launches whose name or symbol contains the text, or whose address starts with it. */
  search(needle: string, sort: "top" | "new", limit: number, offset: number): { total: number; launches: StoredLaunch[] } {
    const args: SQLInputValue[] = [needle];
    let match = "instr(search, ?) > 0";
    if (/^0x[0-9a-f]{1,40}$/.test(needle)) {
      const prefix = needle.slice(2);
      match = `(${match} OR id IN (SELECT id FROM tokens WHERE key BETWEEN ? AND ?))`;
      args.push(Buffer.from(prefix.padEnd(40, "0"), "hex"), Buffer.from(prefix.padEnd(40, "f"), "hex"));
    }
    const where = `FROM tokens WHERE search IS NOT NULL AND ${match}`;
    const total = this.sql(`SELECT count(*) AS n ${where}`).get(...args)?.n as number;
    // The unary plus keeps the scan on the covering search index instead of walking a sort index row by row.
    const order = sort === "top" ? "+cap DESC, +created_block DESC" : "+created_block DESC";
    const ids = this.sql(`SELECT id ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
    return { total, launches: this.rows(ids) };
  }

  /** Listed launches against this pair that were saved before the pair had a price. */
  unranked(pair: string, limit: number): StoredLaunch[] {
    return this.rows(this.sql("SELECT id FROM tokens WHERE search IS NOT NULL AND cap IS NULL AND pair = ? LIMIT ?").all(blob(pair), limit));
  }

  /** Sets market caps alone. */
  rank(caps: readonly { address: Address; cap: number }[]): void {
    this.write(() => {
      for (const { address, cap } of caps) this.sql("UPDATE tokens SET cap = ? WHERE key = ?").run(cap, blob(address));
    });
  }

  /** Launches still without metadata: the newest since `fromBlock`, then every instant launch. */
  unread(fromBlock: number, limit: number): Address[] {
    const instant = this.sql("SELECT key FROM tokens WHERE search IS NULL AND version = 3 ORDER BY created_block DESC LIMIT ?").all(limit);
    const recent = this.sql("SELECT key FROM tokens WHERE search IS NULL AND created_block >= ? ORDER BY created_block DESC LIMIT ?").all(fromBlock, limit);
    return [...new Set([...recent, ...instant].map((row) => addressOf(row.key)))];
  }

  getState(key: string): string | null {
    const row = this.sql("SELECT v FROM state WHERE k = ?").get(key);
    return row ? (row.v as string) : null;
  }

  setState(key: string, value: string): void {
    this.sql("INSERT INTO state (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v").run(key, value);
  }

  snapshots(): StoredSnapshot[] {
    return this.sql("SELECT at, prices FROM snapshots ORDER BY at").all().map((row) => ({ at: row.at as number, prices: JSON.parse(row.prices as string) as Record<string, number> }));
  }

  /** Keeps the latest `keep` snapshots. */
  addSnapshot(snapshot: StoredSnapshot, keep: number): void {
    this.sql("INSERT INTO snapshots (at, prices) VALUES (?, ?) ON CONFLICT (at) DO UPDATE SET prices = excluded.prices").run(snapshot.at, JSON.stringify(snapshot.prices));
    this.sql("DELETE FROM snapshots WHERE at NOT IN (SELECT at FROM snapshots ORDER BY at DESC LIMIT ?)").run(keep);
  }

  /** Folds the write-ahead log into the database file. */
  checkpoint(): void {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }
}

const INSERT =
  "INSERT INTO tokens (key, version, factory, deployer, pair, created_block, created_at, curve, pool, start_tick, position_id, pool_id, meta, market, search, cap) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

function insertValues(t: StoredLaunch, version: number): SQLInputValue[] {
  return [
    blob(t.address),
    version,
    blob(t.factory),
    blob(t.deployer),
    blob(t.pairToken),
    t.createdBlock,
    t.createdAt,
    blobOrNull(t.curve),
    blobOrNull(t.pool),
    t.startTick,
    t.positionId,
    blobOrNull(t.poolId),
    t.meta ? JSON.stringify(t.meta) : null,
    t.market ? JSON.stringify(t.market) : null,
    searchOf(t.meta),
    t.cap,
  ];
}
