import { describe, expect, it } from "vitest";
import { pad, toHex, zeroAddress, type Address, type Hex } from "viem";
import type { RawLog } from "@qi/core";
import { analyzeHolders, CLUSTER_HUB_FANOUT, holdersFromReplay, replayTransfers, TRANSFER_TOPIC } from "../src/holders";
import { addr } from "./fake-chain";

const SUPPLY = 1_000_000_000n * 10n ** 18n;
const CURVE = addr(0xc0);
let index = 0;

function transfer(from: Address, to: Address, value: bigint, tx: Hex): RawLog {
  index += 1;
  return {
    address: addr(0x70),
    topics: [TRANSFER_TOPIC, pad(from).toLowerCase() as Hex, pad(to).toLowerCase() as Hex],
    data: toHex(value, { size: 32 }),
    blockNumber: BigInt(index),
    transactionHash: tx,
    logIndex: index,
  };
}

const txHash = (n: number): Hex => pad(toHex(n), { size: 32 });

describe("holder concentration", () => {
  it("replays balances from the full transfer history", () => {
    const logs = [transfer(zeroAddress, CURVE, SUPPLY, txHash(1)), transfer(CURVE, addr(1), 10n, txHash(2)), transfer(addr(1), addr(2), 4n, txHash(3))];
    const replay = replayTransfers(logs);
    expect(replay.balances.get(addr(1))).toBe(6n);
    expect(replay.balances.get(addr(2))).toBe(4n);
    expect(replay.firstIn.get(addr(2))).toEqual({ tx: txHash(3), from: addr(1) });
  });

  it("merges wallets that bought in one bundled transaction", () => {
    const share = SUPPLY / 50n;
    const logs = [transfer(zeroAddress, CURVE, SUPPLY, txHash(1))];
    for (let i = 0; i < 20; i += 1) logs.push(transfer(CURVE, addr(100 + i), share, txHash(9)));
    const replay = replayTransfers(logs);
    const holders = holdersFromReplay(replay);
    const excluded = new Set<Address>([CURVE]);

    const raw = analyzeHolders(holders, SUPPLY, excluded, null);
    expect(raw.top10Bps).toBe(2000);
    expect(raw.clustered).toBe(false);

    const clustered = analyzeHolders(holders, SUPPLY, excluded, replay);
    expect(clustered.top10Bps).toBe(4000);
    expect(clustered.clusters).toBe(1);
  });

  it("merges wallets funded with tokens by the same distributor", () => {
    const share = SUPPLY / 100n;
    const logs = [transfer(zeroAddress, CURVE, SUPPLY, txHash(1)), transfer(CURVE, addr(50), share * 30n, txHash(2))];
    for (let i = 0; i < 30; i += 1) logs.push(transfer(addr(50), addr(200 + i), share, txHash(10 + i)));
    const replay = replayTransfers(logs);
    const result = analyzeHolders(holdersFromReplay(replay), SUPPLY, new Set([CURVE]), replay);
    expect(result.top10Bps).toBe(3000);
    expect(result.clusters).toBe(1);
  });

  it("does not merge independent buyers through the curve", () => {
    const logs = [transfer(zeroAddress, CURVE, SUPPLY, txHash(1))];
    for (let i = 0; i < 40; i += 1) logs.push(transfer(CURVE, addr(300 + i), SUPPLY / 1000n, txHash(100 + i)));
    const replay = replayTransfers(logs);
    const result = analyzeHolders(holdersFromReplay(replay), SUPPLY, new Set([CURVE]), replay);
    expect(result.top10Bps).toBe(100);
    expect(result.clusters).toBe(40);
  });

  it("does not merge the many customers of one hub wallet", () => {
    const hub = addr(60);
    const share = SUPPLY / 10_000n;
    const count = CLUSTER_HUB_FANOUT + 50;
    const logs = [transfer(zeroAddress, CURVE, SUPPLY, txHash(1)), transfer(CURVE, hub, share * BigInt(count), txHash(2))];
    for (let i = 0; i < count; i += 1) logs.push(transfer(hub, addr(1000 + i), share, txHash(5000 + i)));
    const replay = replayTransfers(logs);
    const result = analyzeHolders(holdersFromReplay(replay), SUPPLY, new Set([CURVE]), replay);
    expect(result.clusters).toBe(count);
    expect(result.top10Bps).toBe(10);
  });

  it("measures against supply minus burned tokens", () => {
    const dead = "0x000000000000000000000000000000000000dEaD" as Address;
    const holders = [
      { address: dead, balance: SUPPLY / 2n, isContract: null },
      { address: addr(1), balance: SUPPLY / 4n, isContract: null },
    ];
    expect(analyzeHolders(holders, SUPPLY, new Set(), null).top10Bps).toBe(5000);
  });
});
