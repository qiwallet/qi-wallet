import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getAddress, type Address, type PublicClient } from "viem";
import { noopLogger, type Logger } from "@qi/core";
import { needsReaders } from "../src/activity";
import { LaunchpadIndexer } from "../src/launchpad/indexer";
import { readSavedIndex } from "../src/launchpad/legacy";
import { LaunchStore, type StoredLaunch } from "../src/launchpad/store";
import { LogsClient } from "../src/logs/client";

const ZERO = "0x0000000000000000000000000000000000000000";
const CURVE_FACTORY = "0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e";
const INSTANT_FACTORY = "0x134216dE473810945cD63d6c874e7a5c42E64ced";
const addressAt = (n: number): Address => getAddress(`0xaa${n.toString(16).padStart(38, "0")}`);
const poolAt = (n: number): `0x${string}` => `0x${n.toString(16).padStart(64, "b")}`;

function launch(n: number, extra: Partial<StoredLaunch> = {}): StoredLaunch {
  return {
    address: addressAt(n),
    factory: CURVE_FACTORY,
    deployer: addressAt(900_000),
    pairToken: ZERO,
    createdBlock: 1_000 + n,
    createdAt: null,
    curve: addressAt(500_000 + n),
    pool: null,
    startTick: null,
    positionId: null,
    meta: { name: `Token ${n}`, symbol: `T${n}`, decimals: 18, totalSupply: "1000000000000000000000000000", logo: null, description: "", socials: {}, hook: null },
    market: null,
    poolId: poolAt(n),
    cap: n,
    ...extra,
  };
}

const unread = (n: number, extra: Partial<StoredLaunch> = {}): StoredLaunch => launch(n, { meta: null, cap: null, ...extra });
const tempDir = (): string => mkdtempSync(join(tmpdir(), "launch-store-"));

describe("launch store", () => {
  it("keeps each launch once and counts launches and listed tokens", () => {
    const store = new LaunchStore(null, noopLogger);
    expect(store.insert([launch(1), unread(2), launch(1)])).toHaveLength(2);
    expect(store.insert([launch(1)])).toHaveLength(0);
    expect(store.insert([launch(3, { factory: addressAt(77) })])).toHaveLength(0);
    expect([store.count, store.listed, store.byVersion]).toEqual([2, 1, { v1: 0, v2: 2, v3: 0 }]);
    store.update([launch(2, { createdAt: 5 })]);
    store.update([launch(2, { createdAt: 5 })]);
    expect(store.listed).toBe(2);
    expect(store.get(addressAt(2))).toEqual(launch(2, { createdAt: 5 }));
    expect(store.get(addressAt(9))).toBeNull();
    expect(store.launchBlock(addressAt(1))).toBe(1_001);
    expect(store.pairOfPool(poolAt(1))).toBe(ZERO);
    expect(store.pairOfPool(poolAt(8))).toBeNull();
  });

  it("pages by market cap and by launch block", () => {
    const store = new LaunchStore(null, noopLogger);
    store.insert([launch(1, { cap: 50 }), launch(2, { cap: null }), launch(3, { cap: 70 }), unread(4)]);
    expect(store.page("top", 10).map((t) => t.createdBlock - 1_000)).toEqual([3, 1, 2]);
    expect(store.page("new", 2, 1).map((t) => t.createdBlock - 1_000)).toEqual([2, 1]);
  });

  it("searches names, symbols and address prefixes among listed tokens", () => {
    const store = new LaunchStore(null, noopLogger);
    store.insert([launch(0x12), launch(0x13), unread(0x14)]);
    expect(store.search("t19", "top", 10, 0)).toMatchObject({ total: 1, launches: [{ address: addressAt(0x13) }] });
    expect(store.search("token", "new", 1, 1)).toMatchObject({ total: 2, launches: [{ address: addressAt(0x12) }] });
    expect(store.search(addressAt(0x12).toLowerCase(), "top", 10, 0).launches.map((t) => t.address)).toEqual([addressAt(0x12)]);
    expect(store.search("0xaa0", "top", 10, 0).total).toBe(2);
    expect(store.search("%", "top", 10, 0).total).toBe(0);
  });

  it("asks for metadata of recent launches and of every instant launch", () => {
    const store = new LaunchStore(null, noopLogger);
    store.insert([unread(1), unread(2, { factory: INSTANT_FACTORY }), unread(50), launch(60)]);
    expect(store.unread(1_040, 10)).toEqual([addressAt(50), addressAt(2)]);
  });

  it("finds launches saved before their pair had a price, until they are ranked", () => {
    const store = new LaunchStore(null, noopLogger);
    const pair = addressAt(700);
    store.insert([launch(1, { pairToken: pair, cap: null }), launch(2, { pairToken: pair }), launch(3, { cap: null }), unread(4, { pairToken: pair })]);
    expect(store.unranked(pair, 10).map((t) => t.address)).toEqual([addressAt(1)]);
    store.rank([{ address: addressAt(1), cap: 99 }]);
    expect(store.unranked(pair, 10)).toEqual([]);
    expect(store.page("top", 1)[0]?.address).toBe(addressAt(1));
    expect([store.count, store.listed]).toEqual([4, 3]);
  });

  it("survives a restart and replaces an unreadable file", () => {
    const file = join(tempDir(), "launchpad.db");
    const first = new LaunchStore(file, noopLogger);
    first.insert([launch(1)]);
    first.setState("range", "x");
    first.addSnapshot({ at: 1, prices: { a: 1 } }, 2);
    first.addSnapshot({ at: 2, prices: { a: 2 } }, 2);
    first.addSnapshot({ at: 3, prices: { a: 3 } }, 2);
    const second = new LaunchStore(file, noopLogger);
    expect([second.count, second.listed, second.getState("range")]).toEqual([1, 1, "x"]);
    expect(second.snapshots().map((s) => s.at)).toEqual([2, 3]);

    const broken = join(tempDir(), "launchpad.db");
    writeFileSync(broken, "not a database, but long enough to be read as a header of one");
    const warnings: string[] = [];
    const logger: Logger = { ...noopLogger, warn: (_o, message) => void warnings.push(message ?? "") };
    expect(new LaunchStore(broken, logger).count).toBe(0);
    expect(warnings).toEqual(["launchpad index unreadable, rebuilding"]);
  });
});

