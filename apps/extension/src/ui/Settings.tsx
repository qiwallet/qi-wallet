import { useState, type ReactNode } from "react";
import { HoldButton } from "../../../web/src/native/HoldButton";
import { Icon } from "../../../web/src/native/icons";
import { Field, Row, Segmented, Switch } from "../../../web/src/native/ui";
import { API_ORIGIN, AUTO_LOCK_CHOICES, chainName, MAINNET, TESTNET } from "../shared/config";
import type { Snapshot } from "../shared/protocol";
import { backupName, call, downloadText, errorText } from "./client";
import { Head } from "./Money";

const open = (path: string): void => void chrome.tabs.create({ url: `${API_ORIGIN}${path}` });

export function Backup({ kind, back }: { kind: Snapshot["kind"]; back: () => void }): ReactNode {
  const [password, setPassword] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const what = kind === "phrase" ? "recovery phrase" : "private key";

  const act = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async (): Promise<void> => downloadText(await call("backup", { password }), backupName());
  const reveal = async (): Promise<void> => {
    setSecret((await call("reveal", { password })).secret);
    setPassword("");
  };

  return (
    <>
      <Head title="Backup" back={back} />
      <div className="body stack">
        {secret === null ? (
          <>
            <p className="lead">Anyone with your {what} controls the wallet. The backup file stays sealed with your password.</p>
            <Field label="Wallet password">
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </Field>
            {error && <p className="msg bad">{error}</p>}
            <button className="btn lg" disabled={!password || busy} onClick={() => void act(save)}>{Icon.download}Download backup file</button>
            <HoldButton label={`Show ${what}`} tone="danger" busy={busy} disabled={!password} onConfirm={() => void act(reveal)} />
          </>
        ) : kind === "phrase" ? (
          <div className="phrase-grid shown">
            {secret.split(" ").map((w, i) => <span key={i} className="phrase-word" style={{ ["--i" as string]: i }}><i>{i + 1}</i>{w}</span>)}
          </div>
        ) : (
          <pre className="sign-text">{secret}</pre>
        )}
      </div>
    </>
  );
}

export function Settings({ state, back, backup }: { state: Snapshot; back: () => void; backup: () => void }): ReactNode {
  const [removing, setRemoving] = useState(false);
  return (
    <>
      <Head title="Settings" back={back} />
      <div className="body stack">
        <div className="list">
          <Row icon={Icon.shield} label="Quantum Shield" sub="Stops dangerous requests" value={<Switch label="Quantum Shield" checked={state.shield} onChange={(on) => void call("shield", { on })} />} />
        </div>
        <div className="stack tight">
          <span className="field-label">Network</span>
          <Segmented label="Network" value={state.chainId} onChange={(chainId) => void call("chain", { chainId })} options={[{ value: MAINNET, label: "Mainnet" }, { value: TESTNET, label: "Testnet" }]} />
        </div>
        <div className="stack tight">
          <span className="field-label">Lock after</span>
          <Segmented label="Lock after" value={state.autoLockMinutes} onChange={(minutes) => void call("autoLock", { minutes })} options={AUTO_LOCK_CHOICES.map((m) => ({ value: m, label: `${m} min` }))} />
        </div>
        <div className="stack tight">
          <span className="field-label">Connected sites</span>
          <div className="list">
            {state.sites.length === 0 && <Row label="None" />}
            {state.sites.map((s) => (
              <Row key={s.origin} icon={Icon.globe} label={new URL(s.origin).host} sub={chainName(s.chainId)} value={<button className="link-btn" onClick={() => void call("forget", { origin: s.origin })}>Disconnect</button>} />
            ))}
          </div>
        </div>
        <div className="list">
          <Row icon={Icon.key} label="Backup" sub={state.backedUp ? "Backup file saved" : "Recovery and backup file"} onClick={backup} />
          <Row icon={Icon.external} label="Open Qi Wallet app" onClick={() => open("/app")} />
          <Row icon={Icon.doc} label="Privacy Policy" onClick={() => open("/legal/privacy")} />
          <Row icon={Icon.trash} label={<span className="danger-text">Remove wallet</span>} onClick={() => setRemoving(!removing)} />
        </div>
        {removing && (
          <section className="panel stack">
            <p className="lead">Only its recovery phrase, private key or backup file brings it back.</p>
            <HoldButton label="Remove wallet" tone="danger" onConfirm={() => void call("remove", null)} />
          </section>
        )}
      </div>
    </>
  );
}
