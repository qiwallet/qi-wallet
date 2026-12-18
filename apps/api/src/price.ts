import { errorKind, type Logger } from "@qi/core";
import { backgroundActive, ON_DEMAND } from "./activity";

/** A wallet, not an exchange: one reading an hour, and on demand only when a request asks for it. */
const REFRESH_MS = 60 * 60_000;
const CHECK_MS = 60_000;
const STALE_MS = 3 * REFRESH_MS;
/** A failing source is logged once, then about every ten minutes while it keeps failing. */
const LOG_EVERY_FAILURES = 10;
const ENSURE_TIMEOUT_MS = 3_000;

export interface EthPriceResponse {
  ethUsd: number | null;
  /** Unix milliseconds of the reading. */
  at: number | null;
}

export interface PriceApi {
  eth(): EthPriceResponse;
  /** Waits for a current reading when the last one is old; never rejects. */
  ensure?(): Promise<void>;
}

export interface EthUsdReader {
  read(): Promise<number | null>;
}

/**
 * Keeps the latest ETH/USD reading fresh on its own timer, independent of the launchpad indexer,
 * so the price is served even when indexing is switched off. A reading older than three hours is
 * treated as missing.
 */
export class EthUsdFeed implements PriceApi {
  private reading: { value: number; at: number } | null = null;
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private stopped = false;
  private failures = 0;
  private pending: Promise<void> | null = null;

  constructor(
    private readonly source: EthUsdReader,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
    private readonly intervalMs: number = REFRESH_MS,
  ) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    const tick = async (): Promise<void> => {
      if (backgroundActive() && this.due()) await this.refresh();
      if (this.stopped) return;
      this.timer = setTimeout(() => void tick(), Math.min(CHECK_MS, this.intervalMs));
      this.timer.unref();
    };
    void tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private due(): boolean {
    return !this.reading || this.now() - this.reading.at >= this.intervalMs;
  }

  async ensure(): Promise<void> {
    if (!ON_DEMAND || !this.due()) return;
    this.pending ??= this.refresh().finally(() => (this.pending = null));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.pending, new Promise<void>((resolve) => (timer = setTimeout(resolve, ENSURE_TIMEOUT_MS)))]);
    clearTimeout(timer);
  }

  async refresh(): Promise<void> {
    try {
      const value = await this.source.read();
      if (value !== null) this.reading = { value, at: this.now() };
      this.failures = 0;
    } catch (error) {
      this.failures += 1;
      if (this.failures === 1 || this.failures % LOG_EVERY_FAILURES === 0) this.logger.warn({ kind: errorKind(error), failures: this.failures }, "eth price refresh failed");
    }
  }

  current(): number | null {
    if (!this.reading || this.now() - this.reading.at > STALE_MS) return null;
    return this.reading.value;
  }

  eth(): EthPriceResponse {
    const value = this.current();
    if (value === null || !this.reading) return { ethUsd: null, at: null };
    return { ethUsd: Number(value.toPrecision(6)), at: this.reading.at };
  }
}
