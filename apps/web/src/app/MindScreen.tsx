import { useRef, useState, type ReactNode } from "react";
import { findLookAlike } from "@qi/core";
import { api, errorMessage } from "../lib/api";
import { shortAddr } from "../lib/format";
import { navigate } from "../lib/router";
import { accountStore, addressBook } from "../lib/state";
import { useStore } from "../lib/store";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Glyph, Spinner, VERDICT_WORD, type Tone } from "../native/ui";
import { describe } from "./codes";
import { radarScores, scoreWord, tokenVerdict } from "./parts";
import { classify, evaluate, shieldDraft } from "./shield";

type Props = { back: () => void; backLabel: string };

type Action = { label: string; icon: ReactNode; run: () => void };

type Answer = { id: number; input: string; tone: Tone; title: string; lines: string[]; actions: Action[]; loading: boolean };

const ADDRESS = /0x[0-9a-fA-F]{40}/;

let seq = 0;

function contactNotes(address: string): string[] {
  const book = addressBook.get();
  const saved = book.find((c) => c.address.toLowerCase() === address.toLowerCase());
  if (saved) return [`Saved in your address book as ${saved.label}.`];
  const twin = findLookAlike(address, book.map((c) => c.address));
  if (!twin) return [];
  const label = book.find((c) => c.address.toLowerCase() === twin.target.toLowerCase())?.label ?? shortAddr(twin.target);
  return [`Starts and ends like your contact ${label}, but it is a different address.`];
}

async function readAddress(address: string): Promise<Omit<Answer, "id" | "input" | "loading">> {
  const lower = address.toLowerCase();
  const notes = contactNotes(lower);
  const token = await api.token(lower).catch(() => null);
  const isWallet = !token || token.checks.some((c) => c.code === "check_no_code" || c.code === "check_delegated_account");
  if (isWallet) {
    const radar = await api.radar(lower);
    const s = radarScores(radar);
    const worst = Math.max(s.quantum ?? 0, s.drain ?? 0, s.approval ?? 0);
    const twin = notes.some((n) => n.startsWith("Starts"));
    const tone: Tone = worst >= 66 ? "blocked" : twin || worst >= 33 ? "attention" : "safe";
    return {
      tone,
      title: `Wallet ${shortAddr(lower)}`,
      lines: [
        `Quantum risk ${scoreWord(s.quantum).toLowerCase()}, drain risk ${scoreWord(s.drain).toLowerCase()}, approval risk ${scoreWord(s.approval).toLowerCase()}.`,
        ...radar.findings.filter((f) => f.severity !== "safe").slice(0, 2).map((f) => describe(f.code, f.params)),
        ...notes,
      ],
      actions: [{ label: "Open in Quantum Radar", icon: Icon.radar, run: () => navigate(`/app/radar?address=${lower}`) }],
    };
  }
  const verdict = tokenVerdict(token);
  const name = token.token.symbol || token.token.name || shortAddr(lower);
  const issues = token.checks.filter((c) => c.status === "fail" || c.status === "unavailable");
  return {
    tone: verdict === "safe" && notes.some((n) => n.startsWith("Starts")) ? "attention" : verdict,
    title: `${name}: ${VERDICT_WORD[verdict]}`,
    lines: [
      verdict === "safe" ? `Quantum Check passed all ${token.checks.filter((c) => c.status === "pass").length} checks.` : `Quantum Check found ${issues.length} issue${issues.length === 1 ? "" : "s"}.`,
      ...issues.slice(0, 3).map((c) => describe(c.code, c.params)),
      ...notes,
    ],
    actions: [{ label: "Open token", icon: Icon.trade, run: () => navigate(`/app/token?address=${lower}`) }],
  };
}

