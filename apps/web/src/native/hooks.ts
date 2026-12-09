import { createContext, useContext, useEffect, useRef, useState } from "react";

/** False while a screen sits under a pushed layer or is leaving; polling pauses there. */
export const LayerActive = createContext(true);

/**
 * Runs `fn` now and every `ms` while the tab is visible and the screen is the top layer. Paused
 * polls run again as soon as the tab or the screen is back.
 */
export function usePoll(fn: () => void | Promise<void>, ms: number, deps: readonly unknown[] = []): void {
  const saved = useRef(fn);
  saved.current = fn;
  const active = useContext(LayerActive);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let inflight = false;
    let timer = 0;
    const visible = (): boolean => document.visibilityState === "visible";
    const tick = async (): Promise<void> => {
      if (inflight || !alive) return;
      window.clearTimeout(timer);
      if (!visible()) return;
      inflight = true;
      await Promise.resolve().then(saved.current).catch(() => undefined);
      inflight = false;
      if (alive && visible()) timer = window.setTimeout(() => void tick(), ms);
    };
    void tick();
    const onVisible = (): void => {
      if (visible()) void tick();
      else window.clearTimeout(timer);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ms, active, ...deps]);
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}
