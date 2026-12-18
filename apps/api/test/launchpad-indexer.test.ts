import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getAddress, type Address, type Hex, type PublicClient } from "viem";
import { noopLogger } from "@qi/core";
import type { FeedItem } from "../src/launchpad/feed";
import { changeOverHour, LaunchpadIndexer } from "../src/launchpad/indexer";
import { LAUNCH_LOWER_TICK, LAUNCH_UPPER_TICK, poolIdOf, rangeReserve, sqrtPriceAtTick, tokenPriceInPair, type PoolKey } from "../src/launchpad/pool";
import { decodeLaunch, LAUNCHPAD_TOKEN } from "../src/launchpad/venues";
import { LogsClient, type ChainLog } from "../src/logs/client";
import logs from "./fixtures/launch-logs.json" with { type: "json" };

const NOW = 1_765_300_000_000;
const FRESH = NOW - 5_000;
const HOOK = "0xB496109611aAFb4F4B3792fff19F7bc80e5D65Cc";
const CURVE_HOOK = "0xE5e702641Ea86F4ae6cC3cDaeD2B886f976Be044";
const A = "0x55ABE01CE2864E5B3Fb0F4C9Bb0C944c5B17E121";
const B = "0xcFf5545Dc0Dc70Ec4a391E273BD7720720F94F22";
const C = "0x1DB5de3911fda6A1270640ffEC83b4df2bbaE2a5";
const CRV = "0x1111111111111111111111111111111111111111";
const GRD = "0x2222222222222222222222222222222222222222";
const OLD = "0x3333333333333333333333333333333333333333";
const USD = "0x4444444444444444444444444444444444444444";
const OWN = LAUNCHPAD_TOKEN.address;
const ZERO = "0x0000000000000000000000000000000000000000";
const WETH = "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const FACTORY = {
  instant: "0x134216dE473810945cD63d6c874e7a5c42E64ced",
  curve: "0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e",
  curveEarly: "0x7E1EAbd52Ae29598e6483F72dCf1a70b14284dB8",
  direct: "0x332F85E7e323214B2D55286414B059ebB1F2A044",
  pool: "0x0c37a24F5D23A486FA692d1500881d698B1F77a4",
} as const;
const LIQUIDITY = "41100304256121642060962";
const SUPPLY = "1000000000000000000000000000";

function meta(symbol: string, hook: string | null) {
  return { name: `${symbol} name`, symbol, decimals: 18, totalSupply: SUPPLY, logo: null, description: "", socials: { website: "https://example.org/" }, hook };
}

function tempFile(): string {
  return join(mkdtempSync(join(tmpdir(), "launchpad-")), "launchpad.json");
}

function indexer(dataFile: string | null, now: () => number = () => NOW): LaunchpadIndexer {
  return new LaunchpadIndexer({
    client: {} as PublicClient,
    logs: new LogsClient({ urls: ["https://logs.invalid"] }),
    multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11",
    logger: noopLogger,
    dataFile: dataFile === null ? null : `${dataFile}.db`,
    savedFile: dataFile,
    ethUsd: () => 3000,
    now,
  });
}

function chainLog(raw: { address: string; topics: string[]; data: string; blockNumber: string; blockTimestamp: string; transactionHash: string; logIndex: string }): ChainLog {
  return {
    address: getAddress(raw.address),
    topics: raw.topics as Hex[],
    data: raw.data as Hex,
    blockNumber: BigInt(raw.blockNumber),
    blockTimestamp: Number(raw.blockTimestamp),
    transactionHash: raw.transactionHash as Hex,
    logIndex: Number(raw.logIndex),
  };
}

/** The first saved format: instant launches only, with their v4 pool state. */
function savedV1(): string {
  const file = tempFile();
  const token = (address: string, block: number, tick: number, symbol: string, withMeta = true) => ({
    address,
    deployer: "0x18377963f664284213ceb9be91909b28852657f4",
    pairToken: ZERO,
    createdBlock: block,
    createdAt: 1_765_280_000 + block - 133_600_000,
    positionId: "4459910",
    startTick: 202000,
    meta: withMeta ? meta(symbol, HOOK) : null,
    pool: { sqrtPriceX96: sqrtPriceAtTick(tick).toString(), tick, liquidity: LIQUIDITY },
  });
  const hourAgo = NOW - 60 * 60_000;
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      low: "123303955",
      high: "133700000",
      tokens: [token(A, 133_646_647, 201999, "AAA"), token(B, 133_639_589, 201661, "BBB"), token(C, 133_626_199, 201789, "CCC"), token("0xf5dc4931a86fd209e11c63257f5683ff116f6b9c", 133_626_188, 201999, "DDD", false)],
      snapshots: [{ at: hourAgo, prices: { [B.toLowerCase()]: 1.7e-9, [C.toLowerCase()]: 1.9e-9 } }],
    }),
  );
  return file;
}

