import { decodeAbiParameters, pad, parseAbiParameters, toEventSelector, type Address, type Hex } from "viem";
import { z } from "zod";
import { errorKind, type Logger } from "@qi/core";
import { LogsRpcError, type ChainLog, type LogsClient } from "./logs/client";
import { readJsonFile, ThrottledWriter } from "./persist";

/** ERC-5564 `Announcement`; scheme id, stealth address and caller are indexed. */
const ANNOUNCEMENT = toEventSelector("Announcement(uint256,address,address,bytes,bytes)");
const SCHEME: Hex = pad("0x3", { size: 32 });
/** The scheme's announcement is exactly a compressed point and an ML-KEM-768 ciphertext. */
const EPHEMERAL_HEX = 2 + 2 * 1121;
const BODY = parseAbiParameters("bytes ephemeralPubKey, bytes metadata");

const FRESH_MS = 8_000;
/** Log requests per refresh. A refresh that runs out answers `complete: false` and the next one goes on. */
const REQUESTS = 12;
/** A quiet chain is saved this often too, so a restart does not read it again. */
const SAVE_EVERY = 1_000_000n;
export const PAGE = 200;

export interface StealthAnnouncement {
  address: Address;
  ephemeralPubKey: Hex;
  /** First byte of the metadata, 0 to 255. */
  viewTag: number;
  block: number;
  hash: Hex;
}

export interface StealthResponse {
  items: StealthAnnouncement[];
  /** Pass as `after` to go on from here. */
  next: number;
  /** False while there is more to read, here or on chain. */
  complete: boolean;
}

export interface StealthApi {
  announcements(after: number): Promise<StealthResponse>;
}

const Saved = z.object({
  v: z.literal(1),
  cursor: z.string().regex(/^\d+$/),
  items: z.array(z.tuple([z.string(), z.string(), z.number(), z.number(), z.string()])),
});

/** Null for an announcement the scheme says to skip. */
export function parseAnnouncement(log: ChainLog): StealthAnnouncement | null {
  const topic = log.topics[2];
  if (!topic || log.topics[1] !== SCHEME) return null;
  try {
    const [ephemeralPubKey, metadata] = decodeAbiParameters(BODY, log.data);
    if (ephemeralPubKey.length !== EPHEMERAL_HEX || metadata.length < 4) return null;
    return { address: `0x${topic.slice(26)}`, ephemeralPubKey, viewTag: Number.parseInt(metadata.slice(2, 4), 16), block: Number(log.blockNumber), hash: log.transactionHash };
  } catch {
    return null;
  }
}

/**
 * Every stealth announcement of scheme 3 since `fromBlock`, in chain order and the same for every
 * caller: the app tries its own keys on the device, so this server never learns which are whose.
 * Reads the chain only when somebody asks.
 */
export class StealthFeed implements StealthApi {
  private items: StealthAnnouncement[] = [];
  private cursor: bigint;
  private savedCursor: bigint;
  private caughtUp = false;
  private checkedAt = 0;
  private refreshing: Promise<void> | null = null;
  private loading: Promise<void> | null = null;
  private readonly writer: ThrottledWriter | null;

  constructor(private readonly options: { logs: Pick<LogsClient, "head" | "step">; announcer: Address; fromBlock: bigint; file: string | null; logger: Logger; now?: () => number }) {
    this.cursor = this.savedCursor = options.fromBlock;
    this.writer = options.file
      ? new ThrottledWriter(options.file, () => ({ v: 1, cursor: this.cursor.toString(), items: this.items.map((i) => [i.address, i.ephemeralPubKey, i.viewTag, i.block, i.hash]) }), 5_000, (error) =>
          options.logger.warn({ event: "stealth_save", kind: errorKind(error) }, "stealth feed not saved"))
      : null;
  }

  async announcements(after: number): Promise<StealthResponse> {
    this.loading ??= this.load();
    await this.loading;
    const now = (this.options.now ?? Date.now)();
    if (!this.caughtUp || now - this.checkedAt >= FRESH_MS) {
      this.refreshing ??= this.refresh().finally(() => (this.refreshing = null));
      await this.refreshing;
    }
    // A cursor past the end comes from a feed that was rebuilt: start again.
    const start = after > this.items.length ? 0 : after;
    const items = this.items.slice(start, start + PAGE);
    const next = start + items.length;
    return { items, next, complete: this.caughtUp && next === this.items.length };
  }

  flush(): Promise<void> {
    return this.writer?.flush() ?? Promise.resolve();
  }

  private async load(): Promise<void> {
    const saved = this.options.file ? Saved.safeParse(await readJsonFile(this.options.file)) : null;
    if (!saved?.success || BigInt(saved.data.cursor) < this.options.fromBlock) return;
    this.cursor = this.savedCursor = BigInt(saved.data.cursor);
    this.items = saved.data.items.map(([address, ephemeralPubKey, viewTag, block, hash]) => ({ address: address as Address, ephemeralPubKey: ephemeralPubKey as Hex, viewTag, block, hash: hash as Hex }));
  }

  private async refresh(): Promise<void> {
    const before = this.items.length;
    try {
      const head = await this.options.logs.head();
      this.caughtUp = this.cursor > head;
      for (let i = 0; i < REQUESTS && this.cursor <= head; i += 1) {
        const step = await this.options.logs.step({ address: this.options.announcer, topics: [ANNOUNCEMENT, SCHEME] }, this.cursor, head, "forward").catch((error: unknown) => {
          // A refusal has already narrowed the next window, so go on instead of waiting for the next caller.
          if (error instanceof LogsRpcError && error.reason === "refused" && i < REQUESTS - 1) return null;
          throw error;
        });
        if (!step) continue;
        const { to, logs } = step;
        const found = logs.filter((l) => l.blockNumber >= this.cursor && l.blockNumber <= to).sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
        this.items.push(...found.flatMap((l) => parseAnnouncement(l) ?? []));
        this.cursor = to + 1n;
        this.caughtUp = this.cursor > head;
      }
      this.checkedAt = (this.options.now ?? Date.now)();
    } catch (error) {
      this.caughtUp = false;
      this.options.logger.warn({ event: "stealth_refresh", kind: errorKind(error) }, "announcements not refreshed");
    }
    if (this.items.length === before && this.cursor - this.savedCursor < SAVE_EVERY) return;
    this.savedCursor = this.cursor;
    this.writer?.schedule();
  }
}
