import { useEffect, useState, type ReactNode } from "react";
import { copyText, toast } from "../lib/feedback";
import { download } from "../lib/keystore";
import { backupLocal, localLocked, localRecord, LOCAL_WALLET_ID, lockLocal, LocalWalletError, removeLocal, revealLocal } from "../lib/localwallet";
import { connectWallet } from "../lib/session";
import { accountStore } from "../lib/state";
import { useStore } from "../lib/store";
import { walletError } from "../lib/wallet";
import { HoldButton } from "./HoldButton";
import { Icon } from "./icons";
import { Sheet } from "./Sheet";
import { Chip, Field, Row, Spinner } from "./ui";

type Open = "reveal" | "backup" | "remove" | null;

/** Settings rows for the wallet that lives in this app. Renders nothing when there is none. */
export function LocalWalletRows(): ReactNode {
  const record = useStore(localRecord);
  const locked = useStore(localLocked);
  const account = useStore(accountStore);
  const [open, setOpen] = useState<Open>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [secret, setSecret] = useState<{ kind: "phrase" | "key"; secret: string } | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    setPassword("");
    setError("");
    setSecret(null);
    setVisible(false);
  }, [open]);

  if (!record) return null;
  const active = account === record.address;

  const fail = (e: unknown): void => setError(e instanceof LocalWalletError && e.code === "wrong_password" ? "Wrong password" : "Something went wrong");

  const reveal = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      setSecret(await revealLocal(password));
      setPassword("");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const backup = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      download(await backupLocal(password), `qi-wallet-backup-${new Date().toISOString().slice(0, 10)}.json`);
      toast("Backup saved", "ok");
      setOpen(null);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const use = async (): Promise<void> => {
    try {
      await connectWallet(LOCAL_WALLET_ID);
      toast("Using Qi Wallet on this device", "ok");
    } catch (e) {
      toast(walletError(e), "bad");
    }
  };

  const copySecret = (): void => {
    if (!secret) return;
    void copyText(secret.secret, secret.kind === "phrase" ? "Phrase copied" : "Key copied");
    window.setTimeout(() => void navigator.clipboard?.writeText("").catch(() => undefined), 60_000);
  };

  const label = record.kind === "phrase" ? "Show recovery phrase" : "Show private key";

  return (
    <>
      <div className="list">
        {!active && <Row icon={Icon.wallet} label="Use Qi Wallet on this device" sub={`${record.address.slice(0, 8)}…${record.address.slice(-6)}`} onClick={() => void use()} />}
        {active && <Row icon={Icon.lock} label="Wallet key" value={locked ? <Chip tone="muted">Locked</Chip> : <Chip tone="accent">Unlocked</Chip>} onClick={locked ? undefined : () => { lockLocal(); toast("Wallet locked", "info"); }} chevron={false} />}
        <Row icon={Icon.eye} label={label} onClick={() => setOpen("reveal")} />
        <Row icon={Icon.download} label="Download backup file" value={record.backedUp ? undefined : <Chip tone="warn">Not saved</Chip>} onClick={() => setOpen("backup")} />
        <Row icon={Icon.trash} label={<span className="danger-text">Remove from this device</span>} onClick={() => setOpen("remove")} chevron={false} />
      </div>

      <Sheet open={open === "reveal"} onClose={() => setOpen(null)} title={label}>
        {secret ? (
          <div className="stack">
            {secret.kind === "phrase" ? (
              <div className={`phrase-grid ${visible ? "shown" : ""}`}>
                {secret.secret.split(" ").map((w, i) => <span key={i} className="phrase-word" style={{ ["--i" as string]: i }}><i>{i + 1}</i>{w}</span>)}
              </div>
            ) : (
              <pre className={`sign-text ${visible ? "" : "blurred"}`}>{secret.secret}</pre>
            )}
            <button
              className="btn ghost"
              onPointerDown={() => setVisible(true)}
              onPointerUp={() => setVisible(false)}
              onPointerLeave={() => setVisible(false)}
              onKeyDown={(e) => { if (e.key === " " || e.key === "Enter") setVisible(true); }}
              onKeyUp={() => setVisible(false)}
            >
              {Icon.eye}Hold to show
            </button>
            <button className="btn quiet" onClick={copySecret}>{Icon.copy}Copy</button>
          </div>
        ) : (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); if (password) void reveal(); }}>
            <Field label="Wallet password">
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </Field>
            {error && <p className="msg bad">{error}</p>}
            <button className="btn lg" type="submit" disabled={!password || busy}>{busy ? <Spinner /> : Icon.lock}Continue</button>
          </form>
        )}
      </Sheet>

      <Sheet open={open === "backup"} onClose={() => setOpen(null)} title="Download backup file">
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (password) void backup(); }}>
          <p className="sheet-lead">The file holds the wallet and this device's Quantum key, sealed with your wallet password.</p>
          <Field label="Wallet password">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </Field>
          {error && <p className="msg bad">{error}</p>}
          <button className="btn lg" type="submit" disabled={!password || busy}>{busy ? <Spinner /> : Icon.download}Download</button>
        </form>
      </Sheet>

      <Sheet open={open === "remove"} onClose={() => setOpen(null)} title="Remove wallet">
        <div className="stack">
          <p className="sheet-lead">Only the recovery phrase{record.kind === "key" ? ", the private key" : ""} or a backup file can bring this wallet back.</p>
          <HoldButton label="Remove wallet" tone="danger" onConfirm={() => { removeLocal(); setOpen(null); toast("Wallet removed from this device", "info"); }} />
          <button className="btn quiet" onClick={() => setOpen(null)}>Cancel</button>
        </div>
      </Sheet>
    </>
  );
}
