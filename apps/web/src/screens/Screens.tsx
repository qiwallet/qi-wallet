import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { api, type LiveKind } from "../lib/api";
import { ago, fmtNum, fmtPct, money, shortAddr, shortHash } from "../lib/format";
import { reducedMotion } from "../lib/motion";
import { ALLOCATION, campaignStore, countdownParts, PHASE_LABEL, phaseOf, qiw, untilTarget } from "../lib/rewards";
import { market } from "../lib/state";
import { useStore } from "../lib/store";
import { usd } from "../lib/ethPrice";
import { OfficialToken } from "../app/OfficialToken";
import { ScoreChips } from "../app/parts";
import { ShieldPower, VerdictCard } from "../app/shieldParts";
import { QubitButton } from "../components/QubitButton";
import { Identicon } from "../native/Identicon";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { useNow } from "../native/hooks";
import { Chip, Empty, Glyph, Section, Segmented, TokenLogo, type Tone } from "../native/ui";
import type { ScreenId } from "./ids";
import { SHIELD_RESULT } from "./samples";
import "../native/native.css";
import "../app/app.css";
import "../app/rewards.css";
import "./mock.css";

/*
 * The app's own screens, drawn with its components and stylesheets and filled with sample data.
 * Nothing here may show a control, label or feature the app does not have.
 */

const noop = (): void => undefined;

const ACCOUNT = "0x9f4e1b7c20d85a63e4f7089bd1c62a5f3e80c21a";
const BALANCE_ETH = 0.25;
/** Shown until the hourly reading arrives. */
const ETH_USD = 1485.18;

function useEthUsd(): number {
  const { ethUsd } = useStore(market);
  useEffect(() => {
    if (market.get().ethUsd !== null) return;
    api.ethPrice().then((p) => { if (p.ethUsd !== null) market.set({ ethUsd: p.ethUsd }); }).catch(noop);
  }, []);
  return ethUsd ?? ETH_USD;
}

const ACTIONS: [string, ReactNode][] = [
  ["Transfer", Icon.quantum],
  ["Receive", Icon.receive],
  ["Swap", Icon.swap],
  ["Trade", Icon.trade],
];

function Rewards(): ReactNode {
  const { data } = useStore(campaignStore);
  const now = useNow(1000);
  const round = data?.round;
  if (!data || !round) return null;
  const phase = phaseOf(round, now);
  return (
    <section className="card rcard">
      <div className="rcard-head">
        <span className="card-icon">{Icon.podium}</span>
        <div>
          <b>Quantum Rewards</b>
          <small>Round {round.id} · <span className="mono">{qiw(round.pool)} {data.token}</span> pool</small>
        </div>
        <Chip tone={phase === "live" ? "accent" : "muted"}>{PHASE_LABEL[phase]}</Chip>
      </div>
      {phase !== "ended" && (
        <div className="rcard-clock">
          <span>{phase === "live" ? "Ends in" : "Starts in"}</span>
          <b className="mono">{countdownParts(untilTarget(round, phase, now)).map(([n, u]) => `${n}${u}`).join(" ")}</b>
        </div>
      )}
    </section>
  );
}

function Wallet(): ReactNode {
  const ethUsd = useEthUsd();
  const value = money(BALANCE_ETH, ethUsd, "USD");
  return (
    <Screen
      title="Wallet"
      top={
        <div className="w-top">
          <span className="w-id">
            <Identicon address={ACCOUNT} size={40} />
            <span className="w-addr mono">{shortAddr(ACCOUNT)}</span>
            <span className="w-copy">{Icon.copy}</span>
          </span>
          <span className="w-top-actions"><span className="icon-btn">{Icon.mind}</span></span>
        </div>
      }
    >
      <section className="balance-card">
        <i className="balance-lattice" />
        <div className="balance-head">
          <span className="balance-label">Total value</span>
          <span className="balance-tools">
            <span className="w-eth"><i className="live-dot" /><small>ETH</small><b className="mono">{usd(ethUsd)}</b></span>
            <span className="icon-btn sm">{Icon.eye}</span>
          </span>
        </div>
        <div className="balance-amount mono">{value}</div>
        <div className="balance-sub mono">{fmtNum(BALANCE_ETH, 5)} ETH</div>
        <ScoreChips scores={{ quantum: 70, drain: 0, approval: 0 }} onClick={noop} />
      </section>
      <div className="qactions">
        {ACTIONS.map(([label, icon]) => (
          <span key={label} className="qaction">
            <span className="qaction-orb">{icon}</span>
            <span className="qaction-label"><small>Quantum</small>{label}</span>
          </span>
        ))}
      </div>
      <Rewards />
      <Section title="Assets">
        <div className="list">
          <div className="asset">
            <span className="eth-logo">Ξ</span>
            <span className="asset-text"><b>ETH</b><small>Ether</small></span>
            <span className="asset-right"><b className="mono">{fmtNum(BALANCE_ETH, 5)}</b><small className="mono">{value}</small></span>
          </div>
        </div>
      </Section>
      <section className="card staking">
        <span className="card-icon">{Icon.stake}</span>
        <div>
          <div className="card-title"><b>Quantum Staking</b><Chip tone="muted">Coming soon</Chip></div>
          <p>Lock QIW to access Qi Wallet perks.</p>
          <span className="staking-pool"><b className="mono">{qiw(ALLOCATION.staking)} QIW</b> pool set aside</span>
        </div>
      </section>
    </Screen>
  );
}

