import { useEffect, useState, type ReactNode } from "react";
import type { DecodeResult, RequestKind } from "@qi/core";
import { accountStore, addressBook } from "../lib/state";
import { useStore } from "../lib/store";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Glyph, Segmented, Switch, VERDICT_WORD } from "../native/ui";
import { describe } from "./codes";
import { CodeLine } from "./parts";
import { evaluate, shieldDraft, shieldOn, type Mode } from "./shield";

type Props = { back: () => void; backLabel: string };

const KINDS: { value: RequestKind; label: string }[] = [
  { value: "transaction", label: "Transaction" },
  { value: "typedData", label: "Typed data" },
  { value: "personalSign", label: "Message" },
  { value: "authorization", label: "Delegation" },
];

const MAX = "f".repeat(64);
const SPENDER = "7a3f0000000000000000000000000000000091c2";
const TOKEN = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";

const EXAMPLES: { label: string; kind: RequestKind; text: string }[] = [
  {
    label: "Unlimited approval",
    kind: "transaction",
    text: JSON.stringify({ to: TOKEN, data: `0x095ea7b3000000000000000000000000${SPENDER}${MAX}`, value: "0" }, null, 2),
  },
  {
    label: "Signed allowance",
    kind: "typedData",
    text: JSON.stringify({
      domain: { name: "Allowance", chainId: 4663, verifyingContract: "0x000000000022D473030F116dDEE9F6B43aC78BA3" },
      primaryType: "PermitSingle",
      types: {
        PermitSingle: [{ name: "details", type: "PermitDetails" }, { name: "spender", type: "address" }, { name: "sigDeadline", type: "uint256" }],
        PermitDetails: [{ name: "token", type: "address" }, { name: "amount", type: "uint160" }, { name: "expiration", type: "uint48" }, { name: "nonce", type: "uint48" }],
      },
      message: { details: { token: TOKEN, amount: "1461501637330902918203684832716283019655932542975", expiration: "1798761600", nonce: "0" }, spender: `0x${SPENDER}`, sigDeadline: "1798761600" },
    }, null, 2),
  },
  { label: "Blind message", kind: "personalSign", text: JSON.stringify("0x3b9aca00f2a1c77e09d5e1a4b6c8d0e2f4a6b8c0d2e4f6a8b0c2d4e6f8a0b2c4") },
  { label: "Delegation", kind: "authorization", text: JSON.stringify({ address: `0x${SPENDER}`, chainId: 4663, nonce: 0 }, null, 2) },
];

function VerdictCard({ result }: { result: DecodeResult }): ReactNode {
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

export function ShieldToggle(): ReactNode {
  const on = useStore(shieldOn);
  return (
    <section className={`shield-power ${on ? "is-on" : "is-off"}`}>
      <div className="shield-power-head">
        <span className="shield-power-orb">{Icon.shield}</span>
        <div>
          <b>Quantum Shield</b>
          <span className="shield-power-word">{on ? "On" : "Off"}</span>
        </div>
        <Switch label="Quantum Shield" checked={on} onChange={(v) => shieldOn.set(v)} />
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

export function ShieldScreen({ back, backLabel }: Props): ReactNode {
  const account = useStore(accountStore);
  useStore(addressBook);
  const [kind, setKind] = useState<RequestKind>(EXAMPLES[0]!.kind);
  const [mode, setMode] = useState<Mode>("strict");
  const [text, setText] = useState(EXAMPLES[0]!.text);
  const [result, setResult] = useState<DecodeResult | null>(null);
  const [error, setError] = useState("");
  const [readerOpen, setReaderOpen] = useState(false);

  useEffect(() => {
    const draft = shieldDraft.get();
    if (!draft) return;
    shieldDraft.set(null);
    setReaderOpen(true);
    setKind(draft.kind);
    setText(draft.text);
    run(draft.kind, draft.text, mode);
  }, []);

  function run(k: RequestKind, body: string, m: Mode): void {
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      if (k !== "personalSign") {
        setError("Not valid JSON");
        setResult(null);
        return;
      }
      payload = body;
    }
    setError("");
    setResult(evaluate(k, payload, m, account));
  }

  return (
    <Screen title="Quantum Shield" back={back} backLabel={backLabel}>
      <ShieldToggle />
      <details className="shield-reader" open={readerOpen} onToggle={(e) => setReaderOpen(e.currentTarget.open)}>
        <summary>{Icon.chevron}Read a request</summary>
        <div className="chips" role="radiogroup" aria-label="Request type">
          {KINDS.map((k) => (
            <button key={k.value} role="radio" aria-checked={kind === k.value} className={`chip-btn ${kind === k.value ? "on" : ""}`} onClick={() => { setKind(k.value); setResult(null); }}>
              {k.label}
            </button>
          ))}
        </div>
        <Segmented
          label="Mode"
          value={mode}
          onChange={(m) => { setMode(m); if (result) run(kind, text, m); }}
          options={[{ value: "strict", label: "Strict" }, { value: "normal", label: "Normal" }]}
        />
        <textarea className="mono shield-text" value={text} onChange={(e) => { setText(e.target.value); setResult(null); }} spellCheck={false} rows={9} aria-label="Request" />
        <div className="chips">
          {EXAMPLES.map((ex) => (
            <button key={ex.label} className="chip-btn" onClick={() => { setKind(ex.kind); setText(ex.text); setResult(null); setError(""); }}>
              {ex.label}
            </button>
          ))}
        </div>
        {error && <p className="msg bad">{error}</p>}
        <button className="btn lg" onClick={() => run(kind, text, mode)}>{Icon.shield}Read request</button>
        {result && <VerdictCard result={result} />}
      </details>
    </Screen>
  );
}
