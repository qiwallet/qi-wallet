import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getAddress, pad, toHex, zeroAddress, type Address, type Hex } from "viem";
import { noopLogger } from "@qi/core";
import { TRANSFER_TOPIC } from "@qi/risk-engine";
import { HolderIndex } from "../src/launchpad/holders";
import type { ChainLog, LogQuery, LogsClient } from "../src/logs/client";

const TOKEN: Address = "0x51250B135174Ca09450EC01c4afF73CF69DBb590";
const OTHER: Address = "0x39dBED3a2bd333467115dE45665cC57F813C4571";
const POOL: Address = "0x8366a39CC670B4001A1121B8F6A443A643e40951";
const wallet = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`);

function transfer(block: number, from: Address, to: Address, value: bigint, tx = block): ChainLog {
  return {
    address: TOKEN,
    topics: [TRANSFER_TOPIC, pad(from).toLowerCase() as Hex, pad(to).toLowerCase() as Hex],
    data: toHex(value, { size: 32 }),
    blockNumber: BigInt(block),
    blockTimestamp: null,
    transactionHash: pad(toHex(tx), { size: 32 }),
    logIndex: 0,
  };
}

/** Serves logs from a list in windows of `span` blocks, up to a head. */
function fakeLogs(history: ChainLog[], head: { value: bigint }, span = 10n) {
  const queries: { address: Address | Address[]; from: bigint; to: bigint }[] = [];
  const client = {
    head: async () => head.value,
    step: async (query: LogQuery, cursor: bigint, bound: bigint) => {
      const to = cursor + span - 1n > bound ? bound : cursor + span - 1n;
      queries.push({ address: query.address, from: cursor, to });
      return { from: cursor, to, logs: history.filter((l) => l.address === query.address && l.blockNumber >= cursor && l.blockNumber <= to) };
    },
  } as unknown as LogsClient;
  return { client, queries };
}

const history = [
  transfer(100, zeroAddress, POOL, 1_000n),
  transfer(105, POOL, wallet(1), 100n),
  transfer(112, POOL, wallet(2), 50n, 112),
  transfer(112, POOL, wallet(3), 50n, 112),
  transfer(125, wallet(1), wallet(4), 100n),
];

interface IndexOptions {
  warm?: Address[];
  dataFile?: string | null;
  head?: { value: bigint };
  unlistedFrom?: bigint;
  maxHolders?: number;
  launchBlock?: (token: Address) => number | null;
}

function index(options: IndexOptions = {}) {
  const head = options.head ?? { value: 130n };
  const logs = fakeLogs(history, head);
  const idx = new HolderIndex({
    logs: logs.client,
    launchBlock: options.launchBlock ?? ((token) => (token === TOKEN ? 100 : token === OTHER ? 120 : null)),
    unlistedFrom: options.unlistedFrom ?? null,
    warm: () => options.warm ?? [],
    dataFile: options.dataFile ?? null,
    logger: noopLogger,
    now: () => 1_000_000,
    maxHolders: options.maxHolders,
  });
  return { idx, logs, head };
}

async function drain(idx: HolderIndex): Promise<number> {
  let steps = 0;
  while (await idx.step()) steps += 1;
  return steps;
}

describe("holder index", () => {
  it("answers unavailable for tokens outside the launch index", () => {
    expect(index().idx.lookup(wallet(9))).toEqual({ status: "unavailable" });
  });

  it("reads a requested token from its launch block to the head, then serves its holders", async () => {
    const { idx, logs } = index();
    expect(idx.lookup(TOKEN)).toEqual({ status: "indexing", progress: 0 });
    expect(await drain(idx)).toBe(4);
    expect(logs.queries[0]).toMatchObject({ address: TOKEN, from: 100n });
    const lookup = idx.lookup(TOKEN);
    expect(lookup.status).toBe("ready");
    if (lookup.status !== "ready") return;
    expect(lookup.snapshot.source).toBe("chain_index");
    expect(lookup.snapshot.holders.map((h) => [h.address, h.balance])).toEqual([
      [POOL, 800n],
      [wallet(4), 100n],
      [wallet(2), 50n],
      [wallet(3), 50n],
    ]);
    expect(lookup.snapshot.firstIn.get(wallet(2))?.tx).toBe(lookup.snapshot.firstIn.get(wallet(3))?.tx);
    expect(lookup.snapshot.firstIn.get(wallet(4))?.from).toBe(wallet(1));
  });

  it("reads an unlisted token's whole history when asked to", async () => {
    const { idx, logs } = index({ launchBlock: () => null, unlistedFrom: 90n });
    expect(idx.lookup(TOKEN)).toEqual({ status: "indexing", progress: 0 });
    await drain(idx);
    expect(logs.queries[0]).toMatchObject({ address: TOKEN, from: 90n });
    const lookup = idx.lookup(TOKEN);
    expect(lookup.status).toBe("ready");
    if (lookup.status === "ready") expect(lookup.snapshot.holders).toHaveLength(4);
  });

  it("leaves a token with too many holders to the other sources", async () => {
    const { idx } = index({ maxHolders: 2 });
    idx.lookup(TOKEN);
    await drain(idx);
    expect(idx.lookup(TOKEN)).toEqual({ status: "unavailable" });
  });

  it("keeps warm tokens current without a request and saves its progress", async () => {
    const dataFile = join(mkdtempSync(join(tmpdir(), "holders-")), "holders.json");
    const head = { value: 115n };
    const first = index({ warm: [TOKEN], dataFile, head });
    await drain(first.idx);
    await first.idx.stop();
    head.value = 130n;
    const second = index({ warm: [], dataFile, head });
    await second.idx.restore();
    expect(second.idx.lookup(TOKEN).status).toBe("ready");
    expect(await drain(second.idx)).toBe(0);
    expect(second.logs.queries).toHaveLength(0);
  });
});
