import { useState, type ReactNode } from "react";
import { verifyPasskey } from "../lib/passkey";
import { lockStore, passkeyStore } from "../lib/state";
import { useStore } from "../lib/store";
import { Icon } from "./icons";

export function LockScreen(): ReactNode {
  const rec = useStore(passkeyStore);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const unlock = async (): Promise<void> => {
    if (!rec) {
      lockStore.set(false);
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (await verifyPasskey(rec)) lockStore.set(false);
      else setError("Passkey not verified");
    } catch {
      setError("Unlock canceled");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lock" role="dialog" aria-modal="true" aria-label="Qi Wallet is locked">
      <img src="/brand/app-icon-192.png" alt="" width="84" height="84" />
      <b className="display">Qi Wallet is locked</b>
      <button className="btn lg" onClick={() => void unlock()} disabled={busy}>
        {Icon.passkey}
        {busy ? "Waiting for passkey" : "Unlock with passkey"}
      </button>
      {error && <p className="lock-err">{error}</p>}
    </div>
  );
}
