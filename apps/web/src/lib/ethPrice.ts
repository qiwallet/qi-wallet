import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";
import { market } from "./state";

const POLL_MS = 10 * 60_000;
/** Until the first reading arrives. */
const RETRY_MS = 15_000;
const FLASH_MS = 1200;

export type EthReading = { price: number | null; move: "up" | "down" | null };

let state: EthReading = { price: null, move: null };
const listeners = new Set<() => void>();
let users = 0;
let timer = 0;
let flash = 0;
let inflight = false;

function emit(next: EthReading): void {
  state = next;
  listeners.forEach((fn) => fn());
}

async function tick(): Promise<void> {
  if (inflight) return;
  window.clearTimeout(timer);
  inflight = true;
  if (document.visibilityState === "visible") {
    try {
      const { ethUsd } = await api.ethPrice();
      if (ethUsd !== null && Number.isFinite(ethUsd) && ethUsd !== state.price) {
        const move = state.price === null ? null : ethUsd > state.price ? "up" : "down";
        emit({ price: ethUsd, move });
        // Balances priced in USD follow the same reading.
        if (market.get().ethUsd !== ethUsd) market.set({ ethUsd });
        window.clearTimeout(flash);
        if (move) flash = window.setTimeout(() => emit({ ...state, move: null }), FLASH_MS);
      }
    } catch {
      /* keep the last reading */
    }
  }
  inflight = false;
  if (users > 0) timer = window.setTimeout(() => void tick(), state.price === null ? RETRY_MS : POLL_MS);
}

function onVisible(): void {
  if (document.visibilityState === "visible") void tick();
}

/** ETH/USD from `GET /api/price/eth`, which reads it once an hour; asked again every ten minutes while a component shows it. */
export function useEthPrice(): EthReading {
  useEffect(() => {
    users += 1;
    if (users === 1) {
      document.addEventListener("visibilitychange", onVisible);
      void tick();
    }
    return () => {
      users -= 1;
      if (users === 0) {
        window.clearTimeout(timer);
        document.removeEventListener("visibilitychange", onVisible);
      }
    };
  }, []);
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => state,
    () => state,
  );
}

export const usd = (n: number): string =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
