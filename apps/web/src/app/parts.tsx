import type { ReactNode } from "react";
import type { Params, RadarResult, TokenResult } from "../lib/api";
import { Glyph, type Tone } from "../native/ui";
import { describe } from "./codes";

export function CodeLine({ code, params, tone }: { code: string; params?: Params; tone: Tone }): ReactNode {
  return (
    <li className="code-line">
      <Glyph tone={tone} size={18} />
      <span>{describe(code, params)}</span>
    </li>
  );
}

export type Scores = { quantum: number | null; drain: number | null; approval: number | null };

const WATCH = 33;
const HIGH = 66;

/**
 * What a score may claim. A high one stands on what was found; a low one needs every network read,
 * so missing data shows as null and never as a good result.
 */
export function radarScores(r: RadarResult): Scores {
  const all = (pick: (c: RadarResult["chains"][number]) => boolean): boolean => r.chains.length > 0 && r.chains.every(pick);
  const known = (value: number, complete: boolean): number | null => (complete || value >= WATCH ? value : null);
  const accounts = all((c) => c.ok);
  const approvals = accounts && all((c) => c.approvals.status === "ok");
  return {
    quantum: known(r.scores.quantum, accounts),
    drain: known(r.scores.drain, approvals && all((c) => c.poisoning.status === "ok")),
    approval: known(r.scores.approval, approvals),
  };
}

const scoreTone = (v: number | null): Tone => (v === null ? "info" : v >= HIGH ? "blocked" : v >= WATCH ? "attention" : "safe");
export const scoreWord = (v: number | null): string => (v === null ? "Not read" : v >= HIGH ? "High" : v >= WATCH ? "Watch" : "Low");

const LABELS: [keyof Scores, string][] = [["quantum", "Quantum"], ["drain", "Drain"], ["approval", "Approval"]];

export function ScoreChips({ scores, onClick }: { scores: Scores | null; onClick?: () => void }): ReactNode {
  return (
    <button className="score-chips" onClick={onClick} disabled={!onClick} aria-label="Open Quantum Radar">
      {LABELS.map(([k, label]) => {
        const v = scores ? scores[k] : undefined;
        return (
          <span key={k} className={`score-chip s-${v === undefined ? "load" : scoreTone(v)}`}>
            <i aria-hidden="true" />
            {label}
            <b className="mono">{v === undefined ? "" : v ?? "-"}</b>
          </span>
        );
      })}
    </button>
  );
}

export function ScoreCards({ scores }: { scores: Scores }): ReactNode {
  return (
    <div className="score-cards">
      {LABELS.map(([k, label]) => {
        const v = scores[k];
        return (
          <div key={k} className={`score-card s-${scoreTone(v)} ${v === null ? "unread" : ""}`}>
            <span className="score-name">{label}</span>
            <b className="score-num mono">{v ?? "-"}</b>
            <span className="score-bar" style={{ ["--v" as string]: v ?? 0 }} aria-hidden="true"><i /></span>
            <span className="score-word">{scoreWord(v)}</span>
          </div>
        );
      })}
    </div>
  );
}

export type CheckVerdict = "safe" | "attention" | "blocked";

/** What Quantum Shield acts on: the raw Risk Engine verdict, or that the check could not finish. */
export type CheckState = "pending" | "pass" | "reject" | "error";

/** Fails closed: an error is never a pass, and anything but an explicit PASS is a reject. */
export function checkState(result: TokenResult | null, error: string): CheckState {
  if (error) return "error";
  if (!result) return "pending";
  return result.verdict === "PASS" ? "pass" : "reject";
}

/** Display tone only. Blocking decisions use checkState, never this. */
export function tokenVerdict(r: TokenResult): CheckVerdict {
  if (r.verdict === "PASS") return r.checks.some((c) => c.status !== "pass" && c.status !== "skipped") ? "attention" : "safe";
  return r.checks.some((c) => c.status === "fail") ? "blocked" : "attention";
}

export const checkTone = (s: TokenResult["checks"][number]["status"]): Tone =>
  s === "pass" ? "safe" : s === "fail" ? "blocked" : s === "warn" || s === "unavailable" ? "attention" : "info";
