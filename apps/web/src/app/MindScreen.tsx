import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { findLookAlike } from "@qi/core";
import { api, errorMessage } from "../lib/api";
import { shortAddr } from "../lib/format";
import { askMind, mindChatAvailable, MindError, plainWords, type ChatTurn, type MindFailure } from "../lib/mind";
import { navigate } from "../lib/router";
import { accountStore, addressBook } from "../lib/state";
import { store, useStore } from "../lib/store";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Glyph, Spinner, VERDICT_WORD, type Tone } from "../native/ui";
import { toast } from "../lib/feedback";
import { describe } from "./codes";
import { radarScores, scoreWord, tokenVerdict } from "./parts";
import { classify, evaluate, shieldDraft } from "./shield";

type Props = { back: () => void; backLabel: string };

type Action = { label: string; icon: ReactNode; run: () => void };
type Search = { source: "social" | "web"; query: string };

type UserMsg = { id: number; role: "user"; text: string };
type CardMsg = { id: number; role: "card"; tone: Tone; title: string; lines: string[]; actions: Action[]; loading: boolean };
type ReplyMsg = {
  id: number;
  role: "assistant";
  question: string;
  text: string;
  /** Reasoning steps seen so far; their text stays on the server. */
  steps: number;
  searches: Search[];
  sources: string[];
  state: "thinking" | "writing" | "done" | "stopped" | "failed";
  failure?: MindFailure;
  startedAt: number;
  thoughtMs: number | null;
};
type Msg = UserMsg | CardMsg | ReplyMsg;

const ADDRESS_ONLY = /^0x[0-9a-fA-F]{40}$/;
const MAX_TURNS = 24;
const MAX_TURN_CHARS = 8_000;

/** The open conversation: kept while the tab is open, never written to storage. */
const thread = store<Msg[]>([]);
let running: AbortController | null = null;
let seq = 0;

const SUGGESTIONS: { icon: ReactNode; text: string }[] = [
  { icon: Icon.quantum, text: "How does Quantum Transfer keep my ETH safe?" },
  { icon: Icon.trade, text: "What is trending on chain 4663 today?" },
  { icon: Icon.key, text: "Explain Lamport signatures simply" },
  { icon: Icon.hex, text: "Which QIW contract is the official one?" },
];

function contactNotes(address: string): string[] {
  const book = addressBook.get();
  const saved = book.find((c) => c.address.toLowerCase() === address.toLowerCase());
  if (saved) return [`Saved in your address book as ${saved.label}.`];
  const twin = findLookAlike(address, book.map((c) => c.address));
  if (!twin) return [];
  const label = book.find((c) => c.address.toLowerCase() === twin.target.toLowerCase())?.label ?? shortAddr(twin.target);
  return [`Starts and ends like your contact ${label}, but it is a different address.`];
}