const v4Market = (tick: number) => ({ kind: "v4", sqrtPriceX96: sqrtPriceAtTick(tick).toString(), tick, liquidity: LIQUIDITY, at: FRESH });
const curveMarket = (tokenReserve: string, quoteReserve: string, realQuote: string, threshold: string) => ({ kind: "curve", tokenReserve, quoteReserve, realQuote, threshold, graduated: false, at: FRESH });

function stored(address: string, factory: string, symbol: string, market: unknown, extra: { pairToken?: string; curve?: string; pool?: string; startTick?: number; hook?: string; createdBlock: number }) {
  return {
    address,
    factory,
    deployer: "0x18377963f664284213ceb9be91909b28852657f4",
    pairToken: extra.pairToken ?? ZERO,
    createdBlock: extra.createdBlock,
    createdAt: 1_765_000_000,
    curve: extra.curve ?? null,
    pool: extra.pool ?? null,
    startTick: extra.startTick ?? null,
    positionId: null,
    meta: meta(symbol, extra.hook ?? null),
    market,
  };
}

/** One token per venue: instant, curve (ETH and USDG), graduated curves of both hooks, and the V1 launchpad token. */
function savedV2(): string {
  const file = tempFile();
  writeFileSync(
    file,
    JSON.stringify({
      version: 2,
      low: "8000000",
      high: "133700000",
      pairDecimals: {},
      tokens: [
        stored(B, FACTORY.instant, "BBB", v4Market(201661), { startTick: 202000, hook: HOOK, createdBlock: 133_639_589 }),
        stored(CRV, FACTORY.curve, "CRV", curveMarket("800000000000000000000000000", "2000000000000000000", "1000000000000000000", "4000000000000000000"), { curve: "0x5555555555555555555555555555555555555555", createdBlock: 120_000_000 }),
        stored(GRD, FACTORY.curve, "GRD", v4Market(190000), { curve: "0x6666666666666666666666666666666666666666", createdBlock: 110_000_000 }),
        stored(OLD, FACTORY.curveEarly, "OLD", v4Market(200000), { curve: "0x7777777777777777777777777777777777777777", createdBlock: 30_000_000 }),
        stored(USD, FACTORY.curve, "USD", curveMarket("900000000000000000000000000", "9000000000", "4500000000", "9000000000"), { curve: "0x8888888888888888888888888888888888888888", pairToken: USDG, createdBlock: 107_907_299 }),
        stored(OWN, FACTORY.pool, "OWN", { kind: "v3", sqrtPriceX96: sqrtPriceAtTick(104000).toString(), tick: 104000, liquidity: LIQUIDITY, pairBalance: "500000000000000000000", at: FRESH }, { pairToken: WETH, pool: LAUNCHPAD_TOKEN.pool!, createdBlock: 8_963_150 }),
      ],
      snapshots: [],
    }),
  );
  return file;
}

function feedItem(address: string, factory: string, priceQuote: number | null, extra: Partial<FeedItem> = {}): FeedItem {
  return { address: getAddress(address), factory: getAddress(factory), launchedBlock: null, pairToken: ZERO, priceQuote, pairUsd: null, circulating: null, lastTradeAt: null, logo: null, createdAt: null, socials: null, ...extra };
}

function summary(idx: LaunchpadIndexer, address: string) {
  return idx.list({ sort: "top", limit: 50, offset: 0 }).tokens.find((t) => t.address === getAddress(address));
}

