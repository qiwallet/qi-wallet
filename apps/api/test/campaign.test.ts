import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, getAddress, TransactionReceiptNotFoundError, type Address, type Hex, type PublicClient } from "viem";
import { noopLogger, type Logger } from "@qi/core";
import type { BridgeApi, BridgeStatus } from "../src/bridge";
import { loadCampaignConfig, parseCampaignConfig, roundAt, roundsAt, selectRound, type CampaignConfig } from "../src/campaign/config";
import { attributedBridge, BridgeQuoteBook } from "../src/campaign/quotes";
import { shortAddress, standings, type Tally } from "../src/campaign/standings";
import { CampaignStore } from "../src/campaign/store";
import { swapVolume, verifyTrade } from "../src/campaign/verify";
import { withAttribution } from "../src/launchpad/attribution";
import { SWAP_EVENT, V4 } from "../src/launchpad/contracts";
import { ConfigError } from "../src/env";
import type { ApiFailure } from "../src/routing";

const ETH = 10n ** 18n;
const POOL: Hex = "0xc9c8d8c67466a28c09f9a049a62322046df4c951ad54b73ab1af33797bb151dc";
const USDG_POOL: Hex = `0x${"11".repeat(32)}`;
const OTHER_POOL: Hex = `0x${"22".repeat(32)}`;
const TRADER: Address = getAddress("0x18377963f664284213ceb9be91909b28852657f4");
const RECIPIENT: Address = getAddress("0x7a16ff8270133f063aab6c9977183d9e72835428");
const HASH: Hex = `0x${"ab".repeat(32)}`;
const REQUEST_ID: Hex = `0x${"cd".repeat(32)}`;
const ROUND1_START = Date.parse("2026-12-12T00:00:00Z") / 1000;
const NOW = (ROUND1_START + 86_400) * 1000;
const SWAP_DATA: Hex = withAttribution("0x3593564c0000");

const pools = (done = true) => (id: Hex): boolean | null => (id === POOL ? true : id === USDG_POOL ? false : done ? false : null);

function swapLog(poolId: Hex, amount0: bigint, options: { sender?: Address; address?: Address } = {}) {
  const topics = encodeEventTopics({ abi: [SWAP_EVENT], eventName: "Swap", args: { id: poolId, sender: options.sender ?? V4.router } }) as Hex[];
  const data = encodeAbiParameters(
    [{ type: "int128" }, { type: "int128" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }, { type: "uint24" }],
    [amount0, -amount0 * 1000n, 1n << 96n, 10n ** 20n, 200, 0],
  );
  return { address: options.address ?? V4.poolManager, topics, data };
}

interface ChainStub {
  receipt?: "missing" | "down" | { status: "success" | "reverted"; logs: ReturnType<typeof swapLog>[] };
  to?: Address | null;
  input?: Hex;
  timestamp?: number;
}

function chain(stub: ChainStub): PublicClient {
  return {
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      if (stub.receipt === "missing") throw new TransactionReceiptNotFoundError({ hash });
      if (stub.receipt === "down") throw new TypeError("fetch failed");
      return { blockNumber: 133_740_976n, ...(stub.receipt ?? { status: "success", logs: [swapLog(POOL, -96n * 10n ** 13n)] }) };
    },
    getTransaction: async () => ({ to: stub.to === undefined ? V4.router : stub.to, input: stub.input ?? SWAP_DATA, from: TRADER.toLowerCase() }),
    getBlock: async () => ({ timestamp: BigInt(stub.timestamp ?? NOW / 1000) }),
  } as unknown as PublicClient;
}

const deps = (stub: ChainStub, done = true) => ({ client: chain(stub), router: V4.router, poolManager: V4.poolManager, isEthLaunchPool: pools(done) });
const failure = (p: Promise<unknown>) => p.then(() => "ok", (e: ApiFailure) => `${e.status}:${e.code}`);

function store(options: { stub?: ChainStub; status?: BridgeStatus; file?: string | null; now?: () => number; config?: CampaignConfig; logger?: Logger; done?: boolean } = {}) {
  return new CampaignStore({
    config: options.config ?? loadCampaignConfig(),
    client: chain(options.stub ?? {}),
    isEthLaunchPool: pools(options.done ?? true),
    bridgeStatus: async () => ({ status: options.status ?? "success", originTx: null, destinationTx: null }),
    file: options.file ?? null,
    logger: options.logger ?? noopLogger,
    now: options.now ?? (() => NOW),
  });
}

