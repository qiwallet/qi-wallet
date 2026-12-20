import { useState, type ReactNode } from "react";
import { toast } from "../lib/feedback";
import { shortHash, when } from "../lib/format";
import { backupFile, createSeed, download, forgetSeed, loadSeed, restoreFile, seedStore, UnbackedKeyError } from "../lib/keystore";
import { keyStates } from "../lib/leanKey";
import { useStore } from "../lib/store";
import { HoldButton } from "../native/HoldButton";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Sheet } from "../native/Sheet";
import { Chip, Field, Glyph, Row, Section, Spinner } from "../native/ui";

type Props = { back: () => void; backLabel: string };

export function KeysScreen({ back, backLabel }: Props): ReactNode {
  const sealed = useStore(seedStore);
  const states = useStore(keyStates);
  const signatures = sealed ? Object.entries(states).reduce((n, [slot, s]) => (slot.startsWith(`${sealed.fingerprint}:`) ? n + s.requests : n), 0) : 0;
  const [password, setPassword] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [restorePw, setRestorePw] = useState("");
  const [busy, setBusy] = useState<"" | "create" | "backup" | "restore">("");
  const [error, setError] = useState("");
  const [confirmForget, setConfirmForget] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState(false);

  const create = async (): Promise<void> => {
    setBusy("create");
    setError("");
    try {
      await createSeed();
      toast("Quantum Key created", "ok");
    } catch {
      setError("Could not create a key on this device");
    } finally {
      setBusy("");
    }
  };

  const backup = async (): Promise<void> => {
    if (password.length < 12) return;
    setBusy("backup");
    setError("");
    try {
      const seed = await loadSeed();
      if (!seed) throw new Error("no_seed");
      download(await backupFile(seed, password), `qi-quantum-key-${new Date().toISOString().slice(0, 10)}.json`);
      setPassword("");
      toast("Backup saved", "ok");
    } catch {
      setError("Backup failed");
    } finally {
      setBusy("");
    }
  };

  // The keystore refuses to replace a different key that was never backed up; the user confirms first.
  const restore = async (replaceUnbacked = false): Promise<void> => {
    if (!file || !restorePw) return;
    setConfirmRestore(false);
    setBusy("restore");
    setError("");
    try {
      await restoreFile(file, restorePw, replaceUnbacked);
      setRestorePw("");
      setFile(null);
      toast("Quantum Key restored", "ok");
    } catch (e) {
      if (e instanceof UnbackedKeyError) setConfirmRestore(true);
      else setError("Wrong password or not a Qi key backup");
    } finally {
      setBusy("");
    }
  };

  const forget = async (): Promise<void> => {
    try {
      await forgetSeed();
      toast("Key removed from this device", "info");
    } catch {
      // The sealed key is cleared before the device key; if it is gone, the key is removed.
      if (seedStore.get()) toast("Could not remove the key", "bad");
      else toast("Key removed from this device", "info");
    } finally {
      setConfirmForget(false);
    }
  };

  return (
    <Screen title="Quantum Keys" back={back} backLabel={backLabel}>
      <section className="keycard">
        <i className="vault-lattice" aria-hidden="true" />
        <Glyph tone={sealed ? "quantum" : "info"} size={40} />
        <div>
          <b className="display">{sealed ? "Quantum Key ready" : "No Quantum Key"}</b>
          {sealed && <small className="mono">{shortHash(sealed.fingerprint)}</small>}
        </div>
        {sealed && <Chip tone={sealed.backedUp ? "accent" : "warn"}>{sealed.backedUp ? "Backed up" : "Not backed up"}</Chip>}
      </section>

      {!sealed && (
        <button className="btn lg" onClick={() => void create()} disabled={busy !== ""}>
          {busy === "create" ? <Spinner /> : Icon.key}Create Quantum Key
        </button>
      )}

      {sealed && (
        <div className="list">
          <Row icon={Icon.key} label="Created" value={when(sealed.createdAt)} />
          <Row icon={Icon.hex} label="Signatures made" value={<span className="mono">{signatures.toLocaleString("en-US")}</span>} />
          <Row icon={Icon.doc} label="Comes back with" value={sealed.fromPhrase ? "Your 24 words" : "Your backup file"} />
          <Row icon={Icon.lock} label="Stored" value="Encrypted on this device" />
        </div>
      )}

      {error && <p className="msg bad">{error}</p>}

      {sealed && (
        <Section title="Encrypted backup">
          <div className="stack">
            <Field label="Backup password, 12 characters or more">
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </Field>
            <button className="btn" onClick={() => void backup()} disabled={password.length < 12 || busy !== ""}>
              {busy === "backup" ? <Spinner /> : Icon.download}Download backup
            </button>
          </div>
        </Section>
      )}

      <Section title="Restore">
        <div className="stack">
          <label className="file-pick">
            <input type="file" accept="application/json,.json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            {Icon.doc}
            <span>{file ? file.name : "Choose backup file"}</span>
          </label>
          <Field label="Backup password">
            <input type="password" value={restorePw} onChange={(e) => setRestorePw(e.target.value)} autoComplete="current-password" />
          </Field>
          <button className="btn ghost" onClick={() => void restore()} disabled={!file || !restorePw || busy !== ""}>
            {busy === "restore" ? <Spinner /> : Icon.refresh}Restore key
          </button>
        </div>
      </Section>

      {sealed && <button className="btn quiet danger-text" onClick={() => setConfirmForget(true)}>{Icon.trash}Remove key from this device</button>}

      <Sheet open={confirmForget} onClose={() => setConfirmForget(false)} title="Remove Quantum Key">
        <div className="stack">
          <p className="sheet-lead">{sealed?.fromPhrase ? "Your 24 words or a backup file can bring this key back." : "Only your backup file can bring this key back."}</p>
          <HoldButton label="Remove key" tone="danger" onConfirm={() => void forget()} />
          <button className="btn quiet" onClick={() => setConfirmForget(false)}>Cancel</button>
        </div>
      </Sheet>

      <Sheet open={confirmRestore} onClose={() => setConfirmRestore(false)} title="Replace Quantum Key">
        <div className="stack">
          <p className="sheet-lead">The key on this device has no backup. Restoring replaces it.</p>
          <HoldButton label="Replace key" tone="danger" onConfirm={() => void restore(true)} />
          <button className="btn quiet" onClick={() => setConfirmRestore(false)}>Back up first</button>
        </div>
      </Sheet>
    </Screen>
  );
}