function readRequest(text: string, from: string | null): Omit<Answer, "id" | "input" | "loading"> | null {
  const req = classify(text);
  if (!req) return null;
  const result = evaluate(req.kind, req.payload, "strict", from);
  return {
    tone: result.verdict,
    title: `Request: ${VERDICT_WORD[result.verdict]}`,
    lines: [
      describe(result.summary.code, result.summary.params),
      ...(result.verdict === "safe" ? [] : result.reasons.slice(0, 2).map((r) => describe(r.code, r.params))),
      describe(result.nextStep.code, result.nextStep.params),
    ],
    actions: [{
      label: "Open in Quantum Shield",
      icon: Icon.shield,
      run: () => {
        const draftText = typeof req.payload === "string" ? JSON.stringify(req.payload) : JSON.stringify(req.payload, null, 2);
        shieldDraft.set({ kind: req.kind, text: draftText });
        navigate("/app/shield");
      },
    }],
  };
}

export function MindScreen({ back, backLabel }: Props): ReactNode {
  const account = useStore(accountStore);
  const [text, setText] = useState("");
  const [answers, setAnswers] = useState<Answer[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);

  const update = (id: number, next: Partial<Answer>): void => setAnswers((list) => list.map((a) => (a.id === id ? { ...a, ...next } : a)));

  const ask = (raw: string): void => {
    const value = raw.trim();
    if (!value) return;
    const id = ++seq;
    setText("");
    setAnswers((list) => [{ id, input: value, tone: "info" as Tone, title: "Reading", lines: [], actions: [], loading: true }, ...list].slice(0, 6));
    const isJson = /^[[{"]/.test(value);
    const addr = isJson ? null : ADDRESS.exec(value)?.[0] ?? null;
    if (addr) {
      readAddress(addr)
        .then((a) => update(id, { ...a, loading: false }))
        .catch((e: unknown) => update(id, { tone: "info", title: "Could not read this address", lines: [errorMessage(e)], loading: false }));
      return;
    }
    const looksLikeRequest = isJson || /^0x[0-9a-fA-F]+$/.test(value) || value.length > 40 || value.includes("\n");
    const answer = looksLikeRequest ? readRequest(value, account) : null;
    update(id, answer ? { ...answer, loading: false } : { tone: "info", title: "Paste an address, a token or a signing request", lines: [], actions: [], loading: false });
  };

  const paste = async (): Promise<void> => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) ask(clip);
    } catch {
      input.current?.focus();
    }
  };

  return (
    <Screen title="Qi Mind" back={back} backLabel={backLabel}>
      <form className="mind-ask" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
        <textarea
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(text); } }}
          placeholder="Paste an address, a token or a request"
          rows={3}
          spellCheck={false}
          aria-label="Ask Qi Mind"
        />
        <div className="row-actions">
          <button type="button" className="btn ghost sm" onClick={() => void paste()}>{Icon.paste}Paste</button>
          {account && <button type="button" className="btn ghost sm" onClick={() => ask(account)}>{Icon.wallet}My wallet</button>}
          <button type="submit" className="btn sm" disabled={!text.trim()}>{Icon.mind}Ask</button>
        </div>
      </form>

      <div className="mind-thread">
        {answers.map((a) => (
          <article key={a.id} className={`mind-card v-${a.tone}`}>
            <p className="mind-q mono">{a.input.length > 72 ? `${a.input.slice(0, 72)}…` : a.input}</p>
            <div className="mind-head">
              {a.loading ? <Spinner /> : <Glyph tone={a.tone} size={28} />}
              <b>{a.title}</b>
            </div>
            {a.lines.length > 0 && (
              <ul className="mind-lines">
                {a.lines.map((l, i) => <li key={i}>{l}</li>)}
              </ul>
            )}
            {a.actions.length > 0 && (
              <div className="row-actions">
                {a.actions.map((act) => <button key={act.label} className="btn ghost sm" onClick={act.run}>{act.icon}{act.label}</button>)}
              </div>
            )}
          </article>
        ))}
      </div>
    </Screen>
  );
}
