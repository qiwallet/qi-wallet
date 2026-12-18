import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type LiveEvent, type LiveFeed as Feed, type LiveKind } from "../lib/api";
import { ago, fmtCompact, shortAddr, toMs } from "../lib/format";
import { useNow, usePoll } from "../native/hooks";
import { Glyph, Skeleton, type Tone } from "../native/ui";

const KIND: Record<LiveKind, { tone: Tone; label: string }> = {
  exposed: { tone: "attention", label: "Public key exposed" },
  "smart-account": { tone: "safe", label: "Smart account" },
  quantum: { tone: "quantum", label: "Moved to Quantum Vault" },
  deploy: { tone: "info", label: "New contract" },
};

const MAX = 14;

type Row = LiveEvent & { fresh: boolean };

function BlockTicker({ block, at, rate }: { block: number; at: number; rate: number }): ReactNode {
  const now = useNow(200);
  const high = useRef(0);
  high.current = Math.max(high.current, block + Math.floor((now - at) * rate));
  return <b className="mono live-block">#{high.current.toLocaleString("en-US")}</b>;
}

export function LiveFeed({ onPick }: { onPick: (address: string) => void }): ReactNode {
  const [rows, setRows] = useState<Row[]>([]);
  const [stats, setStats] = useState<Feed["stats"] | null>(null);
  const [tick, setTick] = useState<{ block: number; at: number; rate: number } | null>(null);
  const [offline, setOffline] = useState(false);
  const [batch, setBatch] = useState({ id: 0, n: 0 });
  const seen = useRef(new Set<string>());
  const first = useRef(true);
  const now = useNow(1000);

  usePoll(async () => {
    try {
      const feed = await api.live();
      setOffline(false);
      setStats(feed.stats);
      setTick((prev) => {
        const at = Date.now();
        if (!prev) return { block: feed.block, at, rate: 0 };
        if (feed.block === prev.block) return prev;
        return { block: feed.block, at, rate: Math.min(0.05, Math.max(0, (feed.block - prev.block) / Math.max(1, at - prev.at))) };
      });
      const incoming = feed.events.filter((e) => !seen.current.has(e.hash)).sort((a, b) => b.time - a.time || b.block - a.block);
      if (incoming.length === 0) return;
      incoming.forEach((e) => seen.current.add(e.hash));
      const fresh = !first.current;
      first.current = false;
      setRows((prev) => [...incoming.map((e) => ({ ...e, fresh })), ...prev.map((r) => ({ ...r, fresh: false }))].slice(0, MAX));
      if (fresh) setBatch((b) => ({ id: b.id + 1, n: Math.min(incoming.length, MAX) }));
    } catch {
      setOffline(true);
    }
  }, 10_000);

  useEffect(() => {
    if (seen.current.size > 400) seen.current = new Set(rows.map((r) => r.hash));
  }, [rows]);

  return (
    <section className="live">
      <div className="live-head">
        <span className={`live-pill ${offline ? "off" : ""}`}><i aria-hidden="true" />LIVE</span>
        {tick ? <BlockTicker {...tick} /> : <Skeleton w={90} h={16} />}
      </div>
      <div className="live-stats">
        <div><b className="mono">{stats ? fmtCompact(stats.uniqueSigners) : "-"}</b><small>Signers seen</small></div>
        <div><b className="mono">{stats ? fmtCompact(stats.smartAccountOps) : "-"}</b><small>Smart account ops</small></div>
        <div><b className="mono">{stats ? fmtCompact(stats.txSeen) : "-"}</b><small>Transactions</small></div>
      </div>
      <div className="feed-wrap">
        <ul className={`feed ${batch.id === 0 ? "" : batch.id % 2 ? "shift-a" : "shift-b"}`} style={{ ["--n" as string]: batch.n }}>
          {rows.length === 0 && Array.from({ length: 5 }, (_, i) => (
            <li key={i}><span className="feed-row"><Skeleton w={22} h={22} r={11} /><Skeleton w="60%" /></span></li>
          ))}
          {rows.map((r) => (
            <li key={r.hash} className={r.fresh ? "fresh" : ""}>
              <button className="feed-row" onClick={() => onPick(r.from)}>
                <Glyph tone={KIND[r.kind].tone} size={22} />
                <span className="feed-text">
                  <b>{KIND[r.kind].label}</b>
                  <small className="mono">{shortAddr(r.from)}</small>
                </span>
                <span className="feed-time mono">{ago(toMs(r.time), now)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
