import { useRef, useState, type ReactNode } from "react";
import { api, type LiveEvent, type LiveFeed as Feed, type LiveKind } from "../lib/api";
import { ago, fmtCompact, shortAddr, toMs } from "../lib/format";
import { useNow, usePoll } from "../native/hooks";
import { Icon } from "../native/icons";
import { Identicon } from "../native/Identicon";
import { Skeleton, type Tone } from "../native/ui";

export const KIND: Record<LiveKind, { tone: Tone; label: string }> = {
  exposed: { tone: "attention", label: "Public key exposed" },
  "smart-account": { tone: "safe", label: "Smart account" },
  quantum: { tone: "quantum", label: "Moved to Quantum Vault" },
  deploy: { tone: "info", label: "New contract" },
};

const MAX = 14;

/** One line per address and kind; `times` counts how often it was seen since the screen opened. */
export type LiveRow = { id: string; kind: LiveKind; from: string; time: number; times: number; fresh: boolean };
export type LiveStats = Pick<Feed["stats"], "txSeen" | "uniqueSigners" | "smartAccountOps">;
type Tick = { block: number; at: number; rate: number };

export type Live = { rows: LiveRow[]; stats: LiveStats | null; tick: Tick | null; offline: boolean; batch: { id: number; n: number } };

function merge(prev: readonly LiveRow[], incoming: readonly LiveEvent[], fresh: boolean): { rows: LiveRow[]; added: number } {
  const next = new Map<string, LiveRow>();
  const before = new Map(prev.map((r) => [r.id, r]));
  for (const e of incoming) {
    const id = `${e.kind}:${e.from.toLowerCase()}`;
    const same = next.get(id);
    if (same) same.times += 1;
    else next.set(id, { id, kind: e.kind, from: e.from, time: e.time, times: (before.get(id)?.times ?? 0) + 1, fresh });
  }
  const rest = prev.filter((r) => !next.has(r.id)).map((r) => ({ ...r, fresh: false }));
  return { rows: [...next.values(), ...rest].slice(0, MAX), added: Math.min(next.size, MAX) };
}

/** The live index, polled while the Radar screen is open. */
export function useLive(): Live {
  const [live, setLive] = useState<Live>({ rows: [], stats: null, tick: null, offline: false, batch: { id: 0, n: 0 } });
  const seen = useRef(new Set<string>());

  usePoll(async () => {
    try {
      const feed = await api.live();
      const first = seen.current.size === 0;
      const incoming = feed.events.filter((e) => !seen.current.has(e.hash)).sort((a, b) => b.time - a.time || b.block - a.block);
      // The server repeats its latest events, so remembering this answer is enough for the next one.
      seen.current = new Set([...feed.events.map((e) => e.hash), ...[...seen.current].slice(0, 400)]);
      const at = Date.now();
      setLive((prev) => {
        const tick = !prev.tick
          ? { block: feed.block, at, rate: 0 }
          : feed.block === prev.tick.block
            ? prev.tick
            : { block: feed.block, at, rate: Math.min(0.05, Math.max(0, (feed.block - prev.tick.block) / Math.max(1, at - prev.tick.at))) };
        const base = { ...prev, stats: feed.stats, tick, offline: false };
        if (incoming.length === 0) return base;
        const { rows, added } = merge(prev.rows, incoming, !first);
        return { ...base, rows, batch: first ? prev.batch : { id: prev.batch.id + 1, n: added } };
      });
    } catch {
      setLive((prev) => ({ ...prev, offline: true }));
    }
  }, 10_000);

  return live;
}

export function BlockTicker({ block, at, rate }: Tick): ReactNode {
  const now = useNow(200);
  const high = useRef(0);
  high.current = Math.max(high.current, block + Math.floor((now - at) * rate));
  return <b className="mono live-block">#{high.current.toLocaleString("en-US")}</b>;
}

export function LivePill({ offline = false }: { offline?: boolean }): ReactNode {
  return <span className={`live-pill ${offline ? "off" : ""}`}><i aria-hidden="true" />{offline ? "OFFLINE" : "LIVE"}</span>;
}

export function LiveList({ rows, stats, batch, now, onPick }: { rows: readonly LiveRow[]; stats: LiveStats | null; batch: Live["batch"]; now: number; onPick: (address: string) => void }): ReactNode {
  return (
    <>
      <div className="feed-wrap">
        <ul className={`feed ${batch.id === 0 ? "" : batch.id % 2 ? "shift-a" : "shift-b"}`} style={{ ["--n" as string]: batch.n }}>
          {rows.length === 0 && Array.from({ length: 5 }, (_, i) => (
            <li key={i}><span className="feed-row"><Skeleton w={34} h={34} r={11} /><Skeleton w="60%" /></span></li>
          ))}
          {rows.map((r) => (
            <li key={r.id} className={r.fresh ? "fresh" : ""}>
              <button className={`feed-row s-${KIND[r.kind].tone}`} onClick={() => onPick(r.from)}>
                <span className="feed-id"><Identicon address={r.from} size={34} /><i aria-hidden="true" /></span>
                <span className="feed-text">
                  <b className="mono">{shortAddr(r.from)}</b>
                  <small>{KIND[r.kind].label}{r.times > 1 ? `, seen ${r.times} times` : ""}</small>
                </span>
                <span className="feed-time mono">{ago(toMs(r.time), now)}</span>
                <span className="feed-go" aria-hidden="true">{Icon.chevron}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="live-stats">
        <div><b className="mono">{stats ? fmtCompact(stats.uniqueSigners) : "-"}</b><small>Signers seen</small></div>
        <div><b className="mono">{stats ? fmtCompact(stats.smartAccountOps) : "-"}</b><small>Smart account ops</small></div>
        <div><b className="mono">{stats ? fmtCompact(stats.txSeen) : "-"}</b><small>Transactions</small></div>
      </div>
    </>
  );
}

export function LiveFeed({ live, onPick }: { live: Live; onPick: (address: string) => void }): ReactNode {
  const now = useNow(1000);
  return (
    <section className="live">
      <div className="live-head">
        <h2>Happening now</h2>
        <LivePill offline={live.offline} />
      </div>
      <LiveList {...live} now={now} onPick={onPick} />
    </section>
  );
}
