import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, errorMessage, type BridgeQuote } from "../lib/api";
import { toast } from "../lib/feedback";
import { fmtEth, parseAmount, safeBig, shortAddr } from "../lib/format";
import { history, record, type BridgeItem } from "../lib/history";
import { useStore } from "../lib/store";
import { LOCAL_CHAINS } from "../lib/localwallet";
import { CHAIN, isLocalChosen, ORIGINS, sendTx, switchChain, waitReceipt, walletError, type Hex, type OriginId } from "../lib/wallet";
import { HoldButton } from "../native/HoldButton";
import { Identicon } from "../native/Identicon";
import { Icon } from "../native/icons";
import { Sheet } from "../native/Sheet";
import { useDebounced } from "../native/hooks";
import { Chip, Section, Spinner } from "../native/ui";
import { ActivityList } from "./Activity";

const PRESETS = ["0.01", "0.05", "0.1"];

export function SwapSheet({ open, onClose, account }: { open: boolean; onClose: () => void; account: Hex }): ReactNode {
  const [origin, setOrigin] = useState<OriginId>(42161);
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<{ q: BridgeQuote; at: number; key: string } | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const all = useStore(history);
  const bridges = useMemo(() => all.filter((i) => i.kind === "bridge"), [all]);
  const wei = parseAmount(amount);
  const key = useDebounced(wei ? `${origin}:${wei}` : "", 450);
  const seq = useRef(0);

  const fetchQuote = async (k: string): Promise<BridgeQuote | null> => {
    const [o, w] = k.split(":");
    const id = ++seq.current;
    setQuoting(true);
    setError("");
    try {
      const q = await api.bridgeQuote({ originChainId: Number(o), amount: w!, user: account, recipient: account });
      if (id === seq.current) setQuote({ q, at: Date.now(), key: k });
      return q;
    } catch (e) {
      if (id === seq.current) {
        setQuote(null);
        setError(errorMessage(e));
      }
      return null;
    } finally {
      if (id === seq.current) setQuoting(false);
    }
  };

  useEffect(() => {
    if (!open || !key) {
      setQuote(null);
      return;
    }
    void fetchQuote(key);
  }, [key, open, account]);

  const live = quote && wei && quote.key === `${origin}:${wei}` ? quote : null;

  const execute = async (): Promise<void> => {
    if (!wei || !live) return;
    setBusy(true);
    setError("");
    const q = Date.now() - live.at > 45_000 ? await fetchQuote(live.key) : live.q;
    if (!q) {
      setBusy(false);
      return;
    }
    let originTx: string | null = null;
    try {
      for (const [i, step] of q.steps.entries()) {
        setProgress(q.steps.length > 1 ? `Step ${i + 1} of ${q.steps.length}: confirm in wallet` : "Confirm in wallet");
        const hash = await sendTx({ from: account, to: step.to as Hex, data: step.data as Hex, value: safeBig(step.value), chainId: step.chainId });
        originTx ??= hash;
        if (i < q.steps.length - 1) {
          setProgress("Waiting for confirmation");
          const r = await waitReceipt(hash);
          if (r?.status !== "0x1") throw new Error("reverted");
        }
      }
      record<BridgeItem>({
        kind: "bridge",
        account,
        status: "pending",
        originChainId: origin,
        amountWei: wei.toString(),
        amountOutWei: q.amountOut,
        feeWei: q.feeWei,
        requestId: q.requestId,
        originTx,
        destinationTx: null,
        bridge: "waiting",
      });
      toast("Bridge started", "ok");
      setAmount("");
      setQuote(null);
    } catch (e) {
      setError(walletError(e));
    } finally {
      await switchChain(CHAIN.id).catch(() => undefined);
      setProgress("");
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Quantum Swap" accessory={<Chip tone="accent">Bridge in</Chip>}>
      <div className="stack">
        <div className="field-label">From</div>
        <div className="origins" role="radiogroup" aria-label="Origin network">
          {ORIGINS.filter((o) => !isLocalChosen() || LOCAL_CHAINS.includes(o.id)).map((o) => (
            <button key={o.id} role="radio" aria-checked={o.id === origin} className={`origin ${o.id === origin ? "on" : ""}`} onClick={() => setOrigin(o.id)}>
              <span className="origin-mono" aria-hidden="true">{o.name.charAt(0)}</span>
              {o.name}
            </button>
          ))}
        </div>
        <div className="to-row">
          <Identicon address={account} size={32} />
          <span><small>To your wallet</small><b className="mono">{shortAddr(account)}</b></span>
          <span className="to-arrow">{Icon.receive}</span>
        </div>
        <label className="amount-field">
          <input className="mono" inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount in ETH" />
          <span>ETH</span>
        </label>
        <div className="chips">
          {PRESETS.map((p) => <button key={p} className={`chip-btn ${amount === p ? "on" : ""}`} onClick={() => setAmount(p)}>{p}</button>)}
        </div>
        {amount && !wei && <p className="msg bad">Enter a valid amount</p>}
        {quoting && <div className="quote loading"><Spinner />Getting a quote</div>}
        {live && !quoting && (
          <div className="quote">
            <div><span>You receive</span><b className="mono">{fmtEth(live.q.amountOut, 6)} ETH</b></div>
            <div><span>Fee</span><b className="mono">{fmtEth(live.q.feeWei, 6)} ETH</b></div>
            {live.q.etaSeconds !== null && <div><span>Time</span><b className="mono">~{Math.max(1, Math.round(live.q.etaSeconds / 60))} min</b></div>}
          </div>
        )}
        {error && <p className="msg bad">{error}</p>}
        {progress && <p className="msg"><Spinner />{progress}</p>}
        <HoldButton label="Bridge in" onConfirm={() => void execute()} disabled={!live || quoting} busy={busy} />
        {bridges.length > 0 && (
          <Section title="Bridge history">
            <ActivityList items={bridges} limit={6} />
          </Section>
        )}
      </div>
    </Sheet>
  );
}
