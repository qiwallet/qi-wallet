import { useState, type ReactNode } from "react";
import type { TokenResult } from "../lib/api";
import { ago } from "../lib/format";
import { Icon } from "../native/icons";
import { Glyph, Skeleton, Spinner, VERDICT_WORD } from "../native/ui";
import { CodeLine, checkTone, tokenVerdict } from "./parts";

const ORIGIN: Record<NonNullable<TokenResult["origin"]>, string> = {
  launchpad: "Launchpad token",
  manual: "Manual deploy",
  main_asset: "Main asset",
  unknown: "",
};

function headline(r: TokenResult): string {
  const total = r.checks.filter((c) => c.status !== "skipped").length;
  const failed = r.checks.filter((c) => c.status === "fail").length;
  const review = r.checks.filter((c) => c.status === "warn").length;
  const missing = r.checks.filter((c) => c.status === "unavailable").length;
  const count = (() => {
    if (failed > 0) return `${failed} of ${total} checks failed`;
    if (review > 0) return `${review} of ${total} checks to review`;
    if (missing > 0) return `${missing} of ${total} checks could not run`;
    return `Passed ${total} of ${total} checks`;
  })();
  const origin = r.origin ? ORIGIN[r.origin] : "";
  return origin ? `${origin} · ${count}` : count;
}

type Props = { result: TokenResult | null; error: string; scanning?: boolean; onRescan?: () => void };

function Rescan({ scanning, onRescan }: { scanning: boolean; onRescan: () => void }): ReactNode {
  return (
    <button className="chip-btn check-rescan" onClick={onRescan} disabled={scanning} aria-busy={scanning}>
      {scanning ? <Spinner /> : Icon.refresh}
      {scanning ? "Scanning" : "Scan again"}
    </button>
  );
}

export function CheckCard({ result, error, scanning = false, onRescan }: Props): ReactNode {
  const [all, setAll] = useState(false);
  if (error) {
    return (
      <section className="check v-info">
        <div className="check-head"><Glyph tone="info" size={36} /><div><b>Quantum Check</b><small>{error}</small></div></div>
        {onRescan && <div className="check-foot"><span /><Rescan scanning={scanning} onRescan={onRescan} /></div>}
      </section>
    );
  }
  if (!result) {
    return (
      <section className="check">
        <div className="check-head"><Skeleton w={36} h={36} r={18} /><div><b>Quantum Check</b><Skeleton w={140} h={12} /></div></div>
      </section>
    );
  }
  const verdict = tokenVerdict(result);
  const rank = { fail: 0, warn: 1, unavailable: 2 } as const;
  const issues = result.checks
    .filter((c): c is typeof c & { status: keyof typeof rank } => c.status in rank)
    .sort((a, b) => rank[a.status] - rank[b.status]);
  const passed = result.checks.filter((c) => c.status === "pass");
  return (
    <section className={`check v-${verdict}`}>
      <div className="check-head">
        <Glyph tone={verdict} size={36} />
        <div>
          <b>Quantum Check</b>
          <span className="check-word">{VERDICT_WORD[verdict]}</span>
          <small>{headline(result)}</small>
        </div>
      </div>
      {issues.length > 0 && (
        <ul className="code-list">
          {issues.slice(0, 3).map((c) => <CodeLine key={c.id} code={c.code} params={c.params} tone={checkTone(c.status)} />)}
        </ul>
      )}
      {(passed.length > 0 || issues.length > 3) && (
        <>
          {all && (
            <ul className="code-list">
              {issues.slice(3).map((c) => <CodeLine key={c.id} code={c.code} params={c.params} tone={checkTone(c.status)} />)}
              {passed.map((c) => <CodeLine key={c.id} code={c.code} params={c.params} tone="safe" />)}
            </ul>
          )}
          <button className="link-btn" onClick={() => setAll((v) => !v)} aria-expanded={all}>
            {all ? "Hide checks" : `Show all ${issues.length + passed.length} checks`}
          </button>
        </>
      )}
      <div className="check-foot">
        <span className="check-rules mono">
          Rules {result.ruleVersion}
          {result.checkedAt && ` · scanned ${ago(Date.parse(result.checkedAt))} ago`}
        </span>
        {onRescan && <Rescan scanning={scanning} onRescan={onRescan} />}
      </div>
    </section>
  );
}
