import { useState, type ReactNode } from "react";
import { addressGroups } from "../lib/format";
import { copyText } from "../lib/feedback";
import { Icon } from "./icons";

export type Tone = "safe" | "attention" | "blocked" | "quantum" | "info";

const SHAPES: Record<Tone, ReactNode> = {
  safe: <circle cx="12" cy="12" r="8" />,
  attention: <path d="M12 3.8l9 15.6H3z" />,
  blocked: <path d="M8.3 3.2h7.4l5.3 5.3v7.4l-5.3 5.3H8.3L3 15.9V8.5z" />,
  quantum: <path d="M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z" />,
  info: <path d="M12 3.5l8.5 8.5-8.5 8.5L3.5 12z" />,
};

const MARKS: Record<Tone, ReactNode> = {
  safe: <path d="M8.6 12.2l2.3 2.3 4.5-4.8" />,
  attention: <path d="M12 9.5v4.2M12 16.4v.1" />,
  blocked: <path d="M9.3 9.3l5.4 5.4M14.7 9.3l-5.4 5.4" />,
  quantum: <path d="M8.6 12.2l2.3 2.3 4.5-4.8" />,
  info: <path d="M12 10.8v4.4M12 8.4v.1" />,
};

export function Glyph({ tone, size = 22 }: { tone: Tone; size?: number }): ReactNode {
  return (
    <svg className={`glyph g-${tone}`} viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <g className="glyph-shape">{SHAPES[tone]}</g>
      <g className="glyph-mark">{MARKS[tone]}</g>
    </svg>
  );
}

export const VERDICT_WORD: Record<"safe" | "attention" | "blocked", string> = { safe: "Safe", attention: "Needs attention", blocked: "Blocked" };

export function Verdict({ tone, label }: { tone: "safe" | "attention" | "blocked"; label?: string }): ReactNode {
  return (
    <span className={`verdict v-${tone}`}>
      <Glyph tone={tone} size={18} />
      {label ?? VERDICT_WORD[tone]}
    </span>
  );
}

export function GroupedAddress({ address, compare, className }: { address: string; compare?: string | null; className?: string }): ReactNode {
  const groups = addressGroups(address);
  const other = compare ? addressGroups(compare) : null;
  return (
    <span className={`grouped mono ${className ?? ""}`} aria-label={address}>
      <span className="g-pre">0x</span>
      {groups.map((g, i) => {
        const edge = i === 0 || i === groups.length - 1;
        const differs = other !== null && other[i] !== g;
        return <span key={i} className={`g ${edge ? "edge" : ""} ${differs ? "differs" : ""}`}>{g}</span>;
      })}
    </span>
  );
}

export function CopyButton({ text, label = "Copy", done }: { text: string; label?: string; done?: string }): ReactNode {
  return (
    <button className="btn quiet sm" onClick={() => void copyText(text, done)}>
      {Icon.copy}
      {label}
    </button>
  );
}

const switchAttr = { switch: "" } as Record<string, string>;

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }): ReactNode {
  return (
    <label className={`switch ${disabled ? "off" : ""}`}>
      <input type="checkbox" role="switch" {...switchAttr} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span className="switch-track" aria-hidden="true"><i /></span>
    </label>
  );
}

export function Segmented<T extends string | number>({ options, value, onChange, label }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }): ReactNode {
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <div className="seg" role="radiogroup" aria-label={label} style={{ ["--n" as string]: options.length, ["--i" as string]: index }}>
      <span className="seg-pill" aria-hidden="true" />
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function TokenLogo({ src, fallback = null, symbol, size = 40 }: { src: string | null; fallback?: string | null; symbol: string; size?: number }): ReactNode {
  const [attempt, setAttempt] = useState(0);
  const sources = [src, fallback].filter((s): s is string => Boolean(s));
  const current = sources[attempt] ?? null;
  const mono = (symbol || "?").replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
  return (
    <span className="tlogo" style={{ width: size, height: size }}>
      {current ? (
        <img key={current} src={current} alt="" width={size} height={size} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setAttempt((n) => n + 1)} />
      ) : (
        <b style={{ fontSize: size * 0.36 }}>{mono}</b>
      )}
    </span>
  );
}

export function Skeleton({ w = "100%", h = 14, r = 8 }: { w?: number | string; h?: number; r?: number }): ReactNode {
  return <i className="skel" style={{ width: w, height: h, borderRadius: r }} aria-hidden="true" />;
}

export function Chip({ children, tone }: { children: ReactNode; tone?: "accent" | "warn" | "danger" | "muted" }): ReactNode {
  return <span className={`tag ${tone ?? ""}`}>{children}</span>;
}

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }): ReactNode {
  return (
    <section className="section">
      <div className="section-h">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Row({ icon, label, sub, value, onClick, chevron = true }: { icon?: ReactNode; label: ReactNode; sub?: ReactNode; value?: ReactNode; onClick?: () => void; chevron?: boolean }): ReactNode {
  const body = (
    <>
      {icon && <span className="row-icon">{icon}</span>}
      <span className="row-text">
        <span className="row-label">{label}</span>
        {sub && <span className="row-sub">{sub}</span>}
      </span>
      {value !== undefined && <span className="row-value">{value}</span>}
      {onClick && chevron && <span className="row-chev">{Icon.chevron}</span>}
    </>
  );
  return onClick ? <button className="row" onClick={onClick}>{body}</button> : <div className="row">{body}</div>;
}

export function Empty({ icon, title, action }: { icon: ReactNode; title: string; action?: ReactNode }): ReactNode {
  return (
    <div className="empty">
      <span className="empty-icon">{icon}</span>
      <p>{title}</p>
      {action}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }): ReactNode {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint}
    </label>
  );
}

export function Spinner(): ReactNode {
  return <span className="spinner" role="status" aria-label="Loading" />;
}
