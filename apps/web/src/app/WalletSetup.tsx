import { useEffect, useMemo, useState, type ReactNode } from "react";
import { copyText, toast } from "../lib/feedback";
import { download } from "../lib/keystore";
import { backupLocal, createLocal, draftPhrase, importKey, importPhrase, LocalWalletError, normalizeKey, phraseAccounts, restoreLocal } from "../lib/localwallet";
import { navigate } from "../lib/router";
import { HoldButton } from "../native/HoldButton";
import { Identicon } from "../native/Identicon";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Sheet } from "../native/Sheet";
import { Field, Glyph, GroupedAddress, Segmented, Spinner } from "../native/ui";
import type { Hex } from "../lib/wallet";

type Props = { back: () => void; backLabel: string };

const MIN = 12;

const ERRORS: Record<string, string> = {
  wrong_password: "Wrong password",
  weak_password: `Use ${MIN} characters or more`,
  bad_phrase: "That phrase is not valid",
  bad_key: "That key is not valid",
  bad_backup: "Not a Qi Wallet backup file",
  seed_only: "This file holds only a Quantum key. It was restored to Quantum Keys.",
  seed_conflict: "This file holds only a Quantum key. Restore it from Quantum Keys.",
};

const errorText = (e: unknown): string => (e instanceof LocalWalletError ? ERRORS[e.code] ?? "Something went wrong" : "Something went wrong");

/** Copies a secret and clears the clipboard a minute later where the browser allows it. */
function copySecret(text: string, label: string): void {
  void copyText(text, label);
  window.setTimeout(() => {
    void navigator.clipboard?.writeText("").catch(() => undefined);
  }, 60_000);
}

function PasswordPair({ value, onChange }: { value: string; onChange: (v: string, ok: boolean) => void }): ReactNode {
  const [again, setAgain] = useState("");
  const long = value.length >= MIN;
  const same = again.length > 0 && again === value;
  useEffect(() => onChange(value, long && same), [value, again]);
  return (
    <div className="stack">
      <Field label={`Wallet password, ${MIN} characters or more`}>
        <input type="password" value={value} onChange={(e) => onChange(e.target.value, e.target.value.length >= MIN && e.target.value === again)} autoComplete="new-password" />
      </Field>
      <div className="pw-meter" aria-hidden="true"><i style={{ width: `${Math.min(100, (value.length / MIN) * 100)}%` }} className={long ? "ok" : ""} /></div>
      <Field label="Repeat password">
        <input type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
      </Field>
      {again.length > 0 && !same && <p className="msg bad">The passwords do not match</p>}
    </div>
  );
}

function ReplaceSheet({ open, onClose, onConfirm }: { open: boolean; onClose: () => void; onConfirm: () => void }): ReactNode {
  return (
    <Sheet open={open} onClose={onClose} title="Replace wallet">
      <div className="stack">
        <p className="sheet-lead">Another wallet is on this device. Its recovery phrase or backup file brings it back later.</p>
        <HoldButton label="Replace wallet" tone="danger" onConfirm={onConfirm} />
        <button className="btn quiet" onClick={onClose}>Keep current wallet</button>
      </div>
    </Sheet>
  );
}

function Ready({ address, password }: { address: Hex; password: string }): ReactNode {
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      download(await backupLocal(password), `qi-wallet-backup-${new Date().toISOString().slice(0, 10)}.json`);
      toast("Backup saved", "ok");
    } catch {
      toast("Backup failed", "bad");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="setup-done">
      <div className="setup-badge"><Identicon address={address} size={64} /><span className="setup-tick">{Icon.check}</span></div>
      <b className="display">Wallet ready</b>
      <GroupedAddress address={address} />
      <div className="stack">
        <button className="btn lg" onClick={() => void save()} disabled={busy}>{busy ? <Spinner /> : Icon.download}Download backup file</button>
        <button className="btn ghost lg" onClick={() => navigate("/app/upgrade")}>{Icon.quantum}Quantum Upgrade</button>
        <button className="btn quiet" onClick={() => navigate("/app", { replace: true })}>Go to wallet</button>
      </div>
    </div>
  );
}

const pickThree = (count: number): number[] => {
  const all = Array.from({ length: count }, (_, i) => i);
  const out: number[] = [];
  while (out.length < 3) {
    const n = all.splice(crypto.getRandomValues(new Uint32Array(1))[0]! % all.length, 1)[0]!;
    out.push(n);
  }
  return out.sort((a, b) => a - b);
};

const shuffle = <T,>(list: T[]): T[] => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0]! % (i + 1);
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};

