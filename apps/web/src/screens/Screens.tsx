import type { ReactNode } from "react";
import "./screens.css";

export type ScreenId = "wallet" | "shield" | "trade" | "transfer" | "radar";

const ORDER: ScreenId[] = ["wallet", "shield", "trade", "transfer", "radar"];

type Verdict = "safe" | "attention" | "blocked" | "quantum";

function Shape({ kind }: { kind: Verdict }): ReactNode {
  return (
    <svg className={`sc-shape ${kind}`} viewBox="0 0 16 16" aria-hidden="true">
      {kind === "safe" && <circle cx="8" cy="8" r="6" />}
      {kind === "attention" && <path d="M8 2.2l6.2 11H1.8z" />}
      {kind === "blocked" && <path d="M5.5 1.8h5l3.7 3.7v5l-3.7 3.7h-5l-3.7-3.7v-5z" />}
      {kind === "quantum" && <path d="M8 1.6l5.6 3.2v6.4L8 14.4l-5.6-3.2V4.8z" />}
    </svg>
  );
}

const SendGlyph = (): ReactNode => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M9 12h11M15 6.5l5.5 5.5-5.5 5.5M2.5 8.5h4M1.5 12h4.5M2.5 15.5h4" />
  </svg>
);
const QrGlyph = (): ReactNode => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5zM14 18.5h1.5M18.5 14H20" />
  </svg>
);
const SwapGlyph = (): ReactNode => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 8.5h14l-3.5-3.5M20 15.5H6l3.5 3.5" />
  </svg>
);
const TradeGlyph = (): ReactNode => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M3.5 17l5-5.5 4 3.5 7.5-8.5M15 6.5h5v5" />
  </svg>
);

function WalletScreen(): ReactNode {
  return (
    <div className="sc-body">
      <div className="sc-top">
        <span className="sc-avatar" aria-hidden="true"><i /><i /><i /><i /></span>
        <span className="sc-address mono">0x9f4e <b>c21a</b></span>
        <span className="sc-live"><i />Shield on</span>
      </div>
      <div className="sc-total">
        <span className="sc-faint">Total balance</span>
        <b className="sc-amount">$2,481.20</b>
        <div className="sc-chips">
          <span><Shape kind="attention" />Quantum 80</span>
          <span><Shape kind="safe" />Drain 12</span>
          <span><Shape kind="safe" />Approvals 0</span>
        </div>
      </div>
      <div className="sc-actions-row">
        <span><i><SendGlyph /></i>Transfer</span>
        <span><i><QrGlyph /></i>Receive</span>
        <span><i><SwapGlyph /></i>Swap</span>
        <span><i><TradeGlyph /></i>Trade</span>
      </div>
      <div className="sc-asset">
        <span className="sc-eth" aria-hidden="true" />
        <div>
          <b>ETH</b>
          <span className="sc-faint">0.8421</span>
        </div>
        <b className="mono">$2,104.10</b>
      </div>
      <div className="sc-duo">
        <div className="sc-mini">
          <span className="sc-kicker">Staking</span>
          <b>Quantum Staking</b>
          <span className="sc-soon">Coming soon</span>
        </div>
        <div className="sc-mini accent">
          <span className="sc-kicker">Quantum Invite</span>
          <b>12 joined</b>
          <span className="sc-faint">Rank #4</span>
        </div>
      </div>
    </div>
  );
}

function ShieldScreen(): ReactNode {
  return (
    <div className="sc-body">
      <div className="sc-head">
        <span className="sc-kicker">Quantum Shield</span>
        <span className="sc-domain mono">swap-rewardz.app</span>
      </div>
      <div className="sc-card sc-danger">
        <div className="sc-badge bad"><Shape kind="blocked" />Blocked</div>
        <p className="sc-title">This lets <b className="mono">0x7a3f…91c2</b> move all of your stablecoin, now and later.</p>
        <ul className="sc-list">
          <li><Shape kind="blocked" />Unlimited approval</li>
          <li><Shape kind="blocked" />Spender is not verified</li>
          <li><Shape kind="attention" />Spender is new to you</li>
        </ul>
      </div>
      <div className="sc-next">
        <span className="sc-kicker">Next safe step</span>
        <p>Approve the exact amount you want to swap.</p>
      </div>
      <div className="sc-actions">
        <span className="sc-btn accent">Approve exact amount</span>
        <span className="sc-btn ghost">Reject</span>
      </div>
    </div>
  );
}

const TOKENS: { sym: string; name: string; cap: string; change: string; up: boolean; verdict: Verdict }[] = [
  { sym: "ORBT", name: "Orbit", cap: "41.2 ETH", change: "+18.4%", up: true, verdict: "safe" },
  { sym: "HLX", name: "Helix", cap: "22.7 ETH", change: "+6.1%", up: true, verdict: "safe" },
  { sym: "PLS", name: "Pulse", cap: "9.8 ETH", change: "-3.2%", up: false, verdict: "attention" },
  { sym: "VLT", name: "Volt", cap: "4.1 ETH", change: "+2.7%", up: true, verdict: "blocked" },
];

