import { describe, expect, it } from "vitest";
import { encodeAbiParameters, pad, parseAbiParameters, toEventSelector, toHex, type Address, type Hex } from "viem";
import { noopLogger } from "@qi/core";
import { LogsRpcError, type ChainLog, type LogQuery } from "../src/logs/client";
import { VaultKeys } from "../src/vault-keys";

const VAULT: Address = "0x9192B9Eb5336DD8FEeb965a083e7DF2aFd76dfd6";
const OWNER: Address = "0x00000000000000000000000000000000000000aa";
const OPENED = toEventSelector("VaultOpened(address,bytes,uint256)");
const ROTATED = toEventSelector("KeyRotated(address,bytes)");
const key = (n: number): Hex => toHex(new Uint8Array(40).fill(n));

const log = (event: Hex, n: number, block: bigint, logIndex = 0): ChainLog => ({
  address: VAULT,
  topics: [event, pad(OWNER, { size: 32 })],
  data: event === OPENED ? encodeAbiParameters(parseAbiParameters("bytes, uint256"), [key(n), 0n]) : encodeAbiParameters(parseAbiParameters("bytes"), [key(n)]),
  blockNumber: block,
  blockTimestamp: null,
  transactionHash: pad(toHex(n), { size: 32 }),
  logIndex,
});

function chain(all: ChainLog[], head: bigint, refuseOver = 0n) {
  const queries: LogQuery[] = [];
  return {
    queries,
    logs: {
      head: async () => head,
      step: async (query: LogQuery, cursor: bigint, bound: bigint) => {
        queries.push(query);
        if (refuseOver && queries.length === 1) throw new LogsRpcError("refused");
        const span = 400n;
        const to = cursor + span - 1n < bound ? cursor + span - 1n : bound;
        return { from: cursor, to, logs: all.filter((l) => l.blockNumber >= cursor && l.blockNumber <= to) };
      },
    },
  };
}

describe("vault key history", () => {
  it("lists every key of one owner in chain order, from the vault's own events", async () => {
    const { logs, queries } = chain([log(ROTATED, 2, 300n, 4), log(OPENED, 1, 120n), log(ROTATED, 3, 300n, 9)], 1_000n);
    const keys = new VaultKeys({ logs, vault: VAULT, fromBlock: 100n, logger: noopLogger, now: () => 0 });
    const r = await keys.keys(OWNER);
    expect(r.complete).toBe(true);
    expect(r.keys.map((k) => [k.publicKey, k.block, k.logIndex])).toEqual([[key(1), 120, 0], [key(2), 300, 4], [key(3), 300, 9]]);
    expect(queries[0]).toEqual({ address: VAULT, topics: [[OPENED, ROTATED], pad(OWNER, { size: 32 })] });
  });

  it("keeps going within one request after a refusal", async () => {
    const { logs } = chain([log(OPENED, 1, 900n)], 1_000n, 1n);
    const r = await new VaultKeys({ logs, vault: VAULT, fromBlock: 100n, logger: noopLogger }).keys(OWNER);
    expect(r).toMatchObject({ complete: true, keys: [{ block: 900 }] });
  });

  it("never calls an unread chain complete", async () => {
    const logs = { head: async () => { throw new Error("down"); }, step: async () => { throw new Error("down"); } };
    expect(await new VaultKeys({ logs, vault: VAULT, fromBlock: 100n, logger: noopLogger }).keys(OWNER)).toEqual({ keys: [], complete: false });
  });
});
