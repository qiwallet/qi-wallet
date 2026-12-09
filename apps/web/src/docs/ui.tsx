import { useState, type MouseEvent, type ReactNode } from "react";
import { navigate } from "../lib/router";

export function Code({ children, label }: { children: string; label?: string }): ReactNode {
  const [copied, setCopied] = useState<"" | "done" | "failed">("");
  // The docs pages mount no toast area, so the outcome shows on the button itself.
  const copy = async (): Promise<void> => {
    let outcome: "done" | "failed" = "failed";
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(children);
        outcome = "done";
      }
    } catch {
      outcome = "failed";
    }
    setCopied(outcome);
    window.setTimeout(() => setCopied(""), 1400);
  };
  return (
    <figure className="doc-code">
      <figcaption>
        <span className="mono">{label ?? "code"}</span>
        <button onClick={() => void copy()}>{copied === "done" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy"}</button>
      </figcaption>
      <pre><code>{children}</code></pre>
    </figure>
  );
}

export function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }): ReactNode {
  return (
    <div className="doc-table">
      <table>
        <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function KeyIdea({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return (
    <aside className="doc-idea">
      <span className="doc-idea-mark" aria-hidden="true">
        <svg viewBox="0 0 16 16"><path d="M8 1.6l5.6 3.2v6.4L8 14.4l-5.6-3.2V4.8z" /></svg>
      </span>
      <div>
        <b>{title}</b>
        <div>{children}</div>
      </div>
    </aside>
  );
}

export function Steps({ items }: { items: [string, ReactNode][] }): ReactNode {
  return (
    <ol className="doc-steps">
      {items.map(([t, b], i) => (
        <li key={t}>
          <span className="doc-step-n mono">{String(i + 1).padStart(2, "0")}</span>
          <div>
            <b>{t}</b>
            {typeof b === "string" ? <p>{b}</p> : b}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function Cards({ items }: { items: [string, string][] }): ReactNode {
  return (
    <div className="doc-cards">
      {items.map(([t, b]) => (
        <div className="doc-card" key={t}>
          <b>{t}</b>
          <p>{b}</p>
        </div>
      ))}
    </div>
  );
}

export function Flow({ nodes }: { nodes: { t: string; s?: string; accent?: boolean }[] }): ReactNode {
  return (
    <div className="doc-flow" role="img" aria-label={nodes.map((n) => n.t).join(", then ")}>
      {nodes.map((n, i) => (
        <div className="doc-flow-item" key={n.t}>
          <div className={`doc-flow-node ${n.accent ? "accent" : ""}`}>
            <b>{n.t}</b>
            {n.s && <span>{n.s}</span>}
          </div>
          {i < nodes.length - 1 && <span className="doc-flow-arrow" aria-hidden="true" />}
        </div>
      ))}
    </div>
  );
}

const PAIRS = [1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0];

export function LamportFigure(): ReactNode {
  return (
    <figure className="doc-figure" aria-label="Twelve secret pairs; for each digest bit one secret is revealed and the other half is sent as its public hash">
      <div className="lf-row lf-bits">
        <span className="lf-label mono">digest bits</span>
        {PAIRS.map((b, i) => <span key={i} className="mono">{b}</span>)}
      </div>
      <div className="lf-row">
        <span className="lf-label mono">sk[i][0]</span>
        {PAIRS.map((b, i) => <i key={i} className={b === 0 ? "on" : ""} />)}
      </div>
      <div className="lf-row">
        <span className="lf-label mono">sk[i][1]</span>
        {PAIRS.map((b, i) => <i key={i} className={b === 1 ? "on" : ""} />)}
      </div>
      <figcaption>
        <span><i className="on" />revealed secret</span>
        <span><i />sent as its public hash</span>
      </figcaption>
    </figure>
  );
}

export function DocLink({ to, children }: { to: string; children: ReactNode }): ReactNode {
  const href = to.startsWith("/") ? to : `/docs/${to}`;
  const go = (e: MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault();
    navigate(href);
  };
  return <a className="doc-link" href={href} onClick={go}>{children}</a>;
}

export function Tiles({ items }: { items: [string, string, string][] }): ReactNode {
  return (
    <div className="doc-tiles">
      {items.map(([to, t, b]) => (
        <DocLink key={to} to={to}>
          <b>{t}</b>
          <span>{b}</span>
          <i aria-hidden="true">→</i>
        </DocLink>
      ))}
    </div>
  );
}

const STATES: [string, string, string][] = [
  ["safe", "Safe", "Matches your rules. Review and sign."],
  ["attention", "Needs attention", "Allowed, with something worth a second look."],
  ["blocked", "Blocked", "Refused, with the reason and a next safe step."],
];

export function States(): ReactNode {
  return (
    <div className="doc-states">
      {STATES.map(([k, t, b]) => (
        <div className={`doc-state ${k}`} key={k}>
          <span className="doc-state-shape" aria-hidden="true" />
          <b>{t}</b>
          <p>{b}</p>
        </div>
      ))}
    </div>
  );
}

export function Layers({ rows }: { rows: [string, string, string][] }): ReactNode {
  return (
    <div className="doc-layers">
      {rows.map(([tag, t, b], i) => (
        <div className="doc-layer" key={t} style={{ ["--i" as string]: i }}>
          <span className="mono">{tag}</span>
          <b>{t}</b>
          <p>{b}</p>
        </div>
      ))}
    </div>
  );
}