describe("launch events", () => {
  it("decodes a pool launch into the seeded launchpad token record", () => {
    expect(decodeLaunch(chainLog(logs.poolLaunch))).toEqual(LAUNCHPAD_TOKEN);
    expect(decodeLaunch(chainLog(logs.poolCompanion))).toBeNull();
  });

  it("decodes curve launches with a native or token quote", () => {
    expect(decodeLaunch(chainLog(logs.curveLaunchEth))).toEqual({
      address: getAddress("0x51250b135174ca09450ec01c4aff73cf69dbb590"),
      factory: FACTORY.curve,
      deployer: getAddress("0x15d24b87794b22c283138149560136fce2e0aca1"),
      pairToken: ZERO,
      createdBlock: 40_138_679,
      createdAt: 0x6a84fc5c,
      curve: getAddress("0x61e594fe05bf3dda482e6cad961cdf01f002a58a"),
      pool: null,
      startTick: null,
      positionId: null,
    });
    expect(decodeLaunch(chainLog(logs.curveLaunchUsdg))).toMatchObject({ address: getAddress("0x6c3ced8c674df525d682bf54cad7f2c3dd420cf7"), pairToken: USDG, createdBlock: 107_907_299 });
  });

  it("decodes a direct launch only when its pool id matches the factory pool key", () => {
    expect(decodeLaunch(chainLog(logs.directLaunch))).toEqual({
      address: getAddress("0x2a13008cc2f5a853f6fb21cbd90841806c64b247"),
      factory: FACTORY.direct,
      deployer: getAddress("0xd3f975aacb33956d3a98d4c28df980cb82228117"),
      pairToken: ZERO,
      createdBlock: 74_577_500,
      createdAt: 0x6aba0708,
      curve: null,
      pool: null,
      startTick: null,
      positionId: null,
    });
    const forged = chainLog({ ...logs.directLaunch, topics: [logs.directLaunch.topics[0]!, `0x${"ab".repeat(32)}`] });
    expect(decodeLaunch(forged)).toBeNull();
  });

  it("ignores unregistered emitters and pool launches outside the known pool factory", () => {
    expect(decodeLaunch({ ...chainLog(logs.curveLaunchEth), address: "0x9999999999999999999999999999999999999999" })).toBeNull();
    const topics = [...logs.poolLaunch.topics];
    topics[3] = `0x${"0".repeat(24)}${"12".repeat(20)}`;
    expect(decodeLaunch(chainLog({ ...logs.poolLaunch, topics }))).toBeNull();
  });
});

