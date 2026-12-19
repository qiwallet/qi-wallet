import { useEffect, useMemo, useState, type ReactNode } from "react";
import { accountAddress, isPhrase, newPhrase, PASSWORD_MIN_LENGTH, PHRASE_ACCOUNTS, phraseKey } from "@qi/keyring";
import { copyText } from "../../../web/src/lib/feedback";
import { shortAddr } from "../../../web/src/lib/format";
import { HoldButton } from "../../../web/src/native/HoldButton";
import { Icon } from "../../../web/src/native/icons";
import { Identicon } from "../../../web/src/native/Identicon";
import { Field, GroupedAddress, Segmented, Spinner } from "../../../web/src/native/ui";
import type { Draft } from "../shared/protocol";
import { backupName, call, CallError, downloadText, errorText } from "./client";

type Done = (address: string, password: string) => void;

const random = (n: number): number => crypto.getRandomValues(new Uint32Array(1))[0]! % n;

function shuffle<T>(list: readonly T[]): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Two fields that report the password once it is long enough and typed the same twice. */
function Passwords({ onChange }: { onChange: (password: string | null) => void }): ReactNode {
  const [first, setFirst] = useState("");
  const [again, setAgain] = useState("");
  const long = first.length >= PASSWORD_MIN_LENGTH;
  useEffect(() => onChange(long && first === again ? first : null), [first, again]);
  return (
    <div className="stack">
      <Field label={`Wallet password, ${PASSWORD_MIN_LENGTH} characters or more`}>
        <input type="password" value={first} onChange={(e) => setFirst(e.target.value)} autoComplete="new-password" />
      </Field>
      <div className="pw-meter" aria-hidden="true"><i style={{ width: `${Math.min(100, (first.length / PASSWORD_MIN_LENGTH) * 100)}%` }} className={long ? "ok" : ""} /></div>
      <Field label="Repeat password">
        <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
      </Field>
      {again.length > 0 && again !== first && <p className="msg bad">The passwords do not match</p>}
    </div>
  );
}

