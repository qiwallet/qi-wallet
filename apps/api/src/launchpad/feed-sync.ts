import type { Address } from "viem";
import { errorKind, type Logger } from "@qi/core";
import { sleep } from "../sleep";
import { FeedError, PINNED_MAX, type FeedItem, type LaunchpadFeed } from "./feed";
import { waitForActivity } from "../activity";

/** The ranked list and the most recently traded page, read when a request needs them and the last read is this old. */
const ROUND_MS = 60 * 60_000;
/** In between, tokens people open that the last round did not bring. */
const WANTED_CHECK_MS = 15_000;
const HOT_PAGES = 2;
const MAX_PAGES = 30;
const CRAWL_PACE_MS = 700;
const PINNED_CHUNKS = 3;
const BACKOFF_MS = 12_000;
const MAX_BACKOFF_MS = 5 * 60_000;

export interface FeedSink {
  applyFeed(items: readonly FeedItem[], at?: number): void;
  feedWanted(): Address[];
}

/**
 * Reads the launchpad's public feed, at most once an hour and only while the app is in use: the
 * ranked list by market cap, the page of the most recently traded tokens, and any viewed token not
 * on them. Failures back off; the chain index keeps serving meanwhile.
 */
export class FeedSync {
  private readonly controller = new AbortController();
  private running: Promise<void> | null = null;
  private nextRoundAt = 0;

  constructor(
    private readonly feed: LaunchpadFeed,
    private readonly sink: FeedSink,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = this.run();
  }

  async stop(): Promise<void> {
    this.controller.abort();
    await this.running;
  }

  /** The top pages, the active page and viewed tokens; returns the cursor after the top pages. */
  async hotRound(): Promise<string | null> {
    let cursor: string | null = null;
    for (let i = 0; i < HOT_PAGES; i += 1) {
      const page = await this.feed.page("marketCap", cursor);
      this.sink.applyFeed(page.items, this.now());
      cursor = page.next;
      if (!cursor) break;
    }
    const active = await this.feed.page("active", null);
    this.sink.applyFeed(active.items, this.now());
    await this.wantedRound();
    return cursor;
  }

  private async wantedRound(): Promise<void> {
    const wanted = this.sink.feedWanted();
    for (let i = 0; i < PINNED_CHUNKS && i * PINNED_MAX < wanted.length; i += 1) {
      this.sink.applyFeed(await this.feed.pinned(wanted.slice(i * PINNED_MAX, (i + 1) * PINNED_MAX)), this.now());
    }
  }

  private async run(): Promise<void> {
    const signal = this.controller.signal;
    let failures = 0;
    while (!signal.aborted) {
      await waitForActivity(signal);
      if (signal.aborted) break;
      try {
        if (this.now() >= this.nextRoundAt) {
          await this.crawl(await this.hotRound(), signal);
          this.nextRoundAt = this.now() + ROUND_MS;
        } else await this.wantedRound();
        failures = 0;
        await sleep(WANTED_CHECK_MS, signal);
      } catch (error) {
        failures += 1;
        if (failures === 1 || failures % 20 === 0) this.logger.warn({ kind: error instanceof FeedError ? error.reason : errorKind(error), failures }, "launchpad feed retrying");
        await sleep(Math.min(MAX_BACKOFF_MS, BACKOFF_MS * 2 ** Math.min(failures, 5)), signal);
      }
    }
  }

  /** Walks the remaining ranked pages, at an even pace. */
  private async crawl(cursor: string | null, signal: AbortSignal): Promise<void> {
    for (let page = HOT_PAGES; cursor && page < MAX_PAGES && !signal.aborted; page += 1) {
      await sleep(CRAWL_PACE_MS, signal);
      const next = await this.feed.page("marketCap", cursor);
      this.sink.applyFeed(next.items, this.now());
      cursor = next.next;
    }
  }
}
