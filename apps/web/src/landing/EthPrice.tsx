import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { api } from "../lib/api";

const POLL_MS = 15_000;
const FLASH_MS = 1200;

type Reading = { price: number | null; move: "up" | "down" | null };

let state: Reading = { price: null, move: null };
const listeners = new Set<() => void>();
let users = 0;
let timer = 0;
let flash = 0;
let inflight = false;

function emit(next: Reading): void {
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
        window.clearTimeout(flash);
        if (move) flash = window.setTimeout(() => emit({ ...state, move: null }), FLASH_MS);
      }
    } catch {
      /* keep the last reading */
    }
  }
  inflight = false;
  if (users > 0) timer = window.setTimeout(() => void tick(), POLL_MS);
}

function onVisible(): void {
  if (document.visibilityState === "visible") void tick();
}

function useEthPrice(): Reading {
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

/** Compact live pill for the nav bar. */
export function EthPrice(): ReactNode {
  const { price, move } = useEthPrice();
  return (
    <span className={`eth-price ${move ?? ""} ${price === null ? "loading" : ""}`} role="status" aria-label={price === null ? "ETH price loading" : `ETH price ${usd(price)}`}>
      <i className="eth-price-dot" aria-hidden="true" />
      <small className="mono">ETH</small>
      <b className="mono">{price === null ? <span className="eth-price-skel" aria-hidden="true" /> : usd(price)}</b>
    </span>
  );
}

/** Large live ticker for the hero. */
export function EthTicker(): ReactNode {
  const { price, move } = useEthPrice();
  return (
    <div className={`eth-ticker glass ${move ?? ""}`} role="status" aria-label={price === null ? "ETH price loading" : `ETH price ${usd(price)}`}>
      <span className="eth-ticker-head">
        <i className="eth-price-dot" aria-hidden="true" />
        <span className="mono">ETH / USD</span>
        <em className="mono">Live on chain</em>
      </span>
      <b className="eth-ticker-price display">{price === null ? <span className="eth-price-skel lg" aria-hidden="true" /> : usd(price)}</b>
    </div>
  );
}