describe("saved index reader", () => {
  it("reads tokens one by one across chunk borders, whatever their text holds", async () => {
    const file = join(tempDir(), "saved.json");
    const tokens = Array.from({ length: 9_000 }, (_, n) => ({ n, text: `"]}[{\\ é ${"x".repeat(n % 400)}`, nested: { list: [1, [2]], none: null } }));
    writeFileSync(file, JSON.stringify({ version: 2, pairs: { a: [1] }, tokens, snapshots: [{ at: 1 }] }));
    const seen: unknown[] = [];
    let header: unknown;
    let footer: unknown;
    expect(await readSavedIndex(file, { header: (v) => ((header = v), true), tokens: (batch) => void seen.push(...batch), footer: (v) => (footer = v) })).toBe(true);
    expect(header).toEqual({ version: 2, pairs: { a: [1] }, tokens: [] });
    expect(seen).toEqual(tokens);
    expect(footer).toEqual({ snapshots: [{ at: 1 }] });
  });

  it("refuses a missing, cut off or unwanted file", async () => {
    const reader = { header: () => true, tokens: () => {}, footer: () => {} };
    const file = join(tempDir(), "saved.json");
    expect(await readSavedIndex(file, reader)).toBe(false);
    writeFileSync(file, '{"version":2,"tokens":[{"a":1},{"a"');
    expect(await readSavedIndex(file, reader)).toBe(false);
    writeFileSync(file, '{"version":2,"tokens":[]}');
    expect(await readSavedIndex(file, reader)).toBe(true);
    expect(await readSavedIndex(file, { ...reader, header: () => false })).toBe(false);
  });
});