const rawConfig = () => ({
  token: "QIW",
  allocation: { total: 10_000_000, staking: 3_000_000, volume: 7_000_000 },
  rounds: [
    { id: 1, start: "2026-12-10T00:00:00Z", end: "2026-12-20T00:00:00Z", pool: 1_000_000 },
    { id: 2, start: "2026-12-25T00:00:00Z", end: "2027-01-05T00:00:00Z", pool: 1_000_000 },
  ],
  rules: { topN: 100, maxSharePct: 10, minVolumeEth: 0.01 },
});

describe("campaign config", () => {
  it("loads the bundled campaign with unix-second rounds", () => {
    const config = loadCampaignConfig();
    expect(config.token).toBe("QIW");
    expect(config.allocation).toEqual({ total: 10_000_000, staking: 3_000_000, volume: 7_000_000 });
    expect(config.rounds.map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(config.rounds[0]).toEqual({ id: 1, start: ROUND1_START, end: Date.parse("2027-01-09T00:00:00Z") / 1000, pool: 1_750_000 });
    expect(config.rules).toEqual({ topN: 100, maxSharePct: 10, minVolumeEth: 0.01 });
    expect(config.minVolumeWei).toBe(10n ** 16n);
  });

  it("refuses inconsistent definitions", () => {
    const bad = [
      { ...rawConfig(), allocation: { total: 1, staking: 3_000_000, volume: 7_000_000 } },
      { ...rawConfig(), rounds: [{ id: 1, start: "2026-12-10T00:00:00Z", end: "2026-12-20T00:00:00Z", pool: 8_000_000 }] },
      { ...rawConfig(), rounds: [rawConfig().rounds[0], { ...rawConfig().rounds[1], id: 1 }] },
      { ...rawConfig(), rounds: [{ ...rawConfig().rounds[0], end: "2026-12-10T00:00:00Z" }] },
      { ...rawConfig(), rounds: [rawConfig().rounds[1], rawConfig().rounds[0]] },
      { ...rawConfig(), rounds: [rawConfig().rounds[0], { ...rawConfig().rounds[1], start: "2026-12-19T00:00:00Z" }] },
      { ...rawConfig(), rules: { topN: 100, maxSharePct: 10, minVolumeEth: 1e-7 } },
      { ...rawConfig(), rules: { topN: 0, maxSharePct: 10, minVolumeEth: 0.01 } },
      { ...rawConfig(), rules: { topN: 100, maxSharePct: 0, minVolumeEth: 0.01 } },
    ];
    for (const config of bad) expect(() => parseCampaignConfig(config)).toThrow(ConfigError);
    expect(parseCampaignConfig({ ...rawConfig(), rounds: [] }).rounds).toEqual([]);
  });

  it("selects the live round, else the next upcoming, else the last ended", () => {
    const config = parseCampaignConfig(rawConfig());
    const at = (iso: string) => selectRound(roundsAt(config, Date.parse(iso) / 1000));
    expect(at("2026-12-01T00:00:00Z")).toMatchObject({ id: 1, status: "upcoming" });
    expect(at("2026-12-15T00:00:00Z")).toMatchObject({ id: 1, status: "live" });
    expect(at("2026-12-22T00:00:00Z")).toMatchObject({ id: 2, status: "upcoming" });
    expect(at("2027-01-01T00:00:00Z")).toMatchObject({ id: 2, status: "live" });
    expect(at("2027-02-01T00:00:00Z")).toMatchObject({ id: 2, status: "ended" });
    expect(roundsAt(config, Date.parse("2026-12-22T00:00:00Z") / 1000).map((r) => r.status)).toEqual(["ended", "upcoming"]);
    expect(selectRound([])).toBeNull();
  });

  it("places timestamps with an inclusive start and an exclusive end", () => {
    const config = parseCampaignConfig(rawConfig());
    const s = (iso: string) => Date.parse(iso) / 1000;
    expect(roundAt(config, s("2026-12-10T00:00:00Z"))).toBe(1);
    expect(roundAt(config, s("2026-12-20T00:00:00Z") - 1)).toBe(1);
    expect(roundAt(config, s("2026-12-20T00:00:00Z"))).toBeNull();
    expect(roundAt(config, s("2026-12-09T23:59:59Z"))).toBeNull();
    expect(roundAt(config, s("2026-12-25T00:00:00Z"))).toBe(2);
  });
});

describe("campaign shares", () => {
  const a = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
  const tallies = (entries: [number, bigint, number?][]) => new Map<Address, Tally>(entries.map(([n, volume, firstAt]) => [a(n), { volume, trades: 1, firstAt: firstAt ?? n }]));

  it("caps each share, keeps the excess undistributed and skips addresses below the minimum", () => {
    const ranked = standings(tallies([[1, 10n * ETH], [2, 5n * ETH], [3, 3n * ETH], [4, 2n * ETH], [5, 5n * 10n ** 15n]]), { topN: 3, maxSharePct: 40, minVolumeEth: 0.01 }, 10n ** 16n, 1_000_000);
    expect(ranked.map((s) => [s.rank, s.eligible, s.sharePct, s.estimatedReward])).toEqual([
      [1, true, 40, 400_000],
      [2, true, 27.7778, 277_777.77],
      [3, true, 16.6667, 166_666.66],
      [4, false, 0, 0],
      [null, false, 0, 0],
    ]);
    expect(ranked.reduce((sum, s) => sum + s.estimatedReward, 0)).toBeLessThan(1_000_000);
  });

  it("splits the pool by volume when no one reaches the cap and breaks ties by first credit", () => {
    const ranked = standings(tallies([[7, 3n * ETH, 50], [8, 3n * ETH, 10], [9, 4n * ETH]]), { topN: 100, maxSharePct: 50, minVolumeEth: 0 }, 0n, 1_750_000);
    expect(ranked.map((s) => s.address)).toEqual([a(9), a(8), a(7)]);
    expect(ranked.map((s) => s.sharePct)).toEqual([40, 30, 30]);
    expect(ranked.map((s) => s.estimatedReward)).toEqual([700_000, 525_000, 525_000]);
    expect(standings(new Map(), { topN: 100, maxSharePct: 10, minVolumeEth: 0.01 }, 10n ** 16n, 1)).toEqual([]);
  });

  it("shortens checksummed addresses with an ellipsis", () => {
    expect(shortAddress(TRADER)).toBe("0x1837…57F4");
  });
});

describe("trade verification", () => {
  it("sums |amount0| over the router's swaps in ETH launch pools only", () => {
    const logs = [
      swapLog(POOL, -96n * 10n ** 13n),
      swapLog(POOL, 48n * 10n ** 13n),
      swapLog(USDG_POOL, -ETH),
      swapLog(POOL, -ETH, { sender: TRADER }),
      swapLog(POOL, -ETH, { address: TRADER }),
      { address: V4.poolManager, topics: [`0x${"00".repeat(32)}` as Hex], data: "0x" as Hex },
    ];
    expect(swapVolume(logs, { router: V4.router, poolManager: V4.poolManager, isEthLaunchPool: pools() })).toEqual({ volume: 144n * 10n ** 13n, swaps: 2, unknownPool: false });
    expect(swapVolume([swapLog(OTHER_POOL, -ETH)], { router: V4.router, poolManager: V4.poolManager, isEthLaunchPool: pools(false) })).toEqual({ volume: 0n, swaps: 0, unknownPool: true });
  });

  it("credits the sender of a successful, attributed router swap", async () => {
    expect(await verifyTrade(deps({}), HASH)).toEqual({ outcome: "credit", address: TRADER, volume: 96n * 10n ** 13n, timestamp: NOW / 1000 });
  });

  it("refuses other routers, missing markers, reverts and unknown pools", async () => {
    expect(await verifyTrade(deps({ to: TRADER }), HASH)).toEqual({ outcome: "not_ours" });
    expect(await verifyTrade(deps({ to: null }), HASH)).toEqual({ outcome: "not_ours" });
    expect(await verifyTrade(deps({ input: "0x3593564c0000" }), HASH)).toEqual({ outcome: "not_ours" });
    expect(await verifyTrade(deps({ receipt: { status: "reverted", logs: [] } }), HASH)).toEqual({ outcome: "failed" });
    expect(await verifyTrade(deps({ receipt: { status: "success", logs: [swapLog(OTHER_POOL, -ETH)] } }), HASH)).toEqual({ outcome: "not_ours" });
    expect(await verifyTrade(deps({ receipt: { status: "success", logs: [swapLog(USDG_POOL, -ETH)] } }), HASH)).toEqual({ outcome: "not_ours" });
    expect(await verifyTrade(deps({ receipt: { status: "success", logs: [] } }), HASH)).toEqual({ outcome: "not_ours" });
  });

  it("reports unknown hashes and pools still being indexed as pending, and outages as errors", async () => {
    expect(await verifyTrade(deps({ receipt: "missing" }), HASH)).toEqual({ outcome: "pending" });
    expect(await verifyTrade(deps({ receipt: { status: "success", logs: [swapLog(OTHER_POOL, -ETH)] } }, false), HASH)).toEqual({ outcome: "pending" });
    expect(await failure(verifyTrade(deps({ receipt: "down" }), HASH))).toBe("503:error_upstream_unavailable");
  });
});

describe("campaign records", () => {
  it("credits a trade once and ranks it", async () => {
    const s = store();
    expect(await s.record({ kind: "trade", hash: HASH })).toEqual({ credited: true, volumeWei: "960000000000000" });
    expect(await s.record({ kind: "trade", hash: HASH.toUpperCase().replace("0X", "0x") as Hex })).toEqual({ credited: false, volumeWei: "960000000000000", reason: "duplicate" });
    expect(await s.lookup(TRADER)).toEqual({ round: 1, volumeWei: "960000000000000", trades: 1, rank: null, sharePct: 0, estimatedReward: 0, eligible: false });
    const big = store({ stub: { receipt: { status: "success", logs: [swapLog(POOL, -2n * ETH)] } } });
    await big.record({ kind: "trade", hash: HASH });
    expect(await big.lookup(TRADER)).toEqual({ round: 1, volumeWei: (2n * ETH).toString(), trades: 1, rank: 1, sharePct: 10, estimatedReward: 175_000, eligible: true });
    const summary = await big.summary();
    expect(summary.round).toEqual({ id: 1, start: ROUND1_START, end: Date.parse("2027-01-09T00:00:00Z") / 1000, pool: 1_750_000, status: "live" });
    expect(summary.totals).toEqual({ volumeWei: (2n * ETH).toString(), participants: 1, trades: 1 });
    expect(summary.leaderboard).toEqual([{ rank: 1, address: "0x1837…57F4", volumeWei: (2n * ETH).toString(), sharePct: 10, estimatedReward: 175_000 }]);
  });

  it("answers pending, failed, not ours and outside round without crediting", async () => {
    expect(await store({ stub: { receipt: "missing" } }).record({ kind: "trade", hash: HASH })).toEqual({ credited: false, volumeWei: "0", reason: "pending" });
    expect(await store({ stub: { receipt: { status: "reverted", logs: [] } } }).record({ kind: "trade", hash: HASH })).toEqual({ credited: false, volumeWei: "0", reason: "failed" });
    expect(await store({ stub: { to: TRADER } }).record({ kind: "trade", hash: HASH })).toEqual({ credited: false, volumeWei: "0", reason: "not_ours" });
    const early = store({ stub: { timestamp: ROUND1_START - 1 } });
    expect(await early.record({ kind: "trade", hash: HASH })).toEqual({ credited: false, volumeWei: "0", reason: "outside_round" });
    expect((await early.summary()).totals).toEqual({ volumeWei: "0", participants: 0, trades: 0 });
  });

  it("credits a bridge-in only for our own quote and only after it succeeds", async () => {
    let status: BridgeStatus = "pending";
    let now = NOW;
    const s = new CampaignStore({
      config: loadCampaignConfig(),
      client: chain({}),
      isEthLaunchPool: pools(),
      bridgeStatus: async () => ({ status, originTx: null, destinationTx: null }),
      file: null,
      logger: noopLogger,
      now: () => now,
    });
    const provider: BridgeApi = {
      quote: async () => ({ requestId: REQUEST_ID, steps: [], amountOut: "50000000000000000", feeWei: "1", etaSeconds: 2 }),
      status: async () => ({ status: "success", originTx: null, destinationTx: null }),
    };
    expect(await s.record({ kind: "bridge", requestId: REQUEST_ID })).toEqual({ credited: false, volumeWei: "0", reason: "not_ours" });
    await attributedBridge(provider, s).quote({ originChainId: 8453, amount: 10n ** 17n, user: TRADER, recipient: RECIPIENT });
    expect(await s.record({ kind: "bridge", requestId: REQUEST_ID })).toEqual({ credited: false, volumeWei: "0", reason: "pending" });
    status = "refunded";
    expect(await s.record({ kind: "bridge", requestId: REQUEST_ID })).toEqual({ credited: false, volumeWei: "0", reason: "failed" });
    status = "success";
    expect(await s.record({ kind: "bridge", requestId: REQUEST_ID })).toEqual({ credited: true, volumeWei: "50000000000000000" });
    expect(await s.record({ kind: "bridge", requestId: REQUEST_ID })).toEqual({ credited: false, volumeWei: "50000000000000000", reason: "duplicate" });
    expect(await s.lookup(RECIPIENT)).toMatchObject({ round: 1, volumeWei: "50000000000000000", trades: 1, rank: 1, eligible: true });
    expect(await s.lookup(TRADER)).toMatchObject({ volumeWei: "0", rank: null });

    const other: Hex = `0x${"ef".repeat(32)}`;
    await attributedBridge({ ...provider, quote: async () => ({ requestId: other, steps: [], amountOut: "1", feeWei: "0", etaSeconds: null }) }, s).quote({ originChainId: 8453, amount: 10n ** 17n, user: TRADER, recipient: TRADER });
    now += 48 * 60 * 60_000 + 1;
    expect(await s.record({ kind: "bridge", requestId: other })).toEqual({ credited: false, volumeWei: "0", reason: "not_ours" });
  });

  it("remembers nothing when the quote fails", async () => {
    const s = store();
    const down: BridgeApi = { quote: async () => Promise.reject(new Error("no route")), status: async () => ({ status: "success", originTx: null, destinationTx: null }) };
    await expect(attributedBridge(down, s).quote({ originChainId: 8453, amount: 10n ** 17n, user: TRADER, recipient: TRADER })).rejects.toThrow();
    expect(await s.record({ kind: "bridge", requestId: REQUEST_ID })).toEqual({ credited: false, volumeWei: "0", reason: "not_ours" });
  });

  it("persists credits and open quotes, and never logs addresses or hashes", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "campaign-")), "campaign.json");
    const lines: string[] = [];
    const logger: Logger = { debug: () => undefined, info: (o, m) => lines.push(JSON.stringify([o, m])), warn: (o, m) => lines.push(JSON.stringify([o, m])), error: (o, m) => lines.push(JSON.stringify([o, m])) };
    const first = store({ file, logger });
    await first.record({ kind: "trade", hash: HASH });
    first.rememberBridgeQuote(REQUEST_ID, RECIPIENT, 10n ** 17n);
    await first.flush();
    const saved = JSON.parse(readFileSync(file, "utf8")) as { credits: { key: string; address: string }[]; quotes: { requestId: string }[] };
    expect(saved.credits).toEqual([{ key: `trade:${HASH}`, address: TRADER, volumeWei: "960000000000000", round: 1, at: NOW / 1000 }]);
    expect(saved.quotes.map((q) => q.requestId)).toEqual([REQUEST_ID]);

    const second = store({ file, logger });
    expect(await second.record({ kind: "trade", hash: HASH })).toEqual({ credited: false, volumeWei: "960000000000000", reason: "duplicate" });
    expect(await second.record({ kind: "bridge", requestId: REQUEST_ID })).toEqual({ credited: true, volumeWei: "100000000000000000" });
    expect(await second.lookup(TRADER)).toMatchObject({ volumeWei: "960000000000000", trades: 1 });
    const joined = lines.join("\n").toLowerCase();
    expect(joined).toContain("campaign state loaded");
    for (const secret of [TRADER, RECIPIENT, HASH, REQUEST_ID]) expect(joined).not.toContain(secret.toLowerCase().slice(2, 18));
  });

  it("exports full addresses for a defined round only", async () => {
    const s = store({ stub: { receipt: { status: "success", logs: [swapLog(POOL, -2n * ETH)] } } });
    await s.record({ kind: "trade", hash: HASH });
    const exported = await s.exportRound(1);
    expect(exported?.rows).toEqual([{ rank: 1, address: TRADER, volumeWei: (2n * ETH).toString(), trades: 1, sharePct: 10, estimatedReward: 175_000, eligible: true }]);
    expect(exported?.round).toMatchObject({ id: 1, status: "live" });
    expect((await s.exportRound(2))?.rows).toEqual([]);
    expect(await s.exportRound(9)).toBeNull();
  });
});

describe("bridge quote book", () => {
  it("bounds and expires entries, oldest first", () => {
    let now = 1_000;
    const book = new BridgeQuoteBook(() => now, 2, 100);
    const id = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
    book.remember(id(1), TRADER, 1n);
    book.remember(id(2), TRADER, 2n);
    book.remember(id(3), TRADER, 3n);
    expect(book.get(id(1))).toBeNull();
    expect(book.get(id(3))?.amountOut).toBe(3n);
    now += 101;
    expect(book.get(id(3))).toBeNull();
    expect(book.serialize()).toEqual([]);
  });
});
