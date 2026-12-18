import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, errorMessage, isAddress, type RadarResult } from "../lib/api";
import { accountStore } from "../lib/state";
import { useStore } from "../lib/store";
import { Icon } from "../native/icons";
import { Identicon } from "../native/Identicon";
import { Screen } from "../native/Screen";
import { Skeleton, Spinner } from "../native/ui";
import { BlockTicker, KIND, LiveFeed, LivePill, useLive } from "./LiveFeed";
import { networkNodes, RadarReport, RadarVerdict } from "./RadarReport";
import { RadarScope } from "./RadarScope";

export function RadarScreen({ address }: { address: string }): ReactNode {
  const account = useStore(accountStore);
  const [input, setInput] = useState(address);
  const [data, setData] = useState<RadarResult | null>(null);
  const [target, setTarget] = useState("");
  const [error, setError] = useState("");
  const top = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const live = useLive();
  const blips = useMemo(() => live.rows.map((r) => ({ id: r.id, address: r.from, tone: KIND[r.kind].tone })), [live.rows]);
  const loading = target !== "";

  const run = async (raw: string): Promise<void> => {
    const a = raw.trim();
    setInput(a);
    if (!isAddress(a)) {
      setError("That is not a valid address");
      return;
    }
    const id = ++seq.current;
    setError("");
    setTarget(a);
    setData(null);
    top.current?.closest(".scr-body")?.scrollTo({ top: 0, behavior: "smooth" });
    try {
      const r = await api.radar(a);
      if (id === seq.current) setData(r);
    } catch (e) {
      if (id === seq.current) setError(errorMessage(e));
    } finally {
      if (id === seq.current) setTarget("");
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

  const reset = (): void => {
    seq.current += 1;
    setData(null);
    setInput("");
    setError("");
  };

  return (
    <Screen title="Quantum Radar">
      <div className="radar-hero" ref={top}>
        <RadarScope blips={blips} nodes={data ? networkNodes(data) : undefined} scanning={loading} onPick={(a) => void run(a)}>
          {loading ? (
            <><Identicon address={target} size={56} /><small role="status">Scanning</small></>
          ) : data ? (
            <Identicon address={data.address} size={64} />
          ) : (
            <>{live.tick ? <BlockTicker {...live.tick} /> : <Skeleton w={84} h={16} />}<LivePill offline={live.offline} /></>
          )}
        </RadarScope>
        {data && <RadarVerdict data={data} />}
        <form className="radar-search" onSubmit={submit} noValidate>
          <label className="search">
            {Icon.search}
            <input className="mono" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Paste any address" spellCheck={false} autoCapitalize="off" autoComplete="off" aria-label="Address to check" />
            {input
              ? <button type="button" className="search-clear" onClick={reset} aria-label="Clear">{Icon.close}</button>
              : <button type="button" className="mind-tool" onClick={() => void paste()}>{Icon.paste}Paste</button>}
          </label>
          <div className="row-actions">
            <button type="submit" className="btn" disabled={loading}>{loading ? <Spinner /> : Icon.radar}Check</button>
            {account && <button type="button" className="btn ghost" disabled={loading} onClick={() => void run(account)}>My address</button>}
          </div>
        </form>
      </div>
      {error && <p className="msg bad" role="alert">{error}</p>}
      {data && <RadarReport data={data} own={account !== null && account.toLowerCase() === data.address.toLowerCase()} />}
      <LiveFeed live={live} onPick={(a) => void run(a)} />
    </Screen>
  );
}
