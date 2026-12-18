import type { ReactNode } from "react";
import { formatUnits } from "viem";
import type { Finding, RadarChain, RadarResult, Severity } from "../lib/api";
import { copyText } from "../lib/feedback";
import { fmtCompact, fmtUnits, shortAddr } from "../lib/format";
import { navigate } from "../lib/router";
import { Icon } from "../native/icons";
import { Glyph, Section, type Tone } from "../native/ui";
import { describe, findingTitle, networkLabel } from "./codes";
import { radarScores, ScoreCards } from "./parts";
import type { Node } from "./RadarScope";

const RANK: Record<Severity, number> = { blocked: 0, attention: 1, safe: 2 };

/** Codes that say data is missing. They are not a risk, so they come last and in a neutral tone. */
const UNREAD = /(_unavailable|_partial)$/;
const unread = (f: Finding): boolean => UNREAD.test(f.code);
const toneOf = (f: Finding): Tone => (unread(f) ? "info" : f.severity);

function sorted(data: RadarResult): Finding[] {
  return [...data.findings].sort((a, b) => Number(unread(a)) - Number(unread(b)) || RANK[a.severity] - RANK[b.severity]);
}

function chainTone(c: RadarChain): Tone {
  if (!c.ok) return "info";
  const open = c.approvals.items.some((a) => !a.knownSpender && (a.amount === "unlimited" || a.amount === "all"));
  if ((c.delegate && !c.delegate.known) || open) return "blocked";
  return c.publicKeyExposed || c.delegate || c.approvals.items.length > 0 || c.poisoning.suspects.length > 0 ? "attention" : "safe";
}

export const networkNodes = (data: RadarResult): Node[] => data.chains.map((c, i) => ({ label: networkLabel(c.chainId, i), tone: chainTone(c) }));

/** The one thing to know, in words, with the address it is about. */
export function RadarVerdict({ data }: { data: RadarResult }): ReactNode {
  const top = sorted(data)[0];
  const tone = top ? toneOf(top) : "info";
  return (
    <div className={`radar-verdict s-${tone}`} role="status">
      <h2 className="display">{top ? findingTitle(top.code) : "Nothing could be read"}</h2>
      <button type="button" className="radar-who mono" onClick={() => void copyText(data.address, "Address copied")} aria-label={`Copy ${data.address}`}>
        {shortAddr(data.address)}{Icon.copy}
      </button>
    </div>
  );
}

const ACCOUNT_TYPE: Record<NonNullable<RadarChain["accountType"]>, string> = { eoa: "Wallet", contract: "Smart account", delegated: "Delegated" };

type Approval = RadarChain["approvals"]["items"][number];

/** Characters highlighted at each end of a look-alike pair, at least the four a matcher compares. */
const MIN_EDGE = 4;

function approvalsText(c: RadarChain): string {
  if (c.approvals.status === "unavailable") return "Not read";
  const n = c.approvals.items.length;
  return n > 0 ? String(n) : c.approvals.status === "partial" ? "None so far" : "None";
}

function lookAlikesText(c: RadarChain): string {
  if (c.poisoning.status === "unavailable") return "Not read";
  const n = c.poisoning.suspects.length;
  return n > 0 ? String(n) : c.poisoning.status === "partial" ? "None so far" : "None";
}

const compact = (n: number): string => (n >= 1e15 ? n.toExponential(2).replace("e+", "e") : fmtCompact(n));

/** A limited amount in whole tokens; without decimals, a compact count of base units. */
function approvalAmount(a: Approval): string {
  if (a.amount === "unlimited") return "Unlimited";
  if (a.amount === "all") return "All items";
  if (!/^[0-9]{1,78}$/.test(a.amount)) return "?";
  if (typeof a.decimals === "number") {
    const whole = Number(formatUnits(BigInt(a.amount), a.decimals));
    return whole >= 1e6 ? compact(whole) : fmtUnits(a.amount, a.decimals, 4);
  }
  return `${compact(Number(a.amount))} units`;
}

