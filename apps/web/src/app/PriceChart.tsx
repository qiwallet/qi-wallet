import { useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { api, type Candle, type CandleTimeframe } from "../lib/api";
import { fmtPct, fmtPrice, toMs } from "../lib/format";
import { market, settings } from "../lib/state";
import { useStore } from "../lib/store";
import { usePoll } from "../native/hooks";
import { Skeleton } from "../native/ui";

const FRAMES: { value: CandleTimeframe; label: string }[] = [
  { value: "5m", label: "5m" },
  { value: "1h", label: "1H" },
  { value: "1d", label: "1D" },
];
/** Matches how long the api caches each timeframe. */
const POLL_MS: Record<CandleTimeframe, number> = { "5m": 5 * 60_000, "1h": 15 * 60_000, "1d": 60 * 60_000 };
const BUCKET_S: Record<CandleTimeframe, number> = { "5m": 300, "1h": 3_600, "1d": 86_400 };
const W = 320;
const H = 150;
const PAD = 0.12;

type Shape = { line: string; area: string; ref: number; xPct: (i: number) => number; yPct: (v: number) => number };

function build(candles: readonly Candle[]): Shape {
  const closes = candles.map((c) => c.c);
  let lo = Math.min(...closes, candles[0]!.o);
  let hi = Math.max(...closes, candles[0]!.o);
  if (hi === lo) {
    hi *= 1.01;
    lo *= 0.99;
  }
  const top = hi + (hi - lo) * PAD;
  const bottom = lo - (hi - lo) * PAD;
  const n = candles.length;
  const x = (i: number): number => (n === 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number): number => ((top - v) / (top - bottom)) * H;
  const points = n === 1 ? [[0, y(closes[0]!)], [W, y(closes[0]!)]] : closes.map((c, i) => [x(i), y(c)]);
  const line = points.map(([px, py], i) => `${i ? "L" : "M"}${px!.toFixed(2)} ${py!.toFixed(2)}`).join("");
  return { line, area: `${line}L${W} ${H}L0 ${H}Z`, ref: y(candles[0]!.o), xPct: (i) => (x(i) / W) * 100, yPct: (v) => (y(v) / H) * 100 };
}

function spanLabel(seconds: number): string {
  const hours = seconds / 3600;
  return hours < 48 ? `${Math.max(1, Math.round(hours))}h` : `${Math.round(hours / 24)}d`;
}

function timeLabel(t: number, tf: CandleTimeframe): string {
  const opts: Intl.DateTimeFormatOptions = tf === "1d" ? { month: "short", day: "numeric", year: "numeric" } : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };
  return new Date(toMs(t)).toLocaleString("en-US", opts);
}

export function PriceChart({ address }: { address: string }): ReactNode {
  const [tf, setTf] = useState<CandleTimeframe>("5m");
  const [data, setData] = useState<{ key: string; candles: Candle[] } | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const gradient = useId();
  const { ethUsd } = useStore(market);
  const { currency } = useStore(settings);
  const key = `${address}|${tf}`;
  const latest = useRef(key);
  latest.current = key;

  usePoll(async () => {
    const k = key;
    try {
      const res = await api.launchpadCandles(address, tf);
      if (k === latest.current) setData({ key: k, candles: res.candles });
    } catch {
      if (k === latest.current) setData((prev) => (prev?.key === k ? prev : { key: k, candles: [] }));
    }
  }, POLL_MS[tf], [key]);

  const candles = data?.key === key ? data.candles : null;
  const shape = useMemo(() => (candles && candles.length > 0 ? build(candles) : null), [candles]);
  const first = candles?.[0];
  const last = candles?.[candles.length - 1];
  const picked = hover !== null && candles ? candles[Math.min(hover, candles.length - 1)] : undefined;
  const change = first && last && first.o > 0 ? ((last.c - first.o) / first.o) * 100 : null;

  const scrub = (e: PointerEvent<HTMLDivElement>): void => {
    const el = plot.current;
    if (!el || !candles || candles.length === 0) return;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    setHover(Math.round(ratio * (candles.length - 1)));
  };
  const release = (): void => setHover(null);
  const pick = (next: CandleTimeframe): void => {
    setHover(null);
    setTf(next);
  };

  return (
    <section className="pchart" aria-label="Price chart">
      <div className="pchart-head">
        <div className="pchart-read">
          {picked ? (
            <>
              <b className="mono">{fmtPrice(picked.c, ethUsd, currency)}</b>
              <small className="mono">{timeLabel(picked.t, tf)}</small>
            </>
          ) : first && last ? (
            <>
              <span className="pchart-now">
                <b className="mono">{fmtPrice(last.c, ethUsd, currency)}</b>
                <em className={`mono ${change === null ? "" : change >= 0 ? "up" : "down"}`}>{change === null ? "-" : fmtPct(change)}</em>
              </span>
              <small className="mono">past {spanLabel(Math.max(last.t - first.t, 0) + BUCKET_S[tf])}</small>
            </>
          ) : candles ? (
            <small>No trades yet</small>
          ) : (
            <>
              <Skeleton w={64} h={15} />
              <Skeleton w={48} h={11} />
            </>
          )}
        </div>
        <div className="pchart-tf" role="group" aria-label="Timeframe">
          {FRAMES.map((f) => (
            <button key={f.value} type="button" className={`chip-btn ${tf === f.value ? "on" : ""}`} aria-pressed={tf === f.value} onClick={() => pick(f.value)}>
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {candles === null ? (
        <Skeleton h={H} r={14} />
      ) : !shape ? (
        <div className="pchart-plot pchart-flat" aria-hidden="true">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            <line x1={0} x2={W} y1={H / 2} y2={H / 2} className="pchart-ref" vectorEffect="non-scaling-stroke" />
          </svg>
        </div>
      ) : (
        <div
          ref={plot}
          key={key}
          className="pchart-plot"
          role="img"
          aria-label={last ? `Price ${fmtPrice(last.c, ethUsd, currency)}${change === null ? "" : `, ${fmtPct(change)}`}` : "Price"}
          onPointerDown={scrub}
          onPointerMove={scrub}
          onPointerLeave={release}
          onPointerCancel={release}
          onPointerUp={(e) => { if (e.pointerType !== "mouse") release(); }}
        >
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            <defs>
              <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.24" />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
              </linearGradient>
            </defs>
            <line x1={0} x2={W} y1={shape.ref} y2={shape.ref} className="pchart-ref" vectorEffect="non-scaling-stroke" />
            <path d={shape.area} fill={`url(#${gradient})`} />
            <path d={shape.line} className="pchart-line" vectorEffect="non-scaling-stroke" />
          </svg>
          {picked && hover !== null && (
            <>
              <i className="pchart-x" style={{ left: `${shape.xPct(Math.min(hover, candles.length - 1))}%` }} />
              <i className="pchart-dot" style={{ left: `${shape.xPct(Math.min(hover, candles.length - 1))}%`, top: `${shape.yPct(picked.c)}%` }} />
            </>
          )}
        </div>
      )}
    </section>
  );
}
