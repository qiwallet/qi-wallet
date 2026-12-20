import { describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeAbiParameters, pad, parseAbiParameters, toEventSelector, toHex, type Address, type Hex } from "viem";
import { noopLogger } from "@qi/core";
import { LogsClient, type ChainLog, type LogQuery } from "../src/logs/client";
import { PAGE, parseAnnouncement, StealthFeed } from "../src/stealth";

const ANNOUNCER: Address = "0x55649E01B5Df198D18D95b5cc5051630cfD45564";
const KEY = toHex(new Uint8Array(1121).fill(2));
const address = (n: number): Address => pad(toHex(n), { size: 20 });

function log(n: number, block: bigint, o: { key?: Hex; metadata?: Hex; scheme?: bigint; data?: Hex } = {}): ChainLog {
  return {
    address: ANNOUNCER,
    topics: [toEventSelector("Announcement(uint256,address,address,bytes,bytes)"), toHex(o.scheme ?? 3n, { size: 32 }), pad(address(n), { size: 32 }), pad("0x1", { size: 32 })],
    data: o.data ?? encodeAbiParameters(parseAbiParameters("bytes, bytes"), [o.key ?? KEY, o.metadata ?? "0xab"]),
    blockNumber: block,
    blockTimestamp: null,
    transactionHash: pad(toHex(n), { size: 32 }),
    logIndex: n,
  };
}

function chain(all: ChainLog[], head: bigint, span = 100n) {
  const state = { head, calls: 0, down: false };
  const logs = {
    head: async () => {
      if (state.down) throw new Error("down");
      return state.head;
    },
    step: async (query: LogQuery, cursor: bigint, bound: bigint) => {
      state.calls += 1;
      expect(query.address).toBe(ANNOUNCER);
      expect(query.topics[1]).toBe(toHex(3n, { size: 32 }));
      const to = cursor + span - 1n < bound ? cursor + span - 1n : bound;
      return { from: cursor, to, logs: all.filter((l) => l.blockNumber >= cursor && l.blockNumber <= to).reverse() };
    },
  };
  return { state, logs };
}

const feed = (logs: Pick<LogsClient, "head" | "step">, clock: { t: number }, file: string | null = null) => new StealthFeed({ logs, announcer: ANNOUNCER, fromBlock: 10n, file, logger: noopLogger, now: () => clock.t });

describe("stealth announcements", () => {
  it("reads a well-formed announcement and skips the rest", () => {
    expect(parseAnnouncement(log(5, 11n, { metadata: "0xabee" }))).toEqual({ address: address(5), ephemeralPubKey: KEY, viewTag: 0xab, block: 11, hash: pad("0x5", { size: 32 }) });
    for (const bad of [{ key: toHex(new Uint8Array(33)) }, { key: toHex(new Uint8Array(1122)) }, { metadata: "0x" as Hex }, { scheme: 1n }, { data: "0x1234" as Hex }]) expect(parseAnnouncement(log(5, 11n, bad))).toBeNull();
  });

  it("serves everything in chain order, then only what is new", async () => {
    const all = [log(1, 12n), log(2, 12n), log(3, 250n), log(4, 260n, { metadata: "0x" })];
    const { state, logs } = chain(all, 300n);
    const clock = { t: 0 };
    const f = feed(logs, clock);
    const first = await f.announcements(0);
    expect(first.items.map((i) => i.address)).toEqual([address(1), address(2), address(3)]);
    expect(first).toMatchObject({ next: 3, complete: true });
    const calls = state.calls;
    expect(await f.announcements(3)).toEqual({ items: [], next: 3, complete: true });
    expect(state.calls).toBe(calls);
    all.push(log(6, 310n));
    state.head = 320n;
    clock.t += 10_000;
    expect((await f.announcements(3)).items.map((i) => i.address)).toEqual([address(6)]);
    expect((await f.announcements(99)).next).toBe(4);
  });

  it("says when it has more to read, and goes on where it stopped", async () => {
    const { logs } = chain([log(1, 12n), log(2, 1_500n)], 1_600n);
    const f = feed(logs, { t: 0 });
    expect(await f.announcements(0)).toMatchObject({ next: 1, complete: false });
    expect(await f.announcements(1)).toMatchObject({ next: 2, complete: true });
  });

  it("narrows its window within one request when the endpoint refuses a wide one", async () => {
    const real = globalThis.fetch;
    const spans: number[] = [];
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      const { method, params } = JSON.parse(init.body as string) as { method: string; params: { fromBlock: Hex; toBlock: Hex }[] };
      if (method === "eth_blockNumber") return Response.json({ result: toHex(90_000) });
      const span = Number(params[0]!.toBlock) - Number(params[0]!.fromBlock) + 1;
      spans.push(span);
      return span > 30_000 ? Response.json({ error: { message: "range too wide" } }, { status: 400 }) : Response.json({ result: [] });
    }) as typeof fetch;
    try {
      const f = feed(new LogsClient({ urls: ["https://rpc.example"], maxSpan: 2_000_000n }), { t: 0 });
      expect(await f.announcements(0)).toEqual({ items: [], next: 0, complete: true });
      expect(spans.filter((s) => s > 30_000).length).toBeGreaterThan(0);
    } finally {
      globalThis.fetch = real;
    }
  });

  it("pages long lists", async () => {
    const { logs } = chain(Array.from({ length: PAGE + 1 }, (_, i) => log(i + 1, 12n)), 20n);
    const f = feed(logs, { t: 0 });
    expect(await f.announcements(0)).toMatchObject({ next: PAGE, complete: false });
    expect(await f.announcements(PAGE)).toMatchObject({ next: PAGE + 1, complete: true });
  });

  it("never calls an unread chain complete, and recovers", async () => {
    const { state, logs } = chain([log(1, 12n)], 20n);
    const f = feed(logs, { t: 0 });
    state.down = true;
    expect(await f.announcements(0)).toEqual({ items: [], next: 0, complete: false });
    state.down = false;
    expect(await f.announcements(0)).toMatchObject({ next: 1, complete: true });
  });

  it("keeps the list across a restart", async () => {
    const file = join(await mkdtemp(join(tmpdir(), "stealth-")), "stealth.json");
    const { state, logs } = chain([log(1, 12n)], 20n);
    const a = feed(logs, { t: 0 }, file);
    await a.announcements(0);
    await a.flush();
    state.head = 10n;
    expect((await feed(logs, { t: 0 }, file).announcements(0)).items).toHaveLength(1);
  });
});
