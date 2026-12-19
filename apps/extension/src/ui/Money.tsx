import { useState, type ReactNode } from "react";
import { encodeFunctionData, erc20Abi, formatUnits, getAddress, isAddress, toHex } from "viem";
import { describe } from "../../../web/src/app/codes";
import { copyText } from "../../../web/src/lib/feedback";
import { ago, fmtEth, fmtUnits, parseAmount, safeBig } from "../../../web/src/lib/format";
import { Icon } from "../../../web/src/native/icons";
import { QrCode } from "../../../web/src/native/QrCode";
import { Empty, Field, GroupedAddress, Spinner } from "../../../web/src/native/ui";
import { chainName, txUrl } from "../shared/config";
import type { HistoryItem } from "../shared/protocol";
import { call, errorText } from "./client";
import { feeReserve, type Asset } from "./data";

export function Head({ title, back }: { title: string; back: () => void }): ReactNode {
  return <header className="head"><button className="icon-btn" onClick={back} aria-label="Back">{Icon.back}</button><h1>{title}</h1></header>;
}

export function Send({ address, assets, back }: { address: string; assets: Asset[]; back: () => void }): ReactNode {
  const [pick, setPick] = useState(0);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const asset = assets[pick] ?? assets[0]!;
  const raw = parseAmount(amount, asset.decimals);
  const recipient = isAddress(to.trim(), { strict: false }) ? getAddress(to.trim()) : null;
  const short = raw !== null && raw > asset.balance;

  const max = async (): Promise<void> => {
    setError("");
    try {
      const keep = asset.address ? 0n : await feeReserve();
      setAmount(formatUnits(asset.balance > keep ? asset.balance - keep : 0n, asset.decimals));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const send = async (): Promise<void> => {
    if (!raw || !recipient || short) return;
    setBusy(true);
    setError("");
    const tx = asset.address
      ? { from: address, to: asset.address, value: "0x0", data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient, raw] }) }
      : { from: address, to: recipient, value: toHex(raw), data: "0x" };
    try {
      await call("request", { method: "eth_sendTransaction", params: [tx] });
      back();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Head title="Send" back={back} />
      <form className="body stack" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Field label="Asset">
          <select value={pick} onChange={(e) => { setPick(Number(e.target.value)); setAmount(""); }}>
            {assets.map((a, i) => <option key={a.address ?? "eth"} value={i}>{a.symbol} ({fmtUnits(a.balance, a.decimals, 5)})</option>)}
          </select>
        </Field>
        <Field label="Recipient">
          <input className="mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x" spellCheck={false} autoComplete="off" />
        </Field>
        {recipient && <GroupedAddress address={recipient} />}
        <Field label={`Amount in ${asset.symbol}`}>
          <span className="with-btn">
            <input className="mono" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.0" />
            <button type="button" className="chip-btn" onClick={() => void max()}>Max</button>
          </span>
        </Field>
        {short && <p className="msg bad">Insufficient balance</p>}
        {error && <p className="msg bad">{error}</p>}
        <button className="btn lg" type="submit" disabled={!raw || !recipient || short || busy}>{busy ? <Spinner /> : Icon.share}Review</button>
      </form>
    </>
  );
}

export function Receive({ address, chainId, back }: { address: string; chainId: number; back: () => void }): ReactNode {
  return (
    <>
      <Head title="Receive" back={back} />
      <div className="body stack center-items">
        <span className="field-label">{chainName(chainId)}</span>
        <div className="qr-box"><QrCode value={`ethereum:${address}@${chainId}`} label="Wallet address QR code" /></div>
        <GroupedAddress address={address} />
        <button className="btn lg" onClick={() => void copyText(address, "Address copied")}>{Icon.copy}Copy address</button>
      </div>
    </>
  );
}

export function Activity({ history, back }: { history: HistoryItem[]; back: () => void }): ReactNode {
  return (
    <>
      <Head title="Activity" back={back} />
      <div className="body">
        {history.length === 0 ? <Empty icon={Icon.feed} title="Nothing sent yet" /> : (
          <div className="list">
            {history.map((h) => {
              const value = safeBig(h.value);
              return (
                <a key={h.hash} className="row" href={txUrl(h.chainId, h.hash) ?? undefined} target="_blank" rel="noreferrer">
                  <span className="row-text">
                    <span className="row-label wrap">{describe(h.code, h.params)}</span>
                    <span className="row-sub">{chainName(h.chainId)}, {ago(h.at)} ago</span>
                  </span>
                  {value > 0n && <span className="row-value mono">{fmtEth(value)} ETH</span>}
                  <span className="row-chev">{Icon.external}</span>
                </a>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