/** How many hex characters two addresses share at the start and at the end, case ignored. */
function sharedEdges(a: string, b: string): { start: number; end: number } {
  const x = a.slice(2).toLowerCase();
  const y = b.slice(2).toLowerCase();
  let start = 0;
  while (start < x.length && x[start] === y[start]) start += 1;
  let end = 0;
  while (end < x.length - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end += 1;
  return { start, end };
}

/** The full address with the look-alike ends highlighted; on the fake one the differing middle is marked. */
function EdgeAddress({ address, other, fake }: { address: string; other: string; fake?: boolean }): ReactNode {
  const body = address.slice(2);
  const shared = sharedEdges(address, other);
  const start = Math.max(shared.start, MIN_EDGE);
  const end = Math.max(shared.end, MIN_EDGE);
  return (
    <span className="mono" style={{ wordBreak: "break-all" }} aria-label={address}>
      <span className="muted">0x</span>
      <b>{body.slice(0, start)}</b>
      <span className={fake ? "t-bad" : "muted"}>{body.slice(start, body.length - end)}</span>
      <b>{body.slice(body.length - end)}</b>
    </span>
  );
}

/** What the closed row says about a network. */
function networkLine(c: RadarChain): string {
  if (!c.ok) return "Not read";
  if (c.delegate && !c.delegate.known) return "Unknown delegate";
  if (c.accountType === "contract") return "Smart account";
  return c.publicKeyExposed ? `Key exposed, ${fmtCompact(c.nonce ?? 0)} sent` : "Key hidden";
}

function Network({ chain: c, order }: { chain: RadarChain; order: number }): ReactNode {
  const tone = chainTone(c);
  const head = (
    <>
      <span className={`net-dot s-${tone}`} aria-hidden="true" />
      <b>{networkLabel(c.chainId, order)}</b>
      <span className="net-line">{networkLine(c)}</span>
    </>
  );
  if (!c.ok) return <div className="net down"><div className="net-head">{head}</div></div>;
  return (
    <details className="net" open={tone === "blocked"}>
      <summary className="net-head">{head}<span className="net-chev" aria-hidden="true">{Icon.chevron}</span></summary>
      <dl>
        <div><dt>Transactions sent</dt><dd className="mono">{c.nonce?.toLocaleString("en-US") ?? "-"}</dd></div>
        <div><dt>Account</dt><dd>{c.accountType ? ACCOUNT_TYPE[c.accountType] : "-"}</dd></div>
        <div><dt>Approvals</dt><dd>{approvalsText(c)}</dd></div>
        <div><dt>Look-alikes</dt><dd className={c.poisoning.suspects.length > 0 ? "t-bad" : ""}>{lookAlikesText(c)}</dd></div>
        {c.delegate && (
          <div><dt>Delegate</dt><dd className={`mono ${c.delegate.known ? "" : "t-bad"}`}>{shortAddr(c.delegate.address)}</dd></div>
        )}
      </dl>
      {c.approvals.items.length > 0 && (
        <ul className="approvals">
          {c.approvals.items.map((a) => (
            <li key={`${a.kind}${a.token}${a.spender}`}>
              <span className="mono">{a.symbol ?? shortAddr(a.token)}</span>
              <span className="mono muted">{shortAddr(a.spender)}</span>
              <b className={a.amount === "unlimited" || a.amount === "all" ? "t-bad" : ""}>{approvalAmount(a)}</b>
            </li>
          ))}
        </ul>
      )}
      {c.poisoning.suspects.length > 0 && (
        <ul className="approvals" aria-label="Look-alike addresses">
          {c.poisoning.suspects.map((s) => (
            <li key={s.address} style={{ gridTemplateColumns: "auto minmax(0, 1fr)" }}>
              <small className="muted">Look-alike</small>
              <EdgeAddress address={s.address} other={s.imitates} fake />
              <small className="muted">Real</small>
              <EdgeAddress address={s.imitates} other={s.address} />
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

/** `own`: the address is the connected account, so the fix is one tap away. */
export function RadarReport({ data, own }: { data: RadarResult; own: boolean }): ReactNode {
  return (
    <div className="stack radar-report">
      <ScoreCards scores={radarScores(data)} />
      <Section title="What we found">
        <ul className="finds">
          {sorted(data).map((f, i) => (
            <li key={`${f.code}${i}`} className={unread(f) ? "unread" : ""}>
              <Glyph tone={toneOf(f)} size={22} />
              <div>
                <b>{findingTitle(f.code)}</b>
                <p>{describe(f.code, f.params)}</p>
                {own && f.code === "quantum_key_exposed" && (
                  <button type="button" className="btn quiet sm" onClick={() => navigate("/app/upgrade")}>Quantum Upgrade{Icon.chevron}</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="By network">
        <div className="nets">
          {data.chains.map((c, i) => <Network key={c.chainId} chain={c} order={i} />)}
        </div>
      </Section>
    </div>
  );
}
