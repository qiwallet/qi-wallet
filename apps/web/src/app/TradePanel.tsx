import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, errorMessage, type LaunchpadQuote, type LaunchpadTokenDetail, type TradeSide } from "../lib/api";
import { toast } from "../lib/feedback";
import { fmtEth, fmtUnits, parseAmount, safeBig } from "../lib/format";
import { record, type TradeItem } from "../lib/history";
import { navigate } from "../lib/router";
import { refreshBalances } from "../lib/session";
import { setSetting, settings } from "../lib/state";
import { useStore } from "../lib/store";
import { sendTx, waitReceipt, walletError, type Hex } from "../lib/wallet";
import { connectOrHelp } from "../native/Connect";
import { HoldButton } from "../native/HoldButton";
import { useDebounced } from "../native/hooks";
import { Glyph, Segmented, Spinner } from "../native/ui";
import type { CheckState } from "./parts";
import { shieldOn } from "./shield";

const BUY_PRESETS = ["0.001", "0.005", "0.01", "0.05"];
const SELL_PRESETS = [25, 50, 100];
const SLIPPAGE = [50, 100, 300, 500];

type Props = {
  token: LaunchpadTokenDetail;
  /** The raw Quantum Check state; with Quantum Shield on, only "pass" lets a buy through. */
  check: CheckState;
  onRescan?: () => void;
  rescanning?: boolean;
  decimals: number;
  tokenBalance: bigint;
  ethBalance: bigint | null;
  account: Hex | null;
  onTraded?: () => void;
};