/** Saves a draft; a different wallet already here is replaced only after a press and hold. */
function useSave(done: Done): { save: (d: Draft) => Promise<void>; busy: boolean; error: string; replacing: ReactNode } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [held, setHeld] = useState<Draft | null>(null);
  const save = async (draft: Draft): Promise<void> => {
    setHeld(null);
    setBusy(true);
    setError("");
    try {
      done(await call("save", draft), draft.password);
    } catch (e) {
      if (e instanceof CallError && e.message === "has_wallet") setHeld(draft);
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const replacing = held && (
    <section className="panel stack">
      <b>Another wallet is in this browser</b>
      <p className="lead">Its recovery phrase or backup file brings it back later.</p>
      <HoldButton label="Replace wallet" tone="danger" onConfirm={() => void save({ ...held, replace: true })} />
      <button type="button" className="btn quiet" onClick={() => setHeld(null)}>Keep current wallet</button>
    </section>
  );
  return { save, busy, error, replacing };
}

function Create({ done }: { done: Done }): ReactNode {
  const [phrase] = useState(newPhrase);
  const words = useMemo(() => phrase.split(" "), [phrase]);
  const [step, setStep] = useState<"phrase" | "confirm" | "password">("phrase");
  const [shown, setShown] = useState(false);
  const [slots] = useState(() => shuffle(words.map((_, i) => i)).slice(0, 3).sort((a, b) => a - b));
  const [picked, setPicked] = useState<(string | null)[]>([null, null, null]);
  const [wrong, setWrong] = useState(-1);
  const [password, setPassword] = useState<string | null>(null);
  const { save, busy, error, replacing } = useSave(done);
  const choices = useMemo(() => slots.map((i) => shuffle([words[i]!, ...shuffle([...new Set(words)].filter((w) => w !== words[i])).slice(0, 3)])), [words, slots]);

  const choose = (slot: number, word: string): void => {
    if (word !== words[slots[slot]!]) {
      setWrong(slot);
      window.setTimeout(() => setWrong(-1), 420);
      return;
    }
    const next = picked.map((p, i) => (i === slot ? word : p));
    setPicked(next);
    if (next.every(Boolean)) window.setTimeout(() => setStep("password"), 300);
  };

  if (step === "phrase") {
    return (
      <div className="stack">
        <p className="lead">Write these words down in order and keep them offline. Anyone with them controls the wallet.</p>
        <button className={`phrase-grid ${shown ? "shown" : ""}`} onClick={() => setShown(true)} aria-label={shown ? "Recovery phrase" : "Show the recovery phrase"}>
          {words.map((w, i) => <span key={i} className="phrase-word" style={{ ["--i" as string]: i }}><i>{i + 1}</i>{w}</span>)}
          {!shown && <span className="phrase-cover">{Icon.eye}Show the words</span>}
        </button>
        <button className="btn lg" disabled={!shown} onClick={() => setStep("confirm")}>I wrote it down</button>
      </div>
    );
  }
  if (step === "confirm") {
    return (
      <div className="stack">
        <p className="lead">Choose the right word for each number.</p>
        {slots.map((index, slot) => (
          <div key={index} className={`confirm-slot ${picked[slot] ? "done" : ""} ${wrong === slot ? "shake" : ""}`}>
            <span className="confirm-n">Word {index + 1}</span>
            <div className="confirm-chips">
              {choices[slot]!.map((w) => <button key={w} className={`chip-btn ${picked[slot] === w ? "on" : ""}`} disabled={picked[slot] !== null} onClick={() => choose(slot, w)}>{w}</button>)}
            </div>
          </div>
        ))}
        <button className="btn quiet" onClick={() => { setPicked([null, null, null]); setStep("phrase"); }}>Show the words again</button>
      </div>
    );
  }
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); if (password) void save({ from: "phrase", phrase, index: 0, password, replace: false }); }}>
      <p className="lead">This password opens the wallet in this browser. The phrase is how you get back in if you forget it.</p>
      <Passwords onChange={setPassword} />
      {error && <p className="msg bad">{error}</p>}
      {replacing ?? <button className="btn lg" type="submit" disabled={!password || busy}>{busy ? <Spinner /> : Icon.check}Create wallet</button>}
    </form>
  );
}

type Method = "phrase" | "key" | "file";

