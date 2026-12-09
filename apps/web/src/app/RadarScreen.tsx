import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, errorMessage, isAddress, type RadarResult } from "../lib/api";
import { accountStore } from "../lib/state";
import { useStore } from "../lib/store";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Spinner } from "../native/ui";
import { LiveFeed } from "./LiveFeed";
import { RadarReport } from "./RadarReport";

export function RadarScreen({ address }: { address: string }): ReactNode {
  const account = useStore(accountStore);
  const [input, setInput] = useState(address);
  const [data, setData] = useState<RadarResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const form = useRef<HTMLFormElement>(null);
  const seq = useRef(0);

  const run = async (raw: string): Promise<void> => {
    const a = raw.trim();
    setInput(a);
    if (!isAddress(a)) {
      setError("That is not a valid address");
      return;
    }
    const id = ++seq.current;
    setError("");
    setLoading(true);
    setData(null);
    form.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      const r = await api.radar(a);
      if (id === seq.current) setData(r);
    } catch (e) {
      if (id === seq.current) setError(errorMessage(e));
    } finally {
      if (id === seq.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (address) void run(address);
  }, [address]);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    void run(input);
  };

  const paste = async (): Promise<void> => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) void run(text);
    } catch {
      setError("Paste is not allowed here");
    }
  };

  return (
    <Screen title="Quantum Radar">
      <form className="radar-search" ref={form} onSubmit={submit} noValidate>
        <label className="search">
          {Icon.radar}
          <input className="mono" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Paste any address" spellCheck={false} autoCapitalize="off" aria-label="Address to check" />
          <button type="button" className="search-clear" onClick={() => void paste()} aria-label="Paste">{Icon.paste}</button>
        </label>
        <div className="row-actions">
          <button type="submit" className="btn" disabled={loading}>{loading ? <Spinner /> : Icon.radar}Check</button>
          {account && <button type="button" className="btn ghost" onClick={() => void run(account)}>My address</button>}
        </div>
      </form>
      {error && <p className="msg bad">{error}</p>}
      {loading && (
        <div className="radar-scan" role="status">
          <span className="sweep" aria-hidden="true"><i /></span>
          Scanning
        </div>
      )}
      {data && <RadarReport data={data} />}
      <LiveFeed onPick={(a) => void run(a)} />
    </Screen>
  );
}