export function TradePanel({ token, check, onRescan, rescanning = false, decimals, tokenBalance, ethBalance, account, onTraded }: Props): ReactNode {
  const { slippageBps } = useStore(settings);
  const [side, setSide] = useState<TradeSide>("buy");
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<{ key: string; q: LaunchpadQuote } | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [slipOpen, setSlipOpen] = useState(false);
  const seq = useRef(0);

  const inDecimals = side === "buy" ? 18 : decimals;
  const raw = parseAmount(amount, inDecimals);
  const key = useDebounced(raw ? `${side}:${raw}:${slippageBps}` : "", 400);
  const guarded = useStore(shieldOn);
  // Fail closed: a REJECT or a check that could not finish blocks buying. Selling is never blocked.
  const buyBlocked = guarded && side === "buy" && (check === "reject" || check === "error");
  const buyWaiting = guarded && side === "buy" && check === "pending";
  const short = raw !== null && (side === "buy" ? ethBalance !== null && raw > ethBalance : raw > tokenBalance);

  useEffect(() => {
    setQuote(null);
    setError("");
    if (!key || buyBlocked) return;
    const [s, a, slip] = key.split(":");
    const id = ++seq.current;
    setQuoting(true);
    api.launchpadQuote({ token: token.address, side: s as TradeSide, amount: a!, slippageBps: Number(slip) })
      .then((q) => { if (id === seq.current) setQuote({ key, q }); })
      .catch((e) => { if (id === seq.current) setError(errorMessage(e)); })
      .finally(() => { if (id === seq.current) setQuoting(false); });
  }, [key, token.address, buyBlocked]);

  const switchSide = (s: TradeSide): void => {
    setSide(s);
    setAmount("");
  };

  const setPct = (pct: number): void => {
    if (tokenBalance === 0n) return;
    setAmount(fmtUnits((tokenBalance * BigInt(pct)) / 100n, decimals, decimals).replace(/,/g, ""));
  };

  const execute = async (): Promise<void> => {
    if (!account || !raw) return;
    if (guarded && side === "buy" && check !== "pass") return;
    setBusy(true);
    setError("");
    try {
      const res = await api.launchpadSwap({ token: token.address, side, amount: raw.toString(), recipient: account, slippageBps });
      let swapHash: Hex | null = null;
      for (const step of res.steps) {
        setProgress(step.label === "swap" ? "Confirm the trade in your wallet" : "Confirm the approval in your wallet");
        const hash = await sendTx({ from: account, to: step.to as Hex, data: step.data as Hex, value: safeBig(step.value) });
        if (step.label === "swap") {
          swapHash = hash;
          continue;
        }
        setProgress("Waiting for the approval");
        const r = await waitReceipt(hash);
        if (r?.status !== "0x1") throw new Error("reverted");
      }
      record<TradeItem>({
        kind: "trade",
        account,
        status: "pending",
        side,
        token: token.address,
        symbol: token.symbol,
        decimals,
        amountIn: raw.toString(),
        amountOut: res.amountOut,
        hash: swapHash,
      });
      toast(side === "buy" ? `Buying ${token.symbol}` : `Selling ${token.symbol}`, "ok");
      setAmount("");
      window.setTimeout(() => {
        void refreshBalances({ fresh: true });
        onTraded?.();
      }, 4000);
    } catch (e) {
      setError(e instanceof Error && e.message === "reverted" ? "The approval failed" : walletError(e));
    } finally {
      setProgress("");
      setBusy(false);
    }
  };

  const q = quote && quote.key === key ? quote.q : null;
  const outDecimals = side === "buy" ? decimals : 18;
  const outSymbol = side === "buy" ? token.symbol : "ETH";

  return (
    <section className="trade-panel">
      <Segmented label="Side" value={side} onChange={switchSide} options={[{ value: "buy", label: "Buy" }, { value: "sell", label: "Sell" }]} />
      <label className="amount-field">
        <input className="mono" inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label={side === "buy" ? "Amount in ETH" : `Amount in ${token.symbol}`} />
        <span>{side === "buy" ? "ETH" : token.symbol}</span>
      </label>
      <div className="chips">
        {side === "buy"
          ? BUY_PRESETS.map((p) => <button key={p} className={`chip-btn ${amount === p ? "on" : ""}`} onClick={() => setAmount(p)}>{p}</button>)
          : SELL_PRESETS.map((p) => <button key={p} className="chip-btn" onClick={() => setPct(p)} disabled={tokenBalance === 0n}>{p}%</button>)}
      </div>
      <div className="balance-line mono">
        {side === "buy"
          ? ethBalance !== null && <>Balance {fmtEth(ethBalance)} ETH</>
          : <>Balance {fmtUnits(tokenBalance, decimals, 4)} {token.symbol}</>}
      </div>

      {buyBlocked && (
        <div className="blocked-line">
          <Glyph tone="blocked" size={18} />
          <span>{check === "error" ? "Quantum Check could not finish" : "Quantum Shield blocked buying this token"}</span>
          {check === "error" && onRescan && (
            <button className="link-btn" onClick={onRescan} disabled={rescanning} aria-busy={rescanning}>{rescanning ? "Scanning" : "Scan again"}</button>
          )}
          <button className="link-btn" onClick={() => navigate("/app/shield")}>Manage</button>
        </div>
      )}

      {(q || quoting) && !buyBlocked && (
        <div className={`quote ${quoting ? "loading" : ""}`}>
          {quoting && !q ? <><Spinner />Getting a quote</> : q && (
            <>
              <div><span>You receive</span><b className="mono">~{fmtUnits(q.amountOut, outDecimals, 6)} {outSymbol}</b></div>
              <div><span>Minimum</span><b className="mono">{fmtUnits(q.minAmountOut, outDecimals, 6)} {outSymbol}</b></div>
              {q.feeBps !== null && <div><span>Trading fee</span><b className={`mono ${q.feeBps > 500 ? "t-warn" : ""}`}>{(q.feeBps / 100).toFixed(2)}%</b></div>}
              {q.priceImpactBps !== null && <div><span>Price impact</span><b className={`mono ${q.priceImpactBps > 500 ? "t-warn" : ""}`}>{(q.priceImpactBps / 100).toFixed(2)}%</b></div>}
            </>
          )}
        </div>
      )}

      <div className="slip">
        <button className="link-btn" onClick={() => setSlipOpen((v) => !v)} aria-expanded={slipOpen}>Slippage {(slippageBps / 100).toString()}%</button>
        {slipOpen && (
          <div className="chips">
            {SLIPPAGE.map((s) => (
              <button key={s} className={`chip-btn ${slippageBps === s ? "on" : ""}`} onClick={() => { setSetting("slippageBps", s); setSlipOpen(false); }}>{s / 100}%</button>
            ))}
          </div>
        )}
      </div>

      {short && <p className="msg bad">Insufficient balance</p>}
      {error && <p className="msg bad">{error}</p>}
      {progress && <p className="msg"><Spinner />{progress}</p>}

      {account ? (
        <HoldButton
          label={side === "buy" ? `Buy ${token.symbol}` : `Sell ${token.symbol}`}
          onConfirm={() => void execute()}
          busy={busy}
          disabled={!q || quoting || short || buyBlocked || buyWaiting}
        />
      ) : (
        <button className="btn lg" onClick={() => void connectOrHelp()}>Connect wallet to trade</button>
      )}
    </section>
  );
}