const REQUEST = `{
  "to": "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  "data": "0x095ea7b3…ffffffffffffffff",
  "value": "0"
}`;

function Shield(): ReactNode {
  return (
    <Screen title="Quantum Shield" back={noop} backLabel="Settings">
      <ShieldPower on onChange={noop} />
      <details className="shield-reader" open>
        <summary>{Icon.chevron}Read a request</summary>
        <textarea className="mono shield-text" defaultValue={REQUEST} rows={5} readOnly />
        <span className="btn lg" data-scroll-to>{Icon.shield}Read request</span>
        <VerdictCard result={SHIELD_RESULT} />
      </details>
    </Screen>
  );
}

type Sample = { name: string; capUsd: number; change: number | null; age: string };

/** Sizes and ages as the list really shows them; names stay neutral so no project is featured. */
const TOP: Sample[] = [
  { name: "A", capUsd: 242_450_000, change: 1.8, age: "122d" },
  { name: "B", capUsd: 96_320_000, change: -0.6, age: "158d" },
  { name: "C", capUsd: 11_020_000, change: 3.1, age: "109d" },
  { name: "D", capUsd: 10_380_000, change: 0.4, age: "107d" },
];
const FRESH: Sample[] = [
  { name: "E", capUsd: 2751, change: null, age: "40s" },
  { name: "F", capUsd: 2533, change: null, age: "1m" },
  { name: "G", capUsd: 2509, change: null, age: "2m" },
  { name: "H", capUsd: 2798, change: null, age: "3m" },
  { name: "K", capUsd: 6732, change: null, age: "6m" },
];

const chg = (n: number | null): string => (n === null ? "-" : fmtPct(n));
const dir = (n: number | null): string => (n === null ? "" : n >= 0 ? "up" : "down");

function Trade(): ReactNode {
  const cap = (n: number): string => money(n, 1, "USD");
  return (
    <Screen title="Quantum Trade">
      <OfficialToken />
      <section className="topcap">
        <div className="topcap-head"><b>Top by market cap</b><span className="topcap-live"><i className="live-dot" />Live</span></div>
        <ol className="topcap-row">
          {TOP.map((t, i) => (
            <li key={t.name}>
              <span className="topcap-card">
                <span className="topcap-rank mono">{i + 1}</span>
                <TokenLogo src={null} symbol={t.name} size={36} />
                <span className="topcap-sym mono">{t.name}</span>
                <b className="topcap-cap mono">{cap(t.capUsd)}</b>
                <small className={`mono ${dir(t.change)}`}>{chg(t.change)}</small>
              </span>
            </li>
          ))}
        </ol>
      </section>
      <div className="trade-controls">
        <label className="search">{Icon.search}<input placeholder="Search name, symbol or address" readOnly /></label>
        <Segmented label="Sort" value="new" onChange={noop} options={[{ value: "new", label: "New" }, { value: "top", label: "Top" }, { value: "movers", label: "Movers" }]} />
      </div>
      <ul className="tokens">
        <li className="tokens-head"><span>Token</span><span>Market cap</span><span>1h</span></li>
        {FRESH.map((t) => (
          <li key={t.name}>
            <span className="tok">
              <TokenLogo src={null} symbol={t.name} />
              <span className="tok-name"><b>Token {t.name}</b><small><span className="mono">{t.name}</span> · {t.age}</small></span>
              <span className="tok-cap mono">{cap(t.capUsd)}</span>
              <span className={`tok-chg mono ${dir(t.change)}`}>{chg(t.change)}</span>
            </span>
          </li>
        ))}
      </ul>
    </Screen>
  );
}

