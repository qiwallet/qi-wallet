import { describe, expect, it } from "vitest";
import { getAddress, type Address } from "viem";
import { noopLogger } from "@qi/core";
import { FeedError, LaunchpadFeed, parseCandles, parseItems, type FeedItem } from "../src/launchpad/feed";
import { FeedSync, type FeedSink } from "../src/launchpad/feed-sync";

const BASE = "https://data.example";
const TOKEN = "0x51250b135174ca09450ec01c4aff73cf69dbb590";
const FACTORY = "0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e";
const ZERO = "0x0000000000000000000000000000000000000000";

function rawItem(address: string, extra: Record<string, unknown> = {}) {
  return { address, factory: FACTORY, launchedBlock: 40_138_679, quote: { address: ZERO, symbol: "ETH" }, priceQuote: 2e-9, quoteUsd: 3000, circulatingSupply: 9.9e8, lastTradeAt: 1_765_300_000, name: "ignored", ...extra };
}

function stubFetch(respond: (url: string) => Response | Promise<Response>) {
  const urls: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    return respond(url);
  }) as typeof fetch;
  return { urls, fetcher };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("feed parsing", () => {
  it("keeps valid items, maps the quote and drops malformed entries", () => {
    const items = parseItems([rawItem(TOKEN), rawItem("0x123"), { address: TOKEN }, rawItem(TOKEN, { priceQuote: null, quoteUsd: -1, circulatingSupply: undefined, lastTradeAt: null })]);
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      address: getAddress(TOKEN),
      factory: getAddress(FACTORY),
      launchedBlock: 40_138_679,
      pairToken: ZERO,
      priceQuote: 2e-9,
      pairUsd: 3000,
      circulating: 9.9e8,
      lastTradeAt: 1_765_300_000,
      logo: null,
      createdAt: null,
      socials: null,
    });
    const sparse = parseItems([rawItem(TOKEN, { priceQuote: null, quoteUsd: null, circulatingSupply: null, lastTradeAt: null, launchedBlock: null })]);
    expect(sparse[0]).toMatchObject({ priceQuote: null, pairUsd: null, circulating: null, lastTradeAt: null, launchedBlock: null });
  });

  it("reads the token image and launch time, and never drops an item for a bad image", () => {
    const cid = "bafybeib2aspxbl443kxnvf5vuhq6pfcfeotm5pcw66sy25qlhodwpsjdsq";
    const [ipfs, plain, bad] = parseItems([
      rawItem(TOKEN, { artwork: `ipfs://${cid}`, createdAt: 1_787_100_252 }),
      rawItem(TOKEN, { artwork: "https://images.example/a.png" }),
      rawItem(TOKEN, { artwork: 42, createdAt: "soon" }),
    ]);
    expect(ipfs).toMatchObject({ logo: `https://ipfs.io/ipfs/${cid}`, createdAt: 1_787_100_252 });
    expect(plain).toMatchObject({ logo: "https://images.example/a.png", createdAt: null });
    expect(bad).toMatchObject({ logo: null, createdAt: null, priceQuote: 2e-9 });
  });

  it("reads the launch page links as https URLs and drops anything else", () => {
    const [full, bad] = parseItems([
      rawItem(TOKEN, { socials: { twitter: "https://x.com/qi", telegram: "t.me/qi", website: null, discord: "javascript:alert(1)", farcaster: "not a link" } }),
      rawItem(TOKEN, { socials: "nope" }),
    ]);
    expect(full!.socials).toEqual({ twitter: "https://x.com/qi", telegram: "https://t.me/qi" });
    expect(bad).toMatchObject({ socials: null, priceQuote: 2e-9 });
  });

  it("sorts candles by time and drops invalid ones", () => {
    const candles = parseCandles([
      { time: 600, open: 2, high: 3, low: 1, close: 2.5, volumeQuote: 4 },
      { time: 300, open: 1, high: 2, low: 1, close: 2 },
      { time: 900, open: 1, high: 0.5, low: 1, close: 1 },
      { time: 1200, open: 0, high: 1, low: 1, close: 1 },
      "x",
    ]);
    expect(candles).toEqual([
      { time: 300, open: 1, high: 2, low: 1, close: 2, volume: 0 },
      { time: 600, open: 2, high: 3, low: 1, close: 2.5, volume: 4 },
    ]);
  });
});

