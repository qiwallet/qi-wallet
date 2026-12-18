/**
 * Background chain readers (launchpad index, holder index, feed sync) run only while people use a
 * feature that needs them: for WINDOW_MS after the last such request. Switched on by
 * BACKGROUND_ON_DEMAND=1 (set on the server to keep hosting costs down); without it, and in tests,
 * the readers run continuously.
 */
export const ON_DEMAND = process.env.BACKGROUND_ON_DEMAND === "1";
const DEFAULT_WINDOW_MS = 3 * 60_000;
const WINDOW_MS = Math.max(60_000, Number(process.env.BACKGROUND_ACTIVE_MS ?? DEFAULT_WINDOW_MS) || DEFAULT_WINDOW_MS);

/**
 * Requests that need fresh launchpad data. Pages, static files, logos, the price pill, health checks
 * and unknown paths are not here, so a crawler reading the site never starts the readers.
 */
const READER_ROUTES = /^\/api\/(?:launchpad\/(?:tokens|token|quote|swap)\b|token\/|wallet\/|mind\/chat\b|campaign\/record\b)/;

let lastRequestAt = 0;
const waiting = new Set<() => void>();

export function needsReaders(url: string): boolean {
  return READER_ROUTES.test(url);
}

/** Called for every request that needs the readers. */
export function touchActivity(now: number = Date.now()): void {
  lastRequestAt = now;
  for (const wake of waiting) wake();
}

export function backgroundActive(now: number = Date.now()): boolean {
  return !ON_DEMAND || now - lastRequestAt < WINDOW_MS;
}

/** Waits, without timers or network work, until a request needs the readers (returns at once when not on demand). */
export async function waitForActivity(signal: AbortSignal): Promise<void> {
  while (!signal.aborted && !backgroundActive()) {
    await new Promise<void>((resolve) => {
      const done = (): void => {
        waiting.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      waiting.add(done);
      signal.addEventListener("abort", done);
    });
  }
}
