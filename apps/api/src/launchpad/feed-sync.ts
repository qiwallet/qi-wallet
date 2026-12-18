import type { Address } from "viem";
import { errorKind, type Logger } from "@qi/core";
import { sleep } from "../sleep";
import { FeedError, PINNED_MAX, type FeedItem, type LaunchpadFeed } from "./feed";
import { waitForActivity } from "../activity";

/** Top pages and the most recently traded page, plus viewed tokens. */
const HOT_MS = 12_000;
/** The rest of the ranked list. */
const FULL_MS = 3 * 60_000;
const HOT_PAGES = 2;
const MAX_PAGES = 30;
const CRAWL_PAGES_PER_ROUND = 4;
const CRAWL_PACE_MS = 700;
const PINNED_CHUNKS = 3;
const MAX_BACKOFF_MS = 5 * 60_000;

export interface FeedSink {
  applyFeed(items: readonly FeedItem[], at?: number): void;
  feedWanted(): Address[];
}

/**
 * Polls the launchpad's public feed: every 12 s the two top pages by market cap, the page of the
 * most recently traded tokens and any viewed token not on them; every 3 minutes the rest of the
 * ranked list, a few pages per round. Failures back off; the chain index keeps serving meanwhile.
 */
export class FeedSync {
  private readonly controller = new AbortController();
  private running: Promise<void> | null = null;
  private nextFullAt = 0;
  private fullCursor: string | null = null;
  private crawled = 0;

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

  /** One hot round; returns the cursor after the hot pages. */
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
    const wanted = this.sink.feedWanted();
    for (let i = 0; i < PINNED_CHUNKS && i * PINNED_MAX < wanted.length; i += 1) {
      this.sink.applyFeed(await this.feed.pinned(wanted.slice(i * PINNED_MAX, (i + 1) * PINNED_MAX)), this.now());
    }
    return cursor;
  }

  private async run(): Promise<void> {
    const signal = this.controller.signal;
    let failures = 0;
    while (!signal.aborted) {
      await waitForActivity(signal);
      if (signal.aborted) break;
      try {
        const cursor = await this.hotRound();
        if (this.now() >= this.nextFullAt) {
          this.fullCursor = cursor;
          this.crawled = HOT_PAGES;
          this.nextFullAt = this.now() + FULL_MS;
        }
        await this.crawlStep(signal);
        failures = 0;
        await sleep(HOT_MS, signal);
      } catch (error) {
        failures += 1;
        if (failures === 1 || failures % 20 === 0) this.logger.warn({ kind: error instanceof FeedError ? error.reason : errorKind(error), failures }, "launchpad feed retrying");
        await sleep(Math.min(MAX_BACKOFF_MS, HOT_MS * 2 ** Math.min(failures, 5)), signal);
      }
    }
  }

  /** Walks the remaining ranked pages between hot rounds, a few at a time. */
  private async crawlStep(signal: AbortSignal): Promise<void> {
    for (let i = 0; i < CRAWL_PAGES_PER_ROUND && this.fullCursor && this.crawled < MAX_PAGES && !signal.aborted; i += 1) {
      await sleep(CRAWL_PACE_MS, signal);
      const page = await this.feed.page("marketCap", this.fullCursor);
      this.sink.applyFeed(page.items, this.now());
      this.fullCursor = page.next;
      this.crawled += 1;
    }
  }
}
