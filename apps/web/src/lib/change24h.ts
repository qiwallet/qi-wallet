import { useEffect, useState } from "react";
import { api } from "./api";

const TTL_MS = 5 * 60_000;

const cache = new Map<string, { at: number; value: number | null }>();
const inflight = new Map<string, Promise<number | null>>();

/**
 * Percent change over the last day of 5-minute candles, the same figure the token chart shows,
 * or null when the token has no candles. Cached per token for five minutes.
 */
export function change24h(address: string): Promise<number | null> {
  const key = address.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.value);
  const pending = inflight.get(key);
  if (pending) return pending;
  const run = api
    .launchpadCandles(address, "5m")
    .then((res) => {
      const first = res.candles[0];
      const last = res.candles[res.candles.length - 1];
      return first && last && first.o > 0 ? ((last.c - first.o) / first.o) * 100 : null;
    })
    .catch(() => null)
    .then((value) => {
      cache.set(key, { at: Date.now(), value });
      inflight.delete(key);
      return value;
    });
  inflight.set(key, run);
  return run;
}

export function useChange24h(address: string, enabled: boolean): number | null {
  const key = address.toLowerCase();
  const [value, setValue] = useState<number | null>(() => cache.get(key)?.value ?? null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = (): void => {
      void change24h(address).then((v) => {
        if (live) setValue(v);
      });
    };
    load();
    const timer = window.setInterval(load, TTL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [key, enabled]);
  return enabled ? value : null;
}