describe("launchpad index", () => {
  it("migrates the first saved format and rescans every factory from its tail", async () => {
    const idx = indexer(savedV1());
    await idx.restore();
    const byVersion = { v1: 1, v2: 0, v3: 4 };
    expect(idx.health()).toEqual({ count: 5, byVersion, done: false, feedAt: null, latestBlock: 133_700_000 });
    const fresh = idx.list({ sort: "new", limit: 50, offset: 0 });
    expect(fresh.total).toBe(3);
    expect(fresh.tokens.map((t) => t.symbol)).toEqual(["AAA", "BBB", "CCC"]);
    expect(fresh.indexing).toEqual({ done: false, scannedFrom: null, latestBlock: 133_700_000, count: 5, byVersion });
    const top = idx.list({ sort: "top", limit: 50, offset: 0 }).tokens;
    expect(top.map((t) => t.symbol)).toEqual(["BBB", "CCC", "AAA"]);
    expect(top[0]).toMatchObject({ version: 3, stage: "pool", tradable: true, curveProgress: null, priceAt: null, liquidity: LIQUIDITY });
    expect(top[0]!.marketCapEth!).toBeCloseTo(1.7474, 3);
    expect(top[0]!.liquidityEth!).toBeCloseTo(0.028875, 5);
    const movers = idx.list({ sort: "movers", limit: 50, offset: 0 }).tokens;
    expect(movers.map((t) => t.symbol)).toEqual(["CCC", "BBB", "AAA"]);
    expect(movers[0]!.change1h).toBeCloseTo(-9.21, 1);
    expect(movers[2]!.change1h).toBeNull();
    expect(idx.list({ sort: "new", q: "bb", limit: 50, offset: 0 }).tokens.map((t) => t.symbol)).toEqual(["BBB"]);
    expect(idx.list({ sort: "new", q: "0x1db5", limit: 50, offset: 0 }).tokens.map((t) => t.symbol)).toEqual(["CCC"]);
    expect(idx.list({ sort: "new", limit: 1, offset: 1 }).tokens.map((t) => t.symbol)).toEqual(["BBB"]);
  });

  it("serves token detail with the pool key and only priced pools as tradable", async () => {
    const idx = indexer(savedV1());
    await idx.restore();
    expect(idx.detail(B)).toMatchObject({
      symbol: "BBB",
      decimals: 18,
      totalSupply: SUPPLY,
      socials: {},
      poolKey: { currency0: ZERO, currency1: B, fee: 0, tickSpacing: 200, hooks: HOOK },
      poolId: "0xc9c8d8c67466a28c09f9a049a62322046df4c951ad54b73ab1af33797bb151dc",
      hook: HOOK,
    });
    expect(idx.detail("0xf5dc4931a86fd209e11c63257f5683ff116f6b9c")).toBeNull();
    // Links come only from the feed, and a later item without the field keeps them.
    idx.applyFeed([feedItem(B, FACTORY.instant, null, { socials: { twitter: "https://x.com/bbb" } })]);
    expect(idx.detail(B)!.socials).toEqual({ twitter: "https://x.com/bbb" });
    idx.applyFeed([feedItem(B, FACTORY.instant, null)]);
    expect(idx.detail(B)!.socials).toEqual({ twitter: "https://x.com/bbb" });
    expect(idx.tradable(B)?.key.currency1).toBe(B);
    expect(idx.tradable("0x0000000000000000000000000000000000000001")).toBeNull();
  });

  it("lists every venue and sorts the top by market cap across them", async () => {
    const idx = indexer(savedV2());
    await idx.restore();
    expect(idx.health()).toEqual({ count: 6, byVersion: { v1: 1, v2: 4, v3: 1 }, done: true, feedAt: null, latestBlock: 133_700_000 });
    const top = idx.list({ sort: "top", limit: 50, offset: 0 }).tokens;
    expect(top.map((t) => [t.symbol, t.version, t.stage, t.tradable])).toEqual([
      ["OWN", 1, "pool", false],
      ["GRD", 2, "pool", true],
      ["USD", 2, "curve", false],
      ["CRV", 2, "curve", false],
      ["OLD", 2, "pool", false],
      ["BBB", 3, "pool", true],
    ]);
    const ownPrice = tokenPriceInPair(sqrtPriceAtTick(104000), false, 18, 18)!;
    expect(top[0]!.priceEth! / ownPrice).toBeCloseTo(1, 5);
    expect(top[0]!.marketCapEth! / (ownPrice * 1e9)).toBeCloseTo(1, 5);
    expect(top[0]!.liquidityEth).toBe(500);
    expect(top[0]!.priceAt).toBe(Math.floor(FRESH / 1000));
    expect(top[2]).toMatchObject({ priceEth: 3.33333e-9, curveProgress: 50, liquidityEth: 1.5 });
    expect(top[3]).toMatchObject({ priceEth: 2.5e-9, marketCapEth: 2.5, curveProgress: 25, liquidityEth: 1, liquidity: null });
  });

  it("gives a pool key only to launches that trade in a v4 pool", async () => {
    const idx = indexer(savedV2());
    await idx.restore();
    const grdKey: PoolKey = { currency0: ZERO, currency1: GRD, fee: 0, tickSpacing: 200, hooks: CURVE_HOOK };
    expect(idx.detail(GRD)).toMatchObject({ poolKey: grdKey, poolId: poolIdOf(grdKey), hook: CURVE_HOOK });
    expect(idx.detail(CRV)).toMatchObject({ stage: "curve", poolKey: null, poolId: null, hook: null });
    expect(idx.detail(OWN)).toMatchObject({ version: 1, poolKey: null, poolId: null, hook: null });
    expect(idx.tradable(GRD)?.key).toEqual(grdKey);
    expect(idx.tradable(OLD)).toBeNull();
    expect(idx.tradable(CRV)).toBeNull();
    expect(idx.tradable(USD)).toBeNull();
    expect(idx.tradable(OWN)).toBeNull();
  });

  it("describes where candles come from for each venue", async () => {
    const idx = indexer(savedV2());
    await idx.restore();
    expect(idx.candleContext(OWN)).toEqual({ address: OWN, tokenDecimals: 18, pairDecimals: 18, pairEth: 1, tokenIsFirst: false, swaps: { kind: "v3", pool: LAUNCHPAD_TOKEN.pool } });
    expect(idx.candleContext(GRD)?.swaps).toEqual({ kind: "v4", poolId: poolIdOf({ currency0: ZERO, currency1: GRD, fee: 0, tickSpacing: 200, hooks: CURVE_HOOK }) });
    expect(idx.candleContext(CRV)?.swaps).toBeNull();
    expect(idx.candleContext(USD)).toMatchObject({ pairDecimals: 6, pairEth: 1 / 3000, tokenIsFirst: true });
    expect(idx.candleContext("0x9999999999999999999999999999999999999999")).toBeNull();
  });

  it("merges feed prices: a fresh chain read wins, else the newer of chain and feed", async () => {
    let clock = NOW;
    const idx = indexer(savedV2(), () => clock);
    await idx.restore();
    idx.applyFeed([feedItem(CRV, FACTORY.curve, 5e-9, { circulating: 4e8 })], clock);
    expect(summary(idx, CRV)).toMatchObject({ priceEth: 2.5e-9, marketCapEth: 1, priceAt: Math.floor(FRESH / 1000) });
    clock = NOW + 60_000;
    idx.applyFeed([feedItem(CRV, FACTORY.curve, 5e-9, { circulating: 4e8 })], clock);
    expect(summary(idx, CRV)).toMatchObject({ priceEth: 5e-9, marketCapEth: 2, priceAt: Math.floor(clock / 1000) });
    expect(idx.health().feedAt).toBe(Math.floor(clock / 1000));
    clock = NOW + 3 * 60 * 60_000;
    idx.applyFeed([], clock);
    expect(summary(idx, CRV)?.priceEth).toBe(2.5e-9);
  });

  it("converts feed prices of token-paired launches through the feed's ETH price", async () => {
    const clock = NOW + 60_000;
    const idx = indexer(savedV2(), () => clock);
    await idx.restore();
    idx.applyFeed([feedItem(B, FACTORY.instant, null, { pairUsd: 3000 }), feedItem(USD, FACTORY.curve, 2e-5, { pairToken: USDG, pairUsd: 1 })], clock);
    expect(summary(idx, USD)?.priceEth).toBe(6.66667e-9);
    expect(summary(idx, B)?.priceAt).toBe(Math.floor(FRESH / 1000));
  });

  it("ignores feed items whose factory or pair differ and never lists unknown launches from the feed", async () => {
    const clock = NOW + 60_000;
    const idx = indexer(savedV2(), () => clock);
    await idx.restore();
    const before = [summary(idx, GRD)?.priceEth, summary(idx, B)?.priceEth];
    idx.applyFeed(
      [
        feedItem(GRD, FACTORY.curveEarly, 1e-3),
        feedItem(B, FACTORY.instant, 1e-3, { pairToken: USDG, pairUsd: 1 }),
        feedItem("0x9999999999999999999999999999999999999999", FACTORY.instant, 1e-6, { launchedBlock: 133_700_100 }),
        feedItem("0x9999999999999999999999999999999999999998", "0x9999999999999999999999999999999999999997", 1e-6, { launchedBlock: 133_700_100 }),
      ],
      clock,
    );
    expect([summary(idx, GRD)?.priceEth, summary(idx, B)?.priceEth]).toEqual(before);
    expect(idx.health().count).toBe(6);
  });

  it("fills a missing launch time and logo from the feed without overriding the chain", async () => {
    const file = savedV2();
    const saved = JSON.parse(readFileSync(file, "utf8"));
    for (const t of saved.tokens) if (t.address === GRD) t.createdAt = 0;
    for (const t of saved.tokens) if (t.address === CRV) t.meta.logo = "https://chain.example/crv.png";
    writeFileSync(file, JSON.stringify(saved));
    const idx = indexer(file);
    await idx.restore();
    expect(summary(idx, GRD)).toMatchObject({ createdAt: null, logo: null });
    idx.applyFeed(
      [
        feedItem(GRD, FACTORY.curve, null, { createdAt: 1_787_100_252, logo: "https://feed.example/grd.png" }),
        feedItem(CRV, FACTORY.curve, null, { createdAt: 1_700_000_000, logo: "https://feed.example/crv.png" }),
      ],
      NOW,
    );
    expect(summary(idx, GRD)).toMatchObject({ createdAt: 1_787_100_252, logo: "https://feed.example/grd.png" });
    expect(summary(idx, CRV)).toMatchObject({ createdAt: 1_765_000_000, logo: "https://chain.example/crv.png" });
    expect(idx.logoSource(GRD)).toBe("https://feed.example/grd.png");
    expect(idx.logoSource("0x9999999999999999999999999999999999999999")).toBeNull();
  });

  it("reports the ETH side of a graduated pool whose liquidity is all full range", async () => {
    const file = savedV2();
    const saved = JSON.parse(readFileSync(file, "utf8"));
    for (const t of saved.tokens) if (t.address === GRD) t.market.fullRange = true;
    writeFileSync(file, JSON.stringify(saved));
    const idx = indexer(file);
    await idx.restore();
    const expected = Number(rangeReserve(sqrtPriceAtTick(190000), BigInt(LIQUIDITY), LAUNCH_LOWER_TICK, LAUNCH_UPPER_TICK, true)!) / 1e18;
    expect(summary(idx, GRD)?.liquidityEth).toBeCloseTo(expected, 4);
    expect(summary(idx, OLD)?.liquidityEth).toBeNull();
  });

  it("asks the feed for viewed tokens it has not refreshed lately", async () => {
    const idx = indexer(savedV2());
    await idx.restore();
    expect(idx.feedWanted()).toEqual([]);
    idx.detail(CRV);
    expect(idx.feedWanted()).toEqual([getAddress(CRV)]);
    idx.applyFeed([feedItem(CRV, FACTORY.curve, 5e-9)], NOW);
    expect(idx.feedWanted()).toEqual([]);
  });

  it("keeps launches, scan position and prices across a restart", async () => {
    const file = savedV2();
    const first = indexer(file);
    await first.restore();
    expect(first.ingest([chainLog(logs.curveLaunchEth)])).toBe(1);
    await first.stop();
    // The database is the index from now on: the old file is not read again.
    writeFileSync(file, "{}");
    const second = indexer(file);
    await second.restore();
    expect(second.health()).toEqual({ count: 7, byVersion: { v1: 1, v2: 5, v3: 1 }, done: true, feedAt: null, latestBlock: 133_700_000 });
    expect(second.list({ sort: "top", limit: 50, offset: 0 }).tokens.map((t) => t.symbol)).toEqual(["OWN", "GRD", "USD", "CRV", "OLD", "BBB"]);
  });

  it("ignores a corrupt index file and keeps the seeded launchpad token", async () => {
    const file = tempFile();
    writeFileSync(file, JSON.stringify({ version: 2, low: "x", tokens: [] }));
    const idx = indexer(file);
    await idx.restore();
    expect(idx.health()).toEqual({ count: 1, byVersion: { v1: 1, v2: 0, v3: 0 }, done: false, feedAt: null, latestBlock: null });
    expect(readFileSync(file, "utf8")).toContain('"low":"x"');
  });

  it("records launches from factory events", () => {
    const idx = indexer(null);
    // The launch log of 0x55ab...e121 as returned by eth_getLogs, with its companion pool event.
    const log = (topics: Hex[], data: Hex): ChainLog => ({
      address: FACTORY.instant as Address,
      topics,
      data,
      blockNumber: 133_646_647n,
      blockTimestamp: 0x6b18e43d,
      transactionHash: "0x261ad083a840c09da2021785c293efd132a137b2eb3ac80a5f9c337ddfd4edc4",
      logIndex: 19,
    });
    const launch = log(
      [
        "0x842c5bda411a0e2bd89d5c6ff6127908991b5ace838b8ffea29341800846f331",
        "0x00000000000000000000000055abe01ce2864e5b3fb0f4c9bb0c944c5b17e121",
        "0x00000000000000000000000018377963f664284213ceb9be91909b28852657f4",
        "0x0000000000000000000000000000000000000000000000000000000000000000",
      ],
      "0x00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000440d860000000000000000000000000000000000000000000000000000000000031510",
    );
    const other = log(["0x85233385d7c2d337976a76494ae7c60c53442ad0843d53bbbcbe028bdc35c851", "0x00000000000000000000000055abe01ce2864e5b3fb0f4c9bb0c944c5b17e121"], "0x");
    expect(idx.ingest([other, launch, launch])).toBe(1);
    // The launchpad token is seeded, so its own launch event adds nothing.
    expect(idx.ingest([chainLog(logs.poolLaunch)])).toBe(0);
    expect(idx.health()).toMatchObject({ count: 2, byVersion: { v1: 1, v2: 0, v3: 1 } });
    // Listed only once metadata arrives.
    expect(idx.list({ sort: "new", limit: 10, offset: 0 }).total).toBe(0);
  });
});

describe("hourly change", () => {
  const snapshots = [
    { at: NOW - 70 * 60_000, prices: new Map([["a", 1]]) },
    { at: NOW - 58 * 60_000, prices: new Map([["a", 2]]) },
    { at: NOW - 10 * 60_000, prices: new Map([["a", 4]]) },
  ];

  it("uses the snapshot closest to an hour ago", () => {
    expect(changeOverHour(snapshots, "a", 3, NOW)).toBe(50);
    expect(changeOverHour(snapshots, "b", 3, NOW)).toBeNull();
    expect(changeOverHour(snapshots, "a", null, NOW)).toBeNull();
  });

  it("returns null without a snapshot about an hour old", () => {
    expect(changeOverHour(snapshots.slice(2), "a", 3, NOW)).toBeNull();
  });
});