const STEPS = ["Recipient", "Quantum key", "Sign", "Rehearsal", "Receipt"];
const MESSAGE_HASH = "0x09870528a401d83bbd29bf39570b853eca784130184f12725e4e37bf0f0f0a92";
const VERIFY_MS = "1.6";

function Transfer(): ReactNode {
  const [signed, setSigned] = useState(reducedMotion());
  useEffect(() => {
    if (signed) return;
    const id = window.setTimeout(() => setSigned(true), 1500);
    return () => window.clearTimeout(id);
  }, [signed]);
  return (
    <>
      <Screen title="Quantum Transfer">
        <section className="vault">
          <i className="vault-lattice" />
          <div className="vault-head">
            <Glyph tone="quantum" size={30} />
            <div><b className="display">Quantum Vault</b><small>Rehearsal mode</small></div>
            <Chip tone="accent">Rehearsal</Chip>
          </div>
          <div className="vault-stats">
            <div><small>Next key</small><b className="mono">#R1</b></div>
            <div><small>Device key</small><b>Ready</b></div>
            <div><small>Receipts</small><b className="mono">0</b></div>
          </div>
        </section>
        <div className="cta"><QubitButton icon={Icon.quantum}>New Quantum Transfer</QubitButton></div>
        <Section title="Quantum Receipts"><Empty icon={Icon.quantum} title="No transfers yet" /></Section>
      </Screen>
      <div className="sheet-host">
        <div className="sheet open">
          <span className="sheet-scrim" />
          <div className="sheet-panel">
            <div className="sheet-head"><i className="sheet-grab" /><h2 className="sheet-title display">New Quantum Transfer</h2></div>
            <div className="sheet-body">
              <div className="flow">
                <div className="flow-steps">
                  {STEPS.map((n, i) => <span key={n} className={i < 2 ? "done" : i === 2 ? "on" : ""}><i /><small>{n}</small></span>)}
                </div>
                <div className="stack">
                  <div className={`reveal ${signed ? "ok" : ""}`}>
                    {Array.from({ length: 256 }, (_, i) => <i key={i} style={{ ["--d" as string]: `${(i * 37) % 256}` }} />)}
                    <span className="reveal-seal"><Glyph tone="quantum" size={44} /></span>
                  </div>
                  <div className="sign-facts" style={{ visibility: signed ? "visible" : "hidden" }}>
                    <b className="t-ok">Signature verified on this device</b>
                    <span className="mono">256 secrets revealed · {VERIFY_MS} ms</span>
                    <span className="mono">Message {shortHash(MESSAGE_HASH)}</span>
                  </div>
                  <span className="btn lg" style={{ visibility: signed ? "visible" : "hidden" }}>Continue</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

const KIND: Record<LiveKind, { tone: Tone; label: string }> = {
  exposed: { tone: "attention", label: "Public key exposed" },
  "smart-account": { tone: "safe", label: "Smart account" },
  quantum: { tone: "quantum", label: "Moved to Quantum Vault" },
  deploy: { tone: "info", label: "New contract" },
};

/** One reading of the live feed on chain 4663, replayed. */
const FEED: [LiveKind, string][] = [
  ["exposed", "0x2f4b…6bED"], ["exposed", "0x4a27…32A3"], ["exposed", "0xb24F…76B8"], ["smart-account", "0x4337…7542"],
  ["exposed", "0x2668…4A8a"], ["exposed", "0x2E81…2fE1"], ["exposed", "0x95c8…1bc9"], ["exposed", "0x6b7D…A0Ee"],
  ["exposed", "0x936C…A25D"], ["exposed", "0xC95E…508f"], ["exposed", "0xB2FF…2d4D"], ["exposed", "0xF04a…13A1"],
];
const BLOCK = 141_306_755;
const SHOWN = 8;
const STEP_MS = 2600;

function Radar(): ReactNode {
  const [head, setHead] = useState(0);
  useEffect(() => {
    if (reducedMotion()) return;
    const id = window.setInterval(() => { if (!document.hidden) setHead((n) => n + 1); }, STEP_MS);
    return () => window.clearInterval(id);
  }, []);
  return (
    <Screen title="Quantum Radar">
      <div className="radar-search">
        <label className="search">{Icon.radar}<input className="mono" placeholder="Paste any address" readOnly /><span className="search-clear">{Icon.paste}</span></label>
        <div className="row-actions"><span className="btn">{Icon.radar}Check</span><span className="btn ghost">My address</span></div>
      </div>
      <section className="live">
        <div className="live-head"><span className="live-pill"><i />LIVE</span><b className="mono live-block">#{(BLOCK + head * 26).toLocaleString("en-US")}</b></div>
        <div className="live-stats">
          <div><b className="mono">{125 + head}</b><small>Signers seen</small></div>
          <div><b className="mono">2</b><small>Smart account ops</small></div>
          <div><b className="mono">{148 + head}</b><small>Transactions</small></div>
        </div>
        <div className="feed-wrap">
          <ul className={`feed ${head === 0 ? "" : head % 2 ? "shift-a" : "shift-b"}`} style={{ ["--n" as string]: 1 }}>
            {Array.from({ length: SHOWN }, (_, i) => {
              const at = head - i;
              const [kind, addr] = FEED[((at % FEED.length) + FEED.length) % FEED.length]!;
              return (
                <li key={at} className={i === 0 && head > 0 ? "fresh" : ""}>
                  <span className="feed-row">
                    <Glyph tone={KIND[kind].tone} size={22} />
                    <span className="feed-text"><b>{KIND[kind].label}</b><small className="mono">{addr}</small></span>
                    <span className="feed-time mono">{ago(0, 1000 + i * STEP_MS)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </section>
    </Screen>
  );
}

const VIEW: Record<ScreenId, { tab: number; render: () => ReactNode }> = {
  wallet: { tab: 0, render: () => <Wallet /> },
  trade: { tab: 1, render: () => <Trade /> },
  transfer: { tab: 2, render: () => <Transfer /> },
  radar: { tab: 3, render: () => <Radar /> },
  shield: { tab: 4, render: () => <Shield /> },
};

const TABS: [string, ReactNode][] = [
  ["Wallet", Icon.wallet],
  ["Trade", Icon.trade],
  ["Quantum", Icon.quantum],
  ["Radar", Icon.radar],
  ["Settings", Icon.settings],
];

/** Width of the app's own device frame; the whole screen is drawn at this size and scaled to the phone. */
const APP_WIDTH = 398;

export default function Screens({ active }: { active: ScreenId }): ReactNode {
  const root = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState<{ k: number; h: number } | null>(null);
  const [first] = useState(active);
  const [moved, setMoved] = useState(false);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = (): void => {
      const k = el.clientWidth / APP_WIDTH;
      if (k > 0) setFit({ k, h: el.clientHeight / k });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (active !== first) setMoved(true);
  }, [active, first]);

  // The Shield answer sits below the fold, so that screen is shown scrolled to it, as a reader would.
  useLayoutEffect(() => {
    const target = root.current?.querySelector<HTMLElement>("[data-scroll-to]");
    const body = target?.closest<HTMLElement>(".scr-body");
    if (!target || !body) return;
    let top = 0;
    for (let el: HTMLElement | null = target; el && body.contains(el) && el !== body; el = el.offsetParent as HTMLElement | null) top += el.offsetTop;
    body.scrollTop = top - 190;
  }, [active, fit]);

  const { tab, render } = VIEW[active];
  return (
    <div className="mock" ref={root} inert>
      {fit && (
        <div className="mock-canvas" style={{ width: APP_WIDTH, height: fit.h, transform: `scale(${fit.k})` }}>
          <div className="device-status"><span className="mono">9:41</span><span className="device-island" /><span className="device-icons"><i /><i /><i /></span></div>
          <div className="native in-device">
            <div className="native-viewport">
              <div key={active} className={`layer ${moved ? "in-tab-next" : ""}`}>{render()}</div>
            </div>
            <nav className="tabbar" style={{ ["--tab" as string]: tab }}>
              <span className="tabbar-pill" />
              {TABS.map(([label, icon], i) => (
                <button key={label} className={i === tab ? "on" : ""}><span className="tab-icon">{icon}</span><span className="tab-label">{label}</span></button>
              ))}
            </nav>
          </div>
        </div>
      )}
    </div>
  );
}