function TradeScreen(): ReactNode {
  return (
    <div className="sc-body">
      <div className="sc-head">
        <span className="sc-kicker">Quantum Trade</span>
        <span className="sc-domain">Launchpad tokens</span>
      </div>
      <div className="sc-seg"><span className="on">New</span><span>Top</span><span>Movers</span></div>
      <ul className="sc-tokens">
        {TOKENS.map((t, i) => (
          <li key={t.sym} style={{ ["--i" as string]: i }}>
            <span className={`sc-mono-coin c${i}`}>{t.sym[0]}</span>
            <div>
              <b>{t.name}</b>
              <span className="sc-faint">{t.cap}</span>
            </div>
            <span className={`sc-change ${t.up ? "up" : "down"}`}>{t.change}</span>
            <Shape kind={t.verdict} />
          </li>
        ))}
      </ul>
      <div className="sc-buy">
        <div className="sc-buy-row">
          <span>Buy Orbit</span>
          <b className="mono">0.01 ETH</b>
        </div>
        <span className="sc-hold"><i /><span>Hold to buy</span></span>
      </div>
    </div>
  );
}

const CELLS = Array.from({ length: 64 }, (_, i) => i);

function TransferScreen(): ReactNode {
  return (
    <div className="sc-body">
      <div className="sc-head">
        <span className="sc-kicker">Quantum Transfer</span>
        <span className="sc-domain">0.25 ETH</span>
      </div>
      <ol className="sc-steps" aria-hidden="true">
        <li className="done" /><li className="done" /><li className="on" /><li /><li />
      </ol>
      <div className="sc-sheet">
        <div className="sc-sheet-row">
          <span className="sc-faint">To</span>
          <b className="mono">0x41c2 77d0 … 9a0e</b>
        </div>
        <div className="sc-reveal">
          {CELLS.map((i) => <i key={i} style={{ animationDelay: `${((i * 37) % 64) * 0.035}s` }} />)}
        </div>
        <div className="sc-sheet-row">
          <span className="sc-faint">One-time key</span>
          <b className="mono">#7 <span className="sc-arrow">→</span> #8</b>
        </div>
        <div className="sc-verified"><Shape kind="quantum" />Signature verified on device</div>
      </div>
      <div className="sc-actions">
        <span className="sc-btn accent">Confirm in wallet</span>
      </div>
    </div>
  );
}

const FEED: { addr: string; label: string; kind: Verdict; t: string }[] = [
  { addr: "0x41c2…9a0e", label: "Public key exposed", kind: "attention", t: "1s" },
  { addr: "0x8d11…44f2", label: "Smart account", kind: "safe", t: "2s" },
  { addr: "0x22ab…7c19", label: "Moved to Quantum Vault", kind: "quantum", t: "4s" },
  { addr: "0xc0de…1b33", label: "Public key exposed", kind: "attention", t: "5s" },
  { addr: "0x5a90…e2d1", label: "Public key exposed", kind: "attention", t: "7s" },
  { addr: "0x71fe…0c4a", label: "Smart account", kind: "safe", t: "9s" },
];

function RadarScreen(): ReactNode {
  return (
    <div className="sc-body">
      <div className="sc-head">
        <span className="sc-kicker">Quantum Radar</span>
        <span className="sc-domain sc-live-head"><i />Live <span className="mono sc-faint">#133,684,365</span></span>
      </div>
      <div className="sc-stats">
        <div><b className="mono">1,284</b><span className="sc-faint">Signers seen</span></div>
        <div><b className="mono">316</b><span className="sc-faint">Smart accounts</span></div>
      </div>
      <div className="sc-feed">
        <ul>
          {[...FEED, ...FEED].map((f, i) => (
            <li key={i}>
              <Shape kind={f.kind} />
              <div>
                <b className="mono">{f.addr}</b>
                <span className="sc-faint">{f.label}</span>
              </div>
              <span className="sc-faint mono">{f.t}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function Screens({ active }: { active: ScreenId }): ReactNode {
  const idx = ORDER.indexOf(active);
  return (
    <div className="sc-stack">
      {ORDER.map((id, i) => (
        <div key={id} className={`sc-panel ${i === idx ? "on" : i < idx ? "past" : "next"}`} aria-hidden={i !== idx}>
          {id === "wallet" && <WalletScreen />}
          {id === "shield" && <ShieldScreen />}
          {id === "trade" && <TradeScreen />}
          {id === "transfer" && <TransferScreen />}
          {id === "radar" && <RadarScreen />}
        </div>
      ))}
    </div>
  );
}
