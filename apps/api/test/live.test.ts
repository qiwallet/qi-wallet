import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, type Address, type Hex, type PublicClient } from "viem";
import { noopLogger, QUANTUM_VAULT_V3_ABI } from "@qi/core";
import { classifyTransaction, LiveFeed, quantumEvent, summarizeBlock } from "../src/live";
import { LogsClient } from "../src/logs/client";

const ENTRY_POINTS = new Set(["0x0000000071727de22e5e9d8baf0edac6f37da032", "0x4337084d9e255ff0702461cf8895ce9e3b5ff108", "0x433709009b8330fda32311df1c2afa402ed8d009"]);
const SENDER = "0x18377963f664284213ceb9be91909b28852657f4";
const VAULT: Address = "0x1111111111111111111111111111111111111111";

function tx(type: string, to: string | null, extra: Record<string, string> = {}) {
  return { hash: `0x${type.slice(2).padStart(64, "0")}`, from: SENDER, to, value: "0x0", type, ...extra };
}

describe("live feed classification", () => {
  it("labels signed transactions and skips the chain's system transactions", () => {
    expect(classifyTransaction(2, "0x8366a39cc670b4001a1121b8f6a443a643e40951", ENTRY_POINTS)).toBe("exposed");
    expect(classifyTransaction(0, "0x8366a39cc670b4001a1121b8f6a443a643e40951", ENTRY_POINTS)).toBe("exposed");
    expect(classifyTransaction(4, "0x8366a39cc670b4001a1121b8f6a443a643e40951", ENTRY_POINTS)).toBe("exposed");
    expect(classifyTransaction(2, "0x0000000071727De22E5E9d8BAf0edAc6f37da032", ENTRY_POINTS)).toBe("smart-account");
    expect(classifyTransaction(2, null, ENTRY_POINTS)).toBe("deploy");
    for (const system of [0x64, 0x65, 0x66, 0x68, 0x69, 0x6a]) expect(classifyTransaction(system, SENDER, ENTRY_POINTS)).toBeNull();
  });

  it("summarizes a block newest first without the internal transaction", () => {
    const parsed = summarizeBlock(
      {
        number: "0x7f74937",
        timestamp: "0x6b18e43d",
        transactions: [
          tx("0x6a", "0x00000000000000000000000000000000000a4b05"),
          tx("0x2", "0x134216de473810945cd63d6c874e7a5c42e64ced", { value: "0xde0b6b3a7640000" }),
          tx("0x2", "0x433709009b8330fda32311df1c2afa402ed8d009"),
          tx("0x0", null),
        ],
      },
      ENTRY_POINTS,
    );
    expect(parsed?.number).toBe(133_646_647);
    expect(parsed?.summary.time).toBe(0x6b18e43d);
    expect(parsed?.summary.events.map((e) => e.kind)).toEqual(["deploy", "smart-account", "exposed"]);
    expect(parsed?.summary.events[2]).toMatchObject({ valueEth: "1", from: "0x18377963F664284213CEb9BE91909b28852657F4", to: "0x134216dE473810945cD63d6c874e7a5c42E64ced" });
    expect(summarizeBlock({ number: "nope" }, ENTRY_POINTS)).toBeNull();
  });

  it("turns vault events into quantum feed entries", () => {
    const owner: Address = "0x2222222222222222222222222222222222222222";
    const log = (eventName: "VaultOpened" | "TransferredToVault", args: Record<string, unknown>, data: Hex) => ({
      address: VAULT,
      topics: encodeEventTopics({ abi: QUANTUM_VAULT_V3_ABI, eventName, args } as Parameters<typeof encodeEventTopics>[0]) as Hex[],
      data,
      blockNumber: 10n,
      blockTimestamp: 1_765_280_000,
      transactionHash: `0x${"9".repeat(64)}` as Hex,
      logIndex: 0,
    });
    const opened = log("VaultOpened", { owner }, encodeAbiParameters([{ type: "bytes" }, { type: "uint256" }], [`0x${"aa".repeat(40)}`, 1n]));
    expect(quantumEvent(opened, VAULT, 1_765_280_000)).toEqual({
      hash: `0x${"9".repeat(64)}`,
      block: 10,
      time: 1_765_280_000,
      from: "0x2222222222222222222222222222222222222222",
      to: VAULT,
      valueEth: "0",
      kind: "quantum",
      action: "open",
    });
    const moved = log("TransferredToVault", { from: owner, to: VAULT }, encodeAbiParameters([{ type: "uint256" }], [5n * 10n ** 17n]));
    expect(quantumEvent(moved, VAULT, 1)).toMatchObject({ action: "transfer", valueEth: "0.5", to: VAULT });
    expect(quantumEvent({ ...moved, topics: [`0x${"0".repeat(64)}`] }, VAULT, 1)).toBeNull();
  });
});

describe("live feed", () => {
  it("shares one snapshot, fetches each block once and counts signers", async () => {
    let head = 1_000n;
    const fetched: number[] = [];
    const client = {
      getBlockNumber: async () => head,
      request: async ({ params }: { params: [string, boolean] }) => {
        const n = Number(BigInt(params[0]));
        fetched.push(n);
        return { number: params[0], timestamp: `0x${(1_765_280_000 + n).toString(16)}`, transactions: [tx("0x6a", SENDER), tx("0x2", SENDER, { hash: `0x${n.toString(16).padStart(64, "0")}` })] };
      },
    } as unknown as PublicClient;
    let now = 1_765_280_000_000;
    const feed = new LiveFeed({ client, logs: new LogsClient({ urls: ["https://logs.invalid"] }), entryPoints: [], vault: null, logger: noopLogger, now: () => now });
    const [a, b] = await Promise.all([feed.snapshot(), feed.snapshot()]);
    expect(a).toBe(b);
    expect(a.block).toBe(1000);
    expect(a.events).toHaveLength(24);
    expect(a.events[0]?.block).toBe(1000);
    expect(fetched).toHaveLength(40);
    expect(a.stats).toEqual({ txSeen: 40, uniqueSigners: 1, smartAccountOps: 0, since: 1_765_280_000 });
    now += 3_000;
    head = 1_005n;
    const c = await feed.snapshot();
    expect(fetched).toHaveLength(45);
    expect(c.events[0]?.block).toBe(1005);
    expect(c.stats.txSeen).toBe(45);
  });
});