function Import({ done }: { done: Done }): ReactNode {
  const [method, setMethod] = useState<Method>("phrase");
  const [text, setText] = useState("");
  const [index, setIndex] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState<string | null>(null);
  const { save, busy, error, replacing } = useSave(done);

  const count = text.trim() ? text.trim().split(/\s+/).length : 0;
  const accounts = useMemo(
    () => (method === "phrase" && isPhrase(text) ? Array.from({ length: PHRASE_ACCOUNTS }, (_, i) => accountAddress(phraseKey(text, i))) : []),
    [method, text],
  );
  const valid = method === "phrase" ? accounts.length > 0 : method === "key" ? /^(0x)?[0-9a-fA-F]{64}$/.test(text.trim()) : file !== null;

  const submit = async (): Promise<void> => {
    if (!valid || !password) return;
    if (method === "phrase") await save({ from: "phrase", phrase: text, index, password, replace: false });
    else if (method === "key") await save({ from: "key", key: text, password, replace: false });
    else await save({ from: "file", text: await file!.text(), password, replace: false });
  };

  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Segmented<Method>
        label="Import with"
        value={method}
        onChange={(m) => { setMethod(m); setText(""); setIndex(0); setPassword(null); }}
        options={[{ value: "phrase", label: "Phrase" }, { value: "key", label: "Private key" }, { value: "file", label: "Backup file" }]}
      />
      {method === "phrase" && (
        <>
          <Field label="Recovery phrase, 12 to 24 words">
            <textarea className={`secret-input ${valid ? "ok" : ""}`} rows={4} value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </Field>
          <p className={`setup-count ${valid ? "ok" : ""}`}>{valid ? `${count} words, checksum valid` : `${count} words`}</p>
          {accounts.length > 0 && (
            <div className="list" role="radiogroup" aria-label="Account">
              {accounts.map((a, i) => (
                <button type="button" key={a} role="radio" aria-checked={i === index} className={`row acct-pick ${i === index ? "on" : ""}`} onClick={() => setIndex(i)}>
                  <span className="row-icon"><Identicon address={a} size={30} /></span>
                  <span className="row-text"><span className="row-label">Account {i + 1}</span><span className="row-sub mono">{shortAddr(a)}</span></span>
                  {i === index && <span className="row-chev">{Icon.check}</span>}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {method === "key" && (
        <Field label="Private key, 64 hex characters">
          <input className={`secret-input mono ${valid ? "ok" : ""}`} type="password" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} />
        </Field>
      )}
      {method === "file" ? (
        <>
          <label className="file-pick">
            <input type="file" accept="application/json,.json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            {Icon.doc}
            <span>{file ? file.name : "Choose backup file"}</span>
          </label>
          <Field label="Backup password">
            <input type="password" onChange={(e) => setPassword(e.target.value || null)} autoComplete="current-password" />
          </Field>
        </>
      ) : (
        <Passwords key={method} onChange={setPassword} />
      )}
      {error && <p className="msg bad">{error}</p>}
      {replacing ?? <button className="btn lg" type="submit" disabled={!valid || !password || busy}>{busy ? <Spinner /> : Icon.download}{method === "file" ? "Restore wallet" : "Import wallet"}</button>}
    </form>
  );
}

function Ready({ address, password }: { address: string; password: string }): ReactNode {
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const backup = async (): Promise<void> => {
    try {
      downloadText(await call("backup", { password }), backupName());
      setSaved(true);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <main className="setup">
      <div className="setup-badge"><Identicon address={address} size={64} /><span className="setup-tick">{Icon.check}</span></div>
      <h1 className="display">Wallet ready</h1>
      <GroupedAddress address={address} />
      <div className="stack wide">
        {error && <p className="msg bad">{error}</p>}
        <button className="btn lg" onClick={() => void backup()}>{saved ? Icon.check : Icon.download}{saved ? "Backup saved" : "Download backup file"}</button>
        <button className="btn ghost lg" onClick={() => void copyText(address, "Address copied")}>{Icon.copy}Copy address</button>
        <button className="btn quiet" onClick={() => window.close()}>Close</button>
      </div>
    </main>
  );
}

export function Setup(): ReactNode {
  const [mode, setMode] = useState<"start" | "create" | "import">("start");
  const [made, setMade] = useState<{ address: string; password: string } | null>(null);
  const done: Done = (address, password) => setMade({ address, password });

  if (made) return <Ready {...made} />;
  return (
    <main className="setup">
      <img src="/brand/app-icon-192.png" alt="" width={72} height={72} />
      <h1 className="display">{mode === "start" ? "Smart before you sign." : mode === "create" ? "Create wallet" : "Import wallet"}</h1>
      {mode === "start" ? (
        <div className="stack wide">
          <p className="lead center">Qi Wallet reads every request a site sends you and says what it does in plain words. Your keys stay in this browser.</p>
          <button className="btn lg" onClick={() => setMode("create")}>{Icon.plus}Create a new wallet</button>
          <button className="btn ghost lg" onClick={() => setMode("import")}>{Icon.download}I already have a wallet</button>
        </div>
      ) : (
        <div className="wide">
          {mode === "create" ? <Create done={done} /> : <Import done={done} />}
          <button className="btn quiet block" onClick={() => setMode("start")}>Back</button>
        </div>
      )}
    </main>
  );
}
