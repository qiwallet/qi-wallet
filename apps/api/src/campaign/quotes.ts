import type { Address, Hex } from "viem";
import type { BridgeApi } from "../bridge";

export const BRIDGE_QUOTE_TTL_MS = 48 * 60 * 60_000;
export const MAX_BRIDGE_QUOTES = 100_000;

export interface BridgeQuoteRecord {
  recipient: Address;
  /** Wei expected on chain 4663. */
  amountOut: bigint;
  /** Unix milliseconds of the quote. */
  at: number;
}

export interface StoredBridgeQuote {
  requestId: string;
  recipient: Address;
  amountOut: string;
  at: number;
}

/**
 * Bridge quotes this API handed out, so a later credit can prove the bridge-in went through our
 * flow. Bounded and kept for 48 hours; the map stays in quote order, oldest first.
 */
export class BridgeQuoteBook {
  private readonly entries = new Map<string, BridgeQuoteRecord>();

  constructor(
    private readonly now: () => number,
    private readonly maxEntries: number = MAX_BRIDGE_QUOTES,
    private readonly ttlMs: number = BRIDGE_QUOTE_TTL_MS,
  ) {}

  remember(requestId: Hex, recipient: Address, amountOut: bigint): void {
    const key = requestId.toLowerCase();
    this.prune();
    this.entries.delete(key);
    this.entries.set(key, { recipient, amountOut, at: this.now() });
    this.trim();
  }

  get(requestId: Hex): BridgeQuoteRecord | null {
    const entry = this.entries.get(requestId.toLowerCase());
    return entry && this.now() - entry.at <= this.ttlMs ? entry : null;
  }

  delete(requestId: Hex): void {
    this.entries.delete(requestId.toLowerCase());
  }

  serialize(): StoredBridgeQuote[] {
    this.prune();
    return [...this.entries.entries()].map(([requestId, e]) => ({ requestId, recipient: e.recipient, amountOut: e.amountOut.toString(), at: e.at }));
  }

  /** Loads saved quotes that are still fresh; quotes taken since startup win and stay newest. */
  restore(saved: readonly StoredBridgeQuote[]): void {
    const live = new Map(this.entries);
    this.entries.clear();
    for (const q of [...saved].sort((a, b) => a.at - b.at)) {
      if (this.now() - q.at <= this.ttlMs && !live.has(q.requestId)) this.entries.set(q.requestId, { recipient: q.recipient, amountOut: BigInt(q.amountOut), at: q.at });
    }
    for (const [key, entry] of live) this.entries.set(key, entry);
    this.trim();
  }

  private trim(): void {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (now - entry.at <= this.ttlMs) break;
      this.entries.delete(key);
    }
  }
}

/** Wraps the bridge so every successful quote is remembered for the volume campaign. */
export function attributedBridge(bridge: BridgeApi, book: { rememberBridgeQuote(requestId: Hex, recipient: Address, amountOut: bigint): void }): BridgeApi {
  return {
    async quote(request) {
      const quote = await bridge.quote(request);
      book.rememberBridgeQuote(quote.requestId, request.recipient, BigInt(quote.amountOut));
      return quote;
    },
    status: (requestId) => bridge.status(requestId),
  };
}