async function readAddress(address: string): Promise<Omit<CardMsg, "id" | "role" | "loading">> {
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

function readRequest(text: string, from: string | null): Omit<CardMsg, "id" | "role" | "loading"> | null {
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

/** What the model sees of the thread: questions, answers and the app's own check results. */
function history(list: readonly Msg[]): ChatTurn[] {
  const turns = list.flatMap((m): ChatTurn[] => {
    if (m.role === "user") return [{ role: "user", text: m.text }];
    if (m.role === "card") return m.loading ? [] : [{ role: "assistant", text: `${m.title}. ${m.lines.join(" ")}` }];
    return m.text && m.state !== "failed" ? [{ role: "assistant", text: m.text }] : [];
  });
  return turns.map((t) => ({ ...t, text: t.text.slice(0, MAX_TURN_CHARS) }));
}

function patchReply(id: number, next: (m: ReplyMsg) => Partial<ReplyMsg>): void {
  thread.set((list) => list.map((m) => (m.id === id && m.role === "assistant" ? { ...m, ...next(m) } : m)));
}

function addCard(question: string, work: () => Promise<Omit<CardMsg, "id" | "role" | "loading">> | Omit<CardMsg, "id" | "role" | "loading">): void {
  const id = ++seq;
  thread.set((list) => [...list, { id: ++seq, role: "user", text: question }, { id, role: "card", tone: "info", title: "Reading", lines: [], actions: [], loading: true }]);
  const done = (card: Omit<CardMsg, "id" | "role" | "loading">): void =>
    thread.set((list) => list.map((m) => (m.id === id && m.role === "card" ? { ...m, ...card, loading: false } : m)));
  Promise.resolve()
    .then(work)
    .then(done, (e: unknown) => done({ tone: "info", title: "Could not read this address", lines: [errorMessage(e)], actions: [] }));
}

type SecretCheck = (text: string) => "phrase" | "key" | null;

/** A bare 64-hex private key; used until the keyring's phrase check has loaded. */
const KEY_ONLY: SecretCheck = (t) => (/(^|[^0-9a-fA-Fx])[0-9a-fA-F]{64}($|[^0-9a-fA-F])/.test(t) ? "key" : null);

let secretCheck: SecretCheck = KEY_ONLY;
void import("@qi/keyring").then((m) => { secretCheck = m.secretIn; }).catch(() => undefined);

/** Refuses to send or show a recovery phrase or a private key. */
function holdsSecret(text: string): boolean {
  const found = secretCheck(text);
  if (!found) return false;
  toast(found === "phrase" ? "Keep your recovery phrase private. Qi Mind never needs it." : "Keep your private key private. Qi Mind never needs it.", "bad");
  return true;
}

function chat(question: string): void {
  const id = ++seq;
  const turns = [...history(thread.get()), { role: "user" as const, text: question }].slice(-MAX_TURNS);
  while (turns.length > 1 && turns[0]!.role !== "user") turns.shift();
  thread.set((list) => [
    ...list,
    { id: ++seq, role: "user", text: question },
    { id, role: "assistant", question, text: "", steps: 0, searches: [], sources: [], state: "thinking", startedAt: Date.now(), thoughtMs: null },
  ]);
  running?.abort();
  const ctl = new AbortController();
  running = ctl;
  askMind(
    turns,
    (ev) => {
      switch (ev.type) {
        case "think":
          patchReply(id, (m) => ({ steps: m.steps + 1 }));
          break;
        case "search":
          patchReply(id, (m) => ({ searches: [...m.searches, { source: ev.source, query: ev.query }].slice(-8) }));
          break;
        case "text":
          patchReply(id, (m) => ({ text: m.text + ev.delta, state: "writing", thoughtMs: m.thoughtMs ?? Date.now() - m.startedAt }));
          break;
        case "source":
          patchReply(id, (m) => (m.sources.includes(ev.url) ? {} : { sources: [...m.sources, ev.url] }));
          break;
        case "done":
          patchReply(id, (m) => (m.state === "stopped" ? {} : { state: "done" }));
          break;
        case "error":
          patchReply(id, (m) => (m.text ? { state: "done" } : { state: "failed", failure: "down" }));
          break;
      }
    },
    ctl.signal,
  )
    .then(() => patchReply(id, (m) => (m.state === "thinking" || m.state === "writing" ? (m.text ? { state: "done" } : { state: "failed", failure: "down" }) : {})))
    .catch((e: unknown) => patchReply(id, () => ({ state: "failed", failure: e instanceof MindError ? e.reason : "down" })))
    .finally(() => {
      if (running === ctl) running = null;
    });
}

function stop(): void {
  running?.abort();
  running = null;
  thread.set((list) => list.map((m) => (m.role === "assistant" && (m.state === "thinking" || m.state === "writing") ? { ...m, state: "stopped" } : m)));
}

const prefersReducedMotion = (): boolean => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Reveals streamed text at a steady pace that speeds up when it falls behind. */
function useTyped(text: string, animate: boolean): string {
  const [shown, setShown] = useState(animate ? 0 : text.length);
  const pos = useRef(shown);
  useEffect(() => {
    if (!animate || prefersReducedMotion()) {
      pos.current = text.length;
      setShown(text.length);
      return;
    }
    let raf = 0;
    const step = (): void => {
      const backlog = text.length - pos.current;
      if (backlog <= 0) return;
      pos.current += Math.max(2, Math.ceil(backlog / 14));
      setShown(Math.min(pos.current, text.length));
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [text, animate]);
  return text.slice(0, shown);
}

const INLINE = /\[\[(\d+)\]\]\((https:\/\/[^)\s]+)\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((https:\/\/[^)\s]+)\)/g;

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let i = 0;
  INLINE.lastIndex = 0;
  for (let m = INLINE.exec(text); m; m = INLINE.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${i++}`;
    if (m[1] && m[2]) out.push(<a key={k} className="mind-cite" href={m[2]} target="_blank" rel="noopener noreferrer" aria-label={`Source ${m[1]}`}>{m[1]}</a>);
    else if (m[3]) out.push(<strong key={k}>{m[3]}</strong>);
    else if (m[4]) out.push(<code key={k}>{m[4]}</code>);
    else if (m[5] && m[6]) {
      const label = m[5].replace(/^\[|\]$/g, "");
      out.push(/^\d+$/.test(label)
        ? <a key={k} className="mind-cite" href={m[6]} target="_blank" rel="noopener noreferrer" aria-label={`Source ${label}`}>{label}</a>
        : <a key={k} href={m[6]} target="_blank" rel="noopener noreferrer">{label}</a>);
    }
    last = INLINE.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A small, safe subset of Markdown: paragraphs, bullet and numbered lists, bold, code, https links. */
function Rich({ text, caret }: { text: string; caret: boolean }): ReactNode {
  const blocks: ReactNode[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  const flush = (): void => {
    if (para.length > 0) {
      const k = `p${blocks.length}`;
      blocks.push(<p key={k}>{para.flatMap((l, i) => (i === 0 ? inline(l, `${k}-${i}`) : [<br key={`${k}-br${i}`} />, ...inline(l, `${k}-${i}`)]))}</p>);
      para = [];
    }
    if (list) {
      const k = `l${blocks.length}`;
      const items = list.items.map((it, i) => <li key={i}>{inline(it, `${k}-${i}`)}</li>);
      blocks.push(list.ordered ? <ol key={k}>{items}</ol> : <ul key={k}>{items}</ul>);
      list = null;
    }
  };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) flush();
    else if (bullet || numbered) {
      const ordered = !bullet;
      if (para.length > 0 || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
    } else {
      if (list) flush();
      para.push(line.replace(/^#{1,6}\s+(.*)$/, "**$1**"));
    }
  }
  flush();
  return (
    <div className={`mind-rich ${caret ? "typing" : ""}`}>
      {blocks}
    </div>
  );
}

const ORBIT = "M2.2 12a9.8 5.2 0 1 1 19.6 0a9.8 5.2 0 1 1 -19.6 0";

/** Qi Mind's mark: a still orbit, with one qubit travelling along it and passing behind the core. */
function Orb({ size = 30, active = false }: { size?: number; active?: boolean }): ReactNode {
  const still = prefersReducedMotion();
  return (
    <span className={`mind-orb ${active ? "on" : ""}`} style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <g transform="rotate(-25 12 12)"><path className="far" d="M2.2 12a9.8 5.2 0 0 1 19.6 0" /></g>
        <circle className="core" cx="12" cy="12" r="3.9" />
        <ellipse className="shine" cx="10.8" cy="10.5" rx="1.3" ry="0.8" transform="rotate(-25 10.8 10.5)" />
        <g transform="rotate(-25 12 12)">
          <path className="near" d="M21.8 12a9.8 5.2 0 0 1 -19.6 0" />
          <circle className="sat" r="1.6" cx={still ? 21.8 : 0} cy={still ? 12 : 0}>
            {!still && <animateMotion key={active ? "on" : "idle"} dur={active ? "1.6s" : "9s"} repeatCount="indefinite" path={ORBIT} />}
          </circle>
        </g>
      </svg>
    </span>
  );
}

const searchLabel = (s: Search): string => (s.source === "social" ? "Searching public posts" : "Searching the web");

const STAGES = ["Reading your question", "Checking what Qi Wallet knows", "Weighing the details", "Putting it in plain words"];

/** Steps through the stage lines while the model works, slower once it has started reasoning. */
function useStage(live: boolean, steps: number): number {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (!live) return;
    const t = window.setInterval(() => setI((n) => Math.min(n + 1, STAGES.length - 1)), steps > 0 ? 2600 : 1800);
    return () => window.clearInterval(t);
  }, [live, steps]);
  return i;
}

function SearchList({ searches, live }: { searches: Search[]; live: boolean }): ReactNode {
  return (
    <ul className="mind-searches">
      {searches.map((s, i) => (
        <li key={i} className={live && i === searches.length - 1 ? "now" : ""}>
          <span className="ico">{s.source === "social" ? Icon.chat : Icon.globe}</span>
          <span className="q mono">{s.query ? plainWords(s.query) : s.source === "social" ? "public posts" : "web pages"}</span>
          {(!live || i < searches.length - 1) && <span className="ok">{Icon.check}</span>}
        </li>
      ))}
    </ul>
  );
}

function Activity({ m }: { m: ReplyMsg }): ReactNode {
  const [open, setOpen] = useState(false);
  const live = m.state === "thinking";
  const stage = useStage(live, m.steps);
  if (live) {
    return (
      <div className="mind-activity live" aria-live="polite">
        <div className="mind-thinking">
          <span className="shimmer">{m.searches.length > 0 ? searchLabel(m.searches.at(-1)!) : "Thinking"}</span>
          <span className="dots" aria-hidden="true"><i /><i /><i /></span>
        </div>
        {m.searches.length === 0 && <p className="mind-thought" key={stage}>{STAGES[stage]}</p>}
        {m.searches.length > 0 && <SearchList searches={m.searches} live />}
      </div>
    );
  }
  if (m.thoughtMs === null && m.searches.length === 0) return null;
  const secs = m.thoughtMs === null ? null : Math.max(1, Math.round(m.thoughtMs / 1000));
  const parts = [secs === null ? "Thought it through" : `Thought for ${secs}s`, ...(m.searches.length > 0 ? [`${m.searches.length} search${m.searches.length === 1 ? "" : "es"}`] : [])];
  if (m.searches.length === 0) return <div className="mind-activity"><span className="mind-trace static">{parts.join(" · ")}</span></div>;
  return (
    <div className={`mind-activity ${open ? "open" : ""}`}>
      <button type="button" className="mind-trace" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span>{parts.join(" · ")}</span>
        {Icon.chevron}
      </button>
      {open && <div className="mind-trace-body"><SearchList searches={m.searches} live={false} /></div>}
    </div>
  );
}

const FAILURE_TEXT: Record<MindFailure, string> = {
  rate: "That was quick. Give it a minute, then ask again.",
  busy: "Qi Mind is busy right now. Try again a little later.",
  down: "Qi Mind could not answer this time. Try again.",
};

function ReplyBubble({ m, onRetry }: { m: ReplyMsg; onRetry: (m: ReplyMsg) => void }): ReactNode {
  const [animate] = useState(m.state === "thinking" || m.state === "writing");
  const text = plainWords(m.text);
  const typed = useTyped(text, animate);
  const [copied, setCopied] = useState(false);
  const typing = typed.length < text.length || m.state === "writing";

  const copy = (): void => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }, () => undefined);
  };

  return (
    <div className="mind-row bot">
      <Orb active={m.state === "thinking" || m.state === "writing"} />
      <div className="mind-bubble bot">
        <Activity m={m} />
        {m.text && <Rich text={typed} caret={typing} />}
        {m.state === "failed" && (
          <div className="mind-fail">
            <p>{FAILURE_TEXT[m.failure ?? "down"]}</p>
            <button type="button" className="btn ghost sm" onClick={() => onRetry(m)}>{Icon.refresh}Try again</button>
          </div>
        )}
        {m.state === "stopped" && !m.text && <p className="mind-muted">Stopped.</p>}
        {!typing && m.sources.length > 0 && (
          <div className="mind-sources">
            <span>Sources</span>
            {m.sources.map((url, i) => (
              <a key={url} href={url} target="_blank" rel="noopener noreferrer" aria-label={`Source ${i + 1}`}>{i + 1}</a>
            ))}
          </div>
        )}
        {!typing && m.text && (m.state === "done" || m.state === "stopped") && (
          <div className="mind-tools">
            <button type="button" onClick={copy} aria-label="Copy answer">{copied ? Icon.check : Icon.copy}<span>{copied ? "Copied" : "Copy"}</span></button>
          </div>
        )}
      </div>
    </div>
  );
}

function CardBubble({ m }: { m: CardMsg }): ReactNode {
  return (
    <div className="mind-row bot">
      <Orb active={m.loading} />
      <article className={`mind-bubble bot mind-card v-${m.tone}`}>
        <div className="mind-head">
          {m.loading ? <Spinner /> : <Glyph tone={m.tone} size={26} />}
          <b>{m.title}</b>
        </div>
        {m.lines.length > 0 && (
          <ul className="mind-lines">
            {m.lines.map((l, i) => <li key={i}>{l}</li>)}
          </ul>
        )}
        {m.actions.length > 0 && (
          <div className="row-actions">
            {m.actions.map((act) => <button key={act.label} className="btn ghost sm" onClick={act.run}>{act.icon}{act.label}</button>)}
          </div>
        )}
      </article>
    </div>
  );
}

export function MindScreen({ back, backLabel }: Props): ReactNode {
  const account = useStore(accountStore);
  const msgs = useStore(thread);
  const [text, setText] = useState("");
  const [canChat, setCanChat] = useState<boolean | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const busy = msgs.some((m) => m.role === "assistant" && (m.state === "thinking" || m.state === "writing"));

  useEffect(() => {
    let live = true;
    void mindChatAvailable().then((ok) => {
      if (live) setCanChat(ok);
    });
    return () => {
      live = false;
    };
  }, []);

  // Follow the answer as it grows, unless the reader scrolled up to read something earlier.
  useEffect(() => {
    const el = list.current;
    const scroller = el?.closest(".scr-body");
    if (!el || !scroller) return;
    const onScroll = (): void => {
      stick.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 140;
    };
    const follow = (): void => {
      if (stick.current) scroller.scrollTop = scroller.scrollHeight;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(follow);
    ro.observe(el);
    follow();
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, []);

  const resize = (): void => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  };

  const ask = (raw: string): void => {
    const value = raw.trim();
    if (!value || busy) return;
    setText("");
    if (holdsSecret(value)) {
      window.requestAnimationFrame(resize);
      return;
    }
    window.requestAnimationFrame(resize);
    stick.current = true;
    if (ADDRESS_ONLY.test(value)) return addCard(value, () => readAddress(value));
    const isJson = /^[[{"]/.test(value);
    const request = isJson || /^0x[0-9a-fA-F]{8,}$/.test(value) ? readRequest(value, account) : null;
    if (request) return addCard(value, () => request);
    if (canChat === false) {
      return addCard(value, () => ({ tone: "info" as Tone, title: "Paste an address, a token or a signing request", lines: [], actions: [] }));
    }
    chat(value);
  };

  const retry = (m: ReplyMsg): void => {
    thread.set((all) => {
      const at = all.findIndex((x) => x.id === m.id);
      return at > 0 && all[at - 1]?.role === "user" ? [...all.slice(0, at - 1), ...all.slice(at + 1)] : all.filter((x) => x.id !== m.id);
    });
    chat(m.question);
  };

  const paste = async (): Promise<void> => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip && !holdsSecret(clip)) {
        setText(clip);
        window.requestAnimationFrame(resize);
      }
    } catch {
      // clipboard refused: the field stays focused for a manual paste
    }
    input.current?.focus();
  };

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    ask(text);
  };

  const reset = (): void => {
    stop();
    thread.set([]);
  };

  const empty = msgs.length === 0;

  const composer = (
    <form className="mind-composer" onSubmit={submit}>
      <textarea
        ref={input}
        value={text}
        rows={1}
        onChange={(e) => {
          setText(e.target.value);
          resize();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            ask(text);
          }
        }}
        placeholder={canChat === false ? "Paste an address or request" : "Ask Qi Mind"}
        spellCheck={false}
        aria-label="Ask Qi Mind"
      />
      {!text && !busy && <button type="button" className="mind-tool" onClick={() => void paste()}>{Icon.paste}Paste</button>}
      {busy ? (
        <button type="button" className="mind-send stop" onClick={stop} aria-label="Stop answering"><i /></button>
      ) : (
        <button type="submit" className="mind-send" disabled={!text.trim()} aria-label="Send">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5.5 11.5L12 5l6.5 6.5" /></svg>
        </button>
      )}
    </form>
  );

  return (
    <Screen
      title="Qi Mind"
      subtitle={empty ? "Ask about Qi Wallet, quantum security, tokens or the market." : undefined}
      back={back}
      backLabel={backLabel}
      accessory={empty ? undefined : <button className="icon-btn sm" onClick={reset} aria-label="New chat">{Icon.plus}</button>}
      footer={composer}
    >
      <div className="mind-thread" ref={list}>
        {empty && (
          <div className="mind-empty">
            <div className="mind-hero">
              <Orb size={76} active={canChat === null} />
            </div>
            {canChat !== false && (
              <div className="mind-suggest">
                {SUGGESTIONS.map((s) => (
                  <button key={s.text} type="button" onClick={() => ask(s.text)}>
                    <span className="ico">{s.icon}</span>
                    <span>{s.text}</span>
                  </button>
                ))}
              </div>
            )}
            {account && (
              <button type="button" className="mind-mine" onClick={() => ask(account)}>
                {Icon.wallet}
                <span>Check my wallet</span>
                <em className="mono">{shortAddr(account)}</em>
              </button>
            )}
          </div>
        )}
        {msgs.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="mind-row me">
              <div className={`mind-bubble me ${ADDRESS_ONLY.test(m.text) || m.text.length > 280 ? "mono" : ""}`}>{m.text.length > 600 ? `${m.text.slice(0, 600)}…` : m.text}</div>
            </div>
          ) : m.role === "card" ? (
            <CardBubble key={m.id} m={m} />
          ) : (
            <ReplyBubble key={m.id} m={m} onRetry={retry} />
          ),
        )}
      </div>
    </Screen>
  );
}