describe("feed client", () => {
  it("reads ranked pages with a cursor", async () => {
    const { urls, fetcher } = stubFetch(() => json({ items: [rawItem(TOKEN)], nextCursor: "next-1" }));
    const feed = new LaunchpadFeed({ baseUrl: `${BASE}/`, fetch: fetcher });
    const page = await feed.page("marketCap", "abc");
    expect(urls).toEqual([`${BASE}/api/launches?sort=marketCap&cursor=abc`]);
    expect(page.next).toBe("next-1");
    expect(page.items.map((i) => i.address.toLowerCase())).toEqual([TOKEN]);
  });

  it("asks for at most the pinned limit and candles of one token", async () => {
    const { urls, fetcher } = stubFetch((url) => (url.includes("candles") ? json([{ time: 300, open: 1, high: 1, low: 1, close: 1 }]) : json({ items: [] })));
    const feed = new LaunchpadFeed({ baseUrl: BASE, fetch: fetcher });
    const many = Array.from({ length: 10 }, (_, i) => `0x${String(i).padStart(40, "a")}` as Address);
    expect(await feed.pinned([])).toEqual([]);
    await feed.pinned(many);
    await feed.candles(getAddress(TOKEN), "1h", 168);
    expect(urls[0]).toBe(`${BASE}/api/launches/pinned?addresses=${many.slice(0, 8).join(",")}`);
    expect(urls[1]).toBe(`${BASE}/api/launches/${TOKEN}?view=candles&interval=1h&limit=168`);
  });

  it("fails with a reason that never carries the URL", async () => {
    const cases: [() => Response | Promise<Response>, string][] = [
      [() => json({}, 503), "status"],
      [() => Promise.reject(new Error(`connect ${BASE}`)), "unreachable"],
      [() => new Response("<html>", { status: 200 }), "malformed"],
      [() => json({ items: "x" }), "malformed"],
    ];
    for (const [respond, reason] of cases) {
      const feed = new LaunchpadFeed({ baseUrl: BASE, fetch: stubFetch(respond).fetcher });
      const error = await feed.page("active", null).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FeedError);
      expect((error as FeedError).reason).toBe(reason);
      expect((error as FeedError).message).not.toContain("example");
    }
  });
});

describe("feed sync", () => {
  it("reads two ranked pages, the active page and viewed tokens in chunks", async () => {
    const calls: string[] = [];
    const item = (n: number) => ({ address: `0x${String(n).padStart(40, "0")}` }) as FeedItem;
    const feed = {
      page: async (sort: string, cursor: string | null) => {
        calls.push(`${sort}:${cursor}`);
        if (sort === "active") return { items: [item(9)], next: "ignored" };
        return cursor === null ? { items: [item(1)], next: "c2" } : { items: [item(2)], next: "c3" };
      },
      pinned: async (addresses: readonly Address[]) => {
        calls.push(`pinned:${addresses.length}`);
        return [item(3)];
      },
    } as unknown as LaunchpadFeed;
    const applied: { count: number; at: number | undefined }[] = [];
    const wanted = Array.from({ length: 30 }, (_, i) => `0x${String(i).padStart(40, "b")}` as Address);
    const sink: FeedSink = { applyFeed: (items, at) => void applied.push({ count: items.length, at }), feedWanted: () => wanted };
    const sync = new FeedSync(feed, sink, noopLogger, () => 42);
    expect(await sync.hotRound()).toBe("c3");
    expect(calls).toEqual(["marketCap:null", "marketCap:c2", "active:null", "pinned:8", "pinned:8", "pinned:8"]);
    expect(applied).toHaveLength(6);
    expect(applied.every((a) => a.at === 42)).toBe(true);
  });
});
