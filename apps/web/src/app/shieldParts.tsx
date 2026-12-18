import type { ReactNode } from "react";
import type { DecodeResult } from "@qi/core";
import { Icon } from "../native/icons";
import { Glyph, Switch, VERDICT_WORD } from "../native/ui";
import { describe } from "./codes";
import { CodeLine } from "./parts";

export function VerdictCard({ result }: { result: Pick<DecodeResult, "verdict" | "summary" | "reasons" | "nextStep"> }): ReactNode {
  const tone = result.verdict;
  return (
    <section className={`check v-${tone}`} aria-live="polite">
      <div className="check-head">
        <Glyph tone={tone} size={36} />
        <div>
          <b>Quantum Shield</b>
          <span className="check-word">{VERDICT_WORD[tone]}</span>
        </div>
      </div>
      <p className="summary">{describe(result.summary.code, result.summary.params)}</p>
      {result.reasons.length > 0 && tone !== "safe" && (
        <ul className="code-list">
          {result.reasons.map((r, i) => <CodeLine key={`${r.code}${i}`} code={r.code} params={r.params} tone={tone} />)}
        </ul>
      )}
      <div className="next-step">
        {Icon.chevron}
        <span>{describe(result.nextStep.code, result.nextStep.params)}</span>
      </div>
    </section>
  );
}

const COVERS: { name: string; on: string; off: string }[] = [
  { name: "Quantum Trade", on: "Buys that fail Quantum Check are stopped", off: "Quantum Check results are shown, buys go through" },
  { name: "Quantum Transfer", on: "Look-alike recipients wait for your confirmation", off: "Look-alike recipients are marked, not held" },
  { name: "Requests", on: "Every request is read in plain words", off: "Every request is read in plain words" },
];

export function ShieldPower({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }): ReactNode {
  return (
    <section className={`shield-power ${on ? "is-on" : "is-off"}`}>
      <div className="shield-power-head">
        <span className="shield-power-orb">{Icon.shield}</span>
        <div>
          <b>Quantum Shield</b>
          <span className="shield-power-word">{on ? "On" : "Off"}</span>
        </div>
        <Switch label="Quantum Shield" checked={on} onChange={onChange} />
      </div>
      <ul className="shield-power-list">
        {COVERS.map((c) => (
          <li key={c.name}>
            <Glyph tone={on ? "safe" : "info"} size={16} />
            <span><b>{c.name}</b>{on ? c.on : c.off}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