export function CreateWalletScreen({ back, backLabel }: Props): ReactNode {
  const [step, setStep] = useState<"start" | "phrase" | "confirm" | "password" | "done">("start");
  const [phrase, setPhrase] = useState("");
  const [shown, setShown] = useState(false);
  const [slots, setSlots] = useState<number[]>([0, 1, 2]);
  const [picked, setPicked] = useState<(string | null)[]>([null, null, null]);
  const [shake, setShake] = useState(-1);
  const [password, setPassword] = useState("");
  const [pwOk, setPwOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [replace, setReplace] = useState(false);
  const [address, setAddress] = useState<Hex | null>(null);

  useEffect(() => () => setPhrase(""), []);

  const words = phrase ? phrase.split(" ") : [];
  const choices = useMemo(
    () => (phrase ? slots.map((i) => shuffle([words[i]!, ...shuffle([...new Set(words)].filter((w) => w !== words[i])).slice(0, 3)])) : []),
    [phrase, slots],
  );

  const begin = async (): Promise<void> => {
    const draft = await draftPhrase();
    setSlots(pickThree(draft.split(" ").length));
    setPicked([null, null, null]);
    setPhrase(draft);
    setShown(false);
    setStep("phrase");
  };

  const choose = (slot: number, word: string): void => {
    if (word !== words[slots[slot]!]) {
      setShake(slot);
      window.setTimeout(() => setShake(-1), 420);
      return;
    }
    const next = picked.map((p, i) => (i === slot ? word : p));
    setPicked(next);
    if (next.every(Boolean)) window.setTimeout(() => setStep("password"), 380);
  };

  const create = async (replaceCurrent = false): Promise<void> => {
    setReplace(false);
    setBusy(true);
    setError("");
    try {
      setAddress(await createLocal(phrase, password, replaceCurrent));
      setPhrase("");
      setStep("done");
      toast("Wallet created", "ok");
    } catch (e) {
      if (e instanceof LocalWalletError && e.code === "has_wallet") setReplace(true);
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const dots = ["start", "phrase", "confirm", "password", "done"].indexOf(step);

  return (
    <Screen title="Create wallet" back={back} backLabel={backLabel}>
      <ol className="setup-steps" aria-label="Steps">
        {["Phrase", "Check", "Password", "Ready"].map((label, i) => <li key={label} className={dots > i ? "on" : ""}>{label}</li>)}
      </ol>

      {step === "start" && (
        <div className="setup-hero">
          <Glyph tone="quantum" size={56} />
          <b className="display">A wallet that lives on this device</b>
          <ul className="setup-facts">
            <li>{Icon.doc}<span>24 words that bring back your wallet and your Quantum Key</span></li>
            <li>{Icon.lock}<span>Sealed on this device with your password</span></li>
            <li>{Icon.key}<span>A post-quantum key made from the same words</span></li>
          </ul>
          <button className="btn lg" onClick={() => void begin()}>{Icon.plus}Create my phrase</button>
          <button className="btn quiet" onClick={() => navigate("/app/import", { replace: true })}>I already have a wallet</button>
        </div>
      )}

      {step === "phrase" && (
        <div className="stack">
          <p className="setup-lead">Write these words down in order and keep them offline. Anyone with them controls the wallet.</p>
          <button className={`phrase-grid ${shown ? "shown" : ""}`} onClick={() => setShown(true)} aria-label={shown ? "Recovery phrase" : "Tap to show the recovery phrase"}>
            {words.map((w, i) => (
              <span key={i} className="phrase-word" style={{ ["--i" as string]: i }}><i>{i + 1}</i>{w}</span>
            ))}
            {!shown && <span className="phrase-cover">{Icon.eye}Tap to show</span>}
          </button>
          <button className="btn ghost" disabled={!shown} onClick={() => copySecret(phrase, "Phrase copied")}>{Icon.copy}Copy</button>
          <button className="btn lg" disabled={!shown} onClick={() => setStep("confirm")}>I wrote it down</button>
        </div>
      )}

      {step === "confirm" && (
        <div className="stack">
          <p className="setup-lead">Tap the right word for each number.</p>
          {slots.map((wordIndex, slot) => (
            <div key={slot} className={`confirm-slot ${picked[slot] ? "done" : ""} ${shake === slot ? "shake" : ""}`}>
              <span className="confirm-n">Word {wordIndex + 1}</span>
              <div className="confirm-chips">
                {choices[slot]!.map((w) => (
                  <button key={w} className={`chip-btn ${picked[slot] === w ? "on" : ""}`} disabled={picked[slot] !== null} onClick={() => choose(slot, w)}>{w}</button>
                ))}
              </div>
            </div>
          ))}
          <button className="btn quiet" onClick={() => { setPicked([null, null, null]); setStep("phrase"); }}>Show the words again</button>
        </div>
      )}

      {step === "password" && (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (pwOk) void create(); }}>
          <p className="setup-lead">This password opens the wallet on this device. The phrase is how you get back in if you forget it.</p>
          <PasswordPair value={password} onChange={(v, ok) => { setPassword(v); setPwOk(ok); }} />
          {error && <p className="msg bad">{error}</p>}
          <button className="btn lg" type="submit" disabled={!pwOk || busy}>{busy ? <Spinner /> : Icon.check}Create wallet</button>
        </form>
      )}

      {step === "done" && address && <Ready address={address} password={password} />}

      <ReplaceSheet open={replace} onClose={() => setReplace(false)} onConfirm={() => void create(true)} />
    </Screen>
  );
}

type Method = "phrase" | "key" | "file";

export function ImportWalletScreen({ back, backLabel }: Props): ReactNode {
  const [method, setMethod] = useState<Method>("phrase");
  const [text, setText] = useState("");
  const [accounts, setAccounts] = useState<Hex[]>([]);
  const [index, setIndex] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState("");
  const [pwOk, setPwOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [replace, setReplace] = useState(false);
  const [address, setAddress] = useState<Hex | null>(null);
  const [valid, setValid] = useState(false);

  useEffect(() => () => setText(""), []);

  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0;

  useEffect(() => {
    setError("");
    setAccounts([]);
    setIndex(0);
    if (method === "key") {
      setValid(normalizeKey(text) !== null);
      return;
    }
    if (method !== "phrase" || ![12, 15, 18, 21, 24].includes(wordCount)) {
      setValid(false);
      return;
    }
    let live = true;
    phraseAccounts(text)
      .then((list) => {
        if (!live) return;
        setAccounts(list);
        setValid(true);
      })
      .catch(() => {
        if (live) setValid(false);
      });
    return () => {
      live = false;
    };
  }, [text, method]);

  const run = async (replaceCurrent = false): Promise<void> => {
    setReplace(false);
    setBusy(true);
    setError("");
    try {
      const done =
        method === "phrase" ? await importPhrase(text, index, password, replaceCurrent)
        : method === "key" ? await importKey(text, password, replaceCurrent)
        : await restoreLocal(await file!.text(), password, replaceCurrent);
      setText("");
      setAddress(done);
      toast(method === "file" ? "Wallet restored" : "Wallet imported", "ok");
    } catch (e) {
      if (e instanceof LocalWalletError && e.code === "has_wallet") setReplace(true);
      else if (e instanceof LocalWalletError && e.code === "seed_only") toast(ERRORS.seed_only!, "info");
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (address) {
    return (
      <Screen title="Import wallet" back={back} backLabel={backLabel}>
        <Ready address={address} password={password} />
      </Screen>
    );
  }

  const ready = method === "file" ? file !== null && password.length > 0 : valid && pwOk;

  return (
    <Screen title="Import wallet" back={back} backLabel={backLabel}>
      <Segmented<Method>
        label="Import with"
        value={method}
        onChange={(m) => { setMethod(m); setText(""); setPassword(""); setPwOk(false); }}
        options={[{ value: "phrase", label: "Phrase" }, { value: "key", label: "Private key" }, { value: "file", label: "Backup file" }]}
      />

      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (ready) void run(); }}>
        {method === "phrase" && (
          <>
            <Field label="Recovery phrase, 12 to 24 words">
              <textarea
                className={`secret-input ${valid ? "ok" : ""}`}
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                data-1p-ignore
              />
            </Field>
            <p className={`setup-count ${valid ? "ok" : ""}`}>{valid ? `${wordCount} words, checksum valid` : `${wordCount} words`}</p>
            {accounts.length > 0 && (
              <div className="list" role="radiogroup" aria-label="Account">
                {accounts.map((a, i) => (
                  <button type="button" key={a} role="radio" aria-checked={i === index} className={`row acct-pick ${i === index ? "on" : ""}`} onClick={() => setIndex(i)}>
                    <span className="row-icon"><Identicon address={a} size={30} /></span>
                    <span className="row-text"><span className="row-label">Account {i + 1}</span><span className="row-sub mono">{a.slice(0, 8)}…{a.slice(-6)}</span></span>
                    {i === index && <span className="row-chev">{Icon.check}</span>}
                  </button>
                ))}
              </div>
            )}
          </>
        )}

        {method === "key" && (
          <Field label="Private key, 64 hex characters">
            <input className={`secret-input mono ${valid ? "ok" : ""}`} type="password" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} data-1p-ignore />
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
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </Field>
          </>
        ) : (
          (valid || method === "key") && <PasswordPair value={password} onChange={(v, ok) => { setPassword(v); setPwOk(ok); }} />
        )}

        {error && <p className="msg bad">{error}</p>}
        <button className="btn lg" type="submit" disabled={!ready || busy}>
          {busy ? <Spinner /> : Icon.download}{method === "file" ? "Restore wallet" : "Import wallet"}
        </button>
      </form>

      <ReplaceSheet open={replace} onClose={() => setReplace(false)} onConfirm={() => void run(true)} />
    </Screen>
  );
}
