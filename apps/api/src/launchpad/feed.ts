import { getAddress, type Address } from "viem";
import { z } from "zod";
import { normalizeLogo, normalizeSocialMap, type Socials } from "./metadata";

/** One token as the launchpad's public data service reports it; prices are live, not verified on chain. */
export interface FeedItem {
  address: Address;
  factory: Address;
  launchedBlock: number | null;
  /** Pair currency: the zero address for native ETH. */
  pairToken: Address;
  /** Whole pair units per whole token. */
  priceQuote: number | null;
  /** USD per whole pair unit. */
  pairUsd: number | null;
  /** Supply outside burn addresses, in whole tokens. */
  circulating: number | null;
  /** Unix seconds of the last trade. */
  lastTradeAt: number | null;
  /** Token image as an https URL (ipfs references through a public gateway); null when absent. */
  logo: string | null;
  /** Unix seconds of the launch. */
  createdAt: number | null;
  /** Links the launch page lists, https only; null when the item carries no socials field. */
  socials: Socials | null;
}

/** OHLC in whole pair units per whole token, bucket start in unix seconds. */
export interface FeedCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type FeedSort = "marketCap" | "active";
export type FeedInterval = "5m" | "1h" | "1d";

export class FeedError extends Error {
  override readonly name = "FeedError";
  constructor(readonly reason: "unreachable" | "status" | "malformed") {
    super(reason);
  }
}

const MAX_BODY_BYTES = 4 * 1024 * 1024;
/** The service answers at most this many addresses per pinned request. */
export const PINNED_MAX = 8;

const HexAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((a) => getAddress(a.toLowerCase()));
const Finite = z.number().finite();
const Positive = Finite.positive();

const ItemSchema = z.object({
  address: HexAddress,
  factory: HexAddress,
  launchedBlock: z.number().int().nonnegative().nullish(),
  quote: z.object({ address: HexAddress }),
  priceQuote: Positive.nullish(),
  quoteUsd: Positive.nullish(),
  circulatingSupply: Finite.nonnegative().nullish(),
  lastTradeAt: z.number().int().nonnegative().nullish(),
  artwork: z.string().max(4096).nullish().catch(null),
  createdAt: z.number().int().positive().nullish().catch(null),
  socials: z.record(z.string(), z.string().max(512).nullable()).nullish().catch(null),
});

const PageSchema = z.object({ items: z.array(z.unknown()).max(500), nextCursor: z.string().max(200).nullish() });
const PinnedSchema = z.object({ items: z.array(z.unknown()).max(500) });

const CandleSchema = z.object({
  time: z.number().int().positive(),
  open: Positive,
  high: Positive,
  low: Positive,
  close: Positive,
  volumeQuote: Finite.nonnegative().nullish(),
});
const CandlesSchema = z.array(z.unknown()).max(5000);

/** Valid items only: one malformed entry never drops the rest of a page. */
export function parseItems(raw: readonly unknown[]): FeedItem[] {
  const out: FeedItem[] = [];
  for (const entry of raw) {
    const parsed = ItemSchema.safeParse(entry);
    if (!parsed.success) continue;
    const item = parsed.data;
    out.push({
      address: item.address,
      factory: item.factory,
      launchedBlock: item.launchedBlock ?? null,
      pairToken: item.quote.address,
      priceQuote: item.priceQuote ?? null,
      pairUsd: item.quoteUsd ?? null,
      circulating: item.circulatingSupply ?? null,
      lastTradeAt: item.lastTradeAt ?? null,
      logo: normalizeLogo(item.artwork ?? undefined),
      createdAt: item.createdAt ?? null,
      socials: item.socials ? normalizeSocialMap(item.socials) : null,
    });
  }
  return out;
}

export function parseCandles(raw: readonly unknown[]): FeedCandle[] {
  const out: FeedCandle[] = [];
  for (const entry of raw) {
    const parsed = CandleSchema.safeParse(entry);
    if (!parsed.success) continue;
    const c = parsed.data;
    if (c.high < c.low) continue;
    out.push({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volumeQuote ?? 0 });
  }
  return out.sort((a, b) => a.time - b.time);
}

export interface FeedOptions {
  /** Origin of the service, from LAUNCHPAD_DATA_URL. */
  baseUrl: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** Read-only client for the launchpad's public data service. Errors never carry the URL. */
export class LaunchpadFeed {
  private readonly base: string;
  private readonly timeoutMs: number;
  private readonly fetcher: typeof fetch;

  constructor(options: FeedOptions) {
    this.base = options.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 8_000;
    this.fetcher = options.fetch ?? fetch;
  }

  async page(sort: FeedSort, cursor: string | null): Promise<{ items: FeedItem[]; next: string | null }> {
    const params = new URLSearchParams({ sort });
    if (cursor) params.set("cursor", cursor);
    const body = PageSchema.safeParse(await this.get(`/api/launches?${params.toString()}`));
    if (!body.success) throw new FeedError("malformed");
    return { items: parseItems(body.data.items), next: body.data.nextCursor ?? null };
  }

  async pinned(addresses: readonly Address[]): Promise<FeedItem[]> {
    if (addresses.length === 0) return [];
    const list = addresses.slice(0, PINNED_MAX).map((a) => a.toLowerCase()).join(",");
    const body = PinnedSchema.safeParse(await this.get(`/api/launches/pinned?addresses=${list}`));
    if (!body.success) throw new FeedError("malformed");
    return parseItems(body.data.items);
  }

  async candles(address: Address, interval: FeedInterval, limit: number): Promise<FeedCandle[]> {
    const params = new URLSearchParams({ view: "candles", interval, limit: String(limit) });
    const body = CandlesSchema.safeParse(await this.get(`/api/launches/${address.toLowerCase()}?${params.toString()}`));
    if (!body.success) throw new FeedError("malformed");
    return parseCandles(body.data);
  }

  private async get(path: string): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.base}${path}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch {
      throw new FeedError("unreachable");
    }
    if (!response.ok) throw new FeedError("status");
    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new FeedError("unreachable");
    }
    if (text.length > MAX_BODY_BYTES) throw new FeedError("malformed");
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new FeedError("malformed");
    }
  }
}
