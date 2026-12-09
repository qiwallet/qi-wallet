import type { ReactNode } from "react";
import { formatUnits } from "viem";
import type { RadarChain, RadarResult, Severity } from "../lib/api";
import { fmtCompact, fmtUnits, shortAddr } from "../lib/format";
import { GroupedAddress, Section } from "../native/ui";
import { networkLabel } from "./codes";
import { CodeLine, radarScores, ScoreCards } from "./parts";

const RANK: Record<Severity, number> = { blocked: 0, attention: 1, safe: 2 };

const ACCOUNT_TYPE: Record<NonNullable<RadarChain["accountType"]>, string> = { eoa: "Wallet", contract: "Smart account", delegated: "Delegated" };

type Approval = RadarChain["approvals"]["items"][number];

/** Characters highlighted at each end of a look-alike pair, at least the four a matcher compares. */
const MIN_EDGE = 4;

function approvalsText(c: RadarChain): string {
  if (c.approvals.status === "unavailable") return "?";
  const n = c.approvals.items.length;
  return n === 0 ? "None" : String(n);
}

function lookAlikesText(c: RadarChain): string {
  if (c.poisoning.status === "unavailable") return "?";
  const n = c.poisoning.suspects.length;
  return n === 0 ? "None" : String(n);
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

export function RadarReport({ data }: { data: RadarResult }): ReactNode {
  const findings = [...data.findings].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  return (
    <div className="stack">
      <div className="radar-addr">
        <GroupedAddress address={data.address} />
      </div>
      <ScoreCards scores={radarScores(data)} />
      <Section title="Findings">
        <ul className="code-list">
          {findings.map((f, i) => <CodeLine key={`${f.code}${i}`} code={f.code} params={f.params} tone={f.severity} />)}
        </ul>
      </Section>
      <Section title="Networks">
        <div className="nets">
          {data.chains.map((c, i) => (
            <div key={c.chainId} className={`net ${c.ok ? "" : "down"}`}>
              <b>{networkLabel(c.chainId, i)}</b>
              <dl>
                <div><dt>Nonce</dt><dd className="mono">{c.nonce ?? "?"}</dd></div>
                <div><dt>Public key</dt><dd className={c.publicKeyExposed ? "t-warn" : ""}>{c.publicKeyExposed === null ? "?" : c.publicKeyExposed ? "Exposed" : "Hidden"}</dd></div>
                <div><dt>Account</dt><dd>{c.accountType ? ACCOUNT_TYPE[c.accountType] : "?"}</dd></div>
                <div><dt>Approvals</dt><dd className="mono">{approvalsText(c)}</dd></div>
                <div><dt>Look-alikes</dt><dd className={`mono ${c.poisoning.suspects.length > 0 ? "t-bad" : ""}`}>{lookAlikesText(c)}</dd></div>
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
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
