import { useState, type ReactNode } from "react";
import { Icon } from "../../../web/src/native/icons";
import { Field, Spinner } from "../../../web/src/native/ui";
import { call, errorText } from "./client";

export function Unlock({ children }: { children?: ReactNode }): ReactNode {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (): Promise<void> => {
    if (!password || busy) return;
    setBusy(true);
    setError("");
    try {
      await call("unlock", { password });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="unlock">
      <img src="/brand/app-icon-192.png" alt="" width={72} height={72} />
      <h1 className="display">Unlock Qi Wallet</h1>
      <form className="stack wide" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Wallet password">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
        </Field>
        {error && <p className="msg bad">{error}</p>}
        <button className="btn lg" type="submit" disabled={!password || busy}>{busy ? <Spinner /> : Icon.lock}Unlock</button>
        {children}
      </form>
    </main>
  );
}