describe("working set", () => {
  const build = (file: string, client: Partial<PublicClient> = {}) =>
    new LaunchpadIndexer({
      client: client as PublicClient,
      logs: new LogsClient({ urls: ["https://logs.invalid"] }),
      multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
      logger: noopLogger,
      dataFile: file,
      ethUsd: () => 3000,
    });

  it("serves launches beyond the working set from disk", async () => {
    const file = join(tempDir(), "launchpad.db");
    const market = (n: number) => ({ kind: "curve" as const, tokenReserve: "800000000000000000000000000", quoteReserve: `${n}000000000000000000`, realQuote: "1", threshold: "10", graduated: false, at: 1 });
    const seed = new LaunchStore(file, noopLogger);
    // The seeded launchpad token is listed as well, with no market.
    seed.insert(Array.from({ length: 4_000 }, (_, i) => launch(i + 1, { market: market(i + 1), cap: (i + 1) * 1.25 })));
    seed.insert([unread(5_000)]);
    const idx = build(file);
    await idx.restore();
    expect(idx.balanceTokens()).toHaveLength(2_000);
    expect(idx.list({ sort: "top", limit: 2, offset: 0 }).tokens.map((t) => t.symbol)).toEqual(["T4000", "T3999"]);
    const deep = idx.list({ sort: "top", limit: 2, offset: 3_000 });
    expect([deep.total, ...deep.tokens.map((t) => t.symbol)]).toEqual([4_000, "T1000", "T999"]);
    expect(idx.list({ sort: "new", limit: 1, offset: 3_999 }).tokens.map((t) => t.symbol)).toEqual(["T1"]);
    expect(idx.list({ sort: "top", q: "token 7", limit: 100, offset: 0 }).total).toBe(111);
    // A launch far down the list is still recognized and still opens.
    expect(idx.isLaunched(addressAt(3))).toBe(true);
    expect(idx.isLaunched(addressAt(5_000))).toBe(true);
    expect(idx.launchBlock(addressAt(3))).toBe(1_003);
    expect(idx.detail(addressAt(3))).toMatchObject({ symbol: "T3", stage: "curve" });
    expect(idx.detail(addressAt(5_000))).toBeNull();
    expect(idx.isLaunched(addressAt(6_000))).toBe(false);
  });

  it("keeps serving what it knows when a token cannot be read again", async () => {
    const file = join(tempDir(), "launchpad.db");
    new LaunchStore(file, noopLogger).insert([launch(1), unread(2)]);
    let reads = 0;
    const idx = build(file, { readContract: (async () => ((reads += 1), Promise.reject(new Error("down")))) as unknown as PublicClient["readContract"] });
    await idx.restore();
    await Promise.all([idx.open(addressAt(1)), idx.open(addressAt(1))]);
    expect(reads).toBe(1);
    expect(idx.detail(addressAt(1))).toMatchObject({ symbol: "T1" });
    await idx.open(addressAt(2));
    expect(idx.detail(addressAt(2))).toBeNull();
    await idx.open(addressAt(3));
    expect(reads).toBe(2);
  });

  it("reads a pool again for a trade, not for a look", async () => {
    const file = join(tempDir(), "launchpad.db");
    const market = { kind: "curve" as const, tokenReserve: "1000", quoteReserve: "1000", realQuote: "1", threshold: "10", graduated: false, at: Date.now() - 20 * 60_000 };
    new LaunchStore(file, noopLogger).insert([launch(1, { market })]);
    let reads = 0;
    const idx = build(file, { readContract: (async () => ((reads += 1), [])) as unknown as PublicClient["readContract"] });
    await idx.restore();
    await idx.open(addressAt(1));
    expect(reads).toBe(0);
    await idx.openForTrade(addressAt(1));
    expect(reads).toBe(1);
  });

  it("does not call a pool foreign before the scan has caught up", async () => {
    const file = join(tempDir(), "launchpad.db");
    const store = new LaunchStore(file, noopLogger);
    store.insert([launch(1)]);
    store.setState("range", JSON.stringify({ low: "8000000", high: "133700000" }));
    const idx = build(file);
    await idx.restore();
    expect(idx.indexing().done).toBe(true);
    expect(idx.isEthLaunchPool(poolAt(1))).toBe(true);
    expect(idx.isEthLaunchPool(poolAt(2))).toBeNull();
  });
});

describe("reader activity", () => {
  it("wakes the readers only for requests that need launchpad data", () => {
    const wakes = ["/api/launchpad/tokens?sort=top", `/api/launchpad/token/${ZERO}/candles`, "/api/launchpad/quote?x=1", `/api/token/${ZERO}`, `/api/wallet/${ZERO}/balances`, "/api/mind/chat", "/api/campaign/record"];
    const sleeps = ["/", "/app", "/api/health", "/api/health?x=1", "/api/price/eth", "/api/live", "/api/mind", "/api/campaign", `/api/launchpad/logo/${ZERO}`, "/wp-admin/install.php", "/.well-known/security.txt", "/api/tokens"];
    expect(wakes.filter((url) => !needsReaders(url))).toEqual([]);
    expect(sleeps.filter(needsReaders)).toEqual([]);
  });
});
