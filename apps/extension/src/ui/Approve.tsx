import { useEffect, useRef, useState, type ReactNode } from "react";
import { describe } from "../../../web/src/app/codes";
import { fmtEth, fmtUnits, safeBig, shortAddr } from "../../../web/src/lib/format";
import { HoldButton } from "../../../web/src/native/HoldButton";
import { Icon } from "../../../web/src/native/icons";
import { Identicon } from "../../../web/src/native/Identicon";
import { Glyph, GroupedAddress, Row, VERDICT_WORD } from "../../../web/src/native/ui";
import { chainName, INTERNAL } from "../shared/config";
import type { Pending, Snapshot } from "../shared/protocol";
import { call, errorText } from "./client";
import { tokenInfo } from "./data";
import { Unlock } from "./Unlock";

/** After an unlock the request itself still follows, once its fee has been read. */
const CLOSE_AFTER_UNLOCK_MS = 4_000;
const CLOSE_AFTER_MS = 250;

const hostOf = (origin: string): string => (origin === INTERNAL ? "Qi Wallet" : new URL(origin).host);

type Tx = { to?: string; value?: string; data?: string; gas?: string; maxFeePerGas?: string };
type Typed = { primaryType?: unknown; domain?: { name?: unknown; verifyingContract?: unknown }; message?: unknown };

/** The amount in the token's own units, once its decimals have been read. */
function TokenAmount({ p }: { p: Pending }): ReactNode {
  const intent = p.verdict?.result.intent;
  const token = intent && "token" in intent && "amount" in intent && intent.token && intent.amount && intent.amount !== "unlimited" ? { address: intent.token, amount: intent.amount } : null;
  const [info, setInfo] = useState<{ symbol: string; decimals: number } | null>(null);
  useEffect(() => {
    if (token) tokenInfo(p.chainId, token.address).then(setInfo, () => undefined);
  }, [token?.address, p.chainId]);
  if (!token || !info) return null;
  return <Row icon={Icon.currency} label="Token amount" value={<span className="mono">{fmtUnits(token.amount, info.decimals, 6)} {info.symbol}</span>} />;
}

function Details({ p }: { p: Pending }): ReactNode {
  const review = p.review;
  if (!review) return null;
  const network = <Row icon={Icon.network} label="Network" value={chainName(p.chainId)} />;
  if (review.kind === "transaction") {
    const tx = review.payload as Tx;
    return (
      <>
        {tx.to && <div className="panel stack tight"><span className="field-label">To</span><GroupedAddress address={tx.to} /></div>}
        <div className="list">
          {network}
          <TokenAmount p={p} />
          <Row icon={Icon.currency} label="ETH amount" value={<span className="mono">{fmtEth(safeBig(tx.value))} ETH</span>} />
          <Row icon={Icon.hold} label="Network fee, at most" value={<span className="mono">{fmtEth(safeBig(tx.gas) * safeBig(tx.maxFeePerGas), 6)} ETH</span>} />
          {tx.data && tx.data !== "0x" && <Row icon={Icon.doc} label="Contract call" value={<span className="mono">{tx.data.slice(0, 10)}</span>} />}
        </div>
      </>
    );
  }
  if (review.kind === "personalSign") {
    return <><div className="list">{network}</div><pre className="sign-text">{review.text ?? ""}</pre></>;
  }
  const typed = review.payload as Typed;
  return (
    <>
      <div className="list">
        {network}
        <Row icon={Icon.doc} label="Type" value={String(typed.primaryType)} />
        {typed.domain?.name !== undefined && <Row icon={Icon.info} label="App" value={String(typed.domain.name)} />}
        {typed.domain?.verifyingContract !== undefined && <Row icon={Icon.receive} label="Contract" value={<span className="mono">{shortAddr(String(typed.domain.verifyingContract))}</span>} />}
      </div>
      <pre className="sign-text">{JSON.stringify(typed.message, null, 2)}</pre>
    </>
  );
}

function ShieldCard({ tone, children }: { tone: "safe" | "attention" | "blocked"; children: ReactNode }): ReactNode {
  return (
    <section className={`check v-${tone}`} aria-live="polite">
      <div className="check-head"><Glyph tone={tone} size={30} /><div><b>Quantum Shield</b><span className="check-word">{VERDICT_WORD[tone]}</span></div></div>
      {children}
    </section>
  );
}

function Connect({ p, address }: { p: Pending; address: string }): ReactNode {
  return (
    <>
      <div className="list">
        <Row icon={<Identicon address={address} size={30} />} label="Account" value={<span className="mono">{shortAddr(address)}</span>} />
        <Row icon={Icon.network} label="Network" value={chainName(p.chainId)} />
        <Row icon={Icon.eye} label="It can see" sub="Your address, balances and activity" />
        <Row icon={Icon.lock} label="It cannot" sub="Move anything without your signature" />
      </div>
      {p.imitates && <ShieldCard tone="blocked"><p className="summary">{hostOf(p.origin)} imitates {p.imitates}.</p></ShieldCard>}
    </>
  );
}

function Sign({ p }: { p: Pending }): ReactNode {
  const { result, tone, hard } = p.verdict!;
  return (
    <>
      <ShieldCard tone={tone}>
        <p className="summary">{describe(result.summary.code, result.summary.params)}</p>
        <ul className="code-list">
          {(hard.length > 0 ? hard : result.reasons).map((r, i) => <li key={`${r.code}${i}`}>{describe(r.code, r.params)}</li>)}
        </ul>
        {tone === "blocked" && <div className="next-step">{Icon.chevron}<span>{describe(result.nextStep.code, result.nextStep.params)}</span></div>}
      </ShieldCard>
      <Details p={p} />
    </>
  );
}

function Request({ p, shield, address }: { p: Pending; shield: boolean; address: string }): ReactNode {
  const [error, setError] = useState("");
  const answer = (ok: boolean): void => {
    call("answer", { id: p.id, ok }).catch((e: unknown) => setError(errorText(e)));
  };
  const connect = p.kind === "connect";
  const stopped = shield && (connect ? p.imitates !== null : p.verdict?.tone === "blocked");

  return (
    <main className="approve">
      <header className="approve-head">
        <span className="approve-site">{Icon.globe}<b>{hostOf(p.origin)}</b></span>
        <h1 className="display">{connect ? "Connect this site" : p.review?.kind === "transaction" ? "Confirm transaction" : "Confirm signature"}</h1>
      </header>
      <div className="approve-body">{connect ? <Connect p={p} address={address} /> : <Sign p={p} />}</div>
      <footer className="stack approve-foot">
        {error && <p className="msg bad">{error}</p>}
        {!stopped && <HoldButton label={connect ? "Connect" : "Sign"} onConfirm={() => answer(true)} />}
        <button className="btn quiet" onClick={() => answer(false)}>{stopped ? "Close" : "Reject"}</button>
      </footer>
    </main>
  );
}

/** The request waiting first. In its own window it closes once nothing is left to answer. */
export function Approve({ state, closes }: { state: Snapshot; closes: boolean }): ReactNode {
  const p = state.pending[0];
  const empty = p === undefined;
  const last = useRef<Pending["kind"] | null>(null);
  if (p) last.current = p.kind;
  useEffect(() => {
    if (!empty || !closes) return;
    const t = window.setTimeout(() => void call("done", null).then((ok) => ok && window.close()), last.current === "unlock" ? CLOSE_AFTER_UNLOCK_MS : CLOSE_AFTER_MS);
    return () => window.clearTimeout(t);
  }, [empty, closes]);

  if (!p || !state.address) return <main className="unlock"><span className="spinner" role="status" aria-label="Loading" /></main>;
  const reject = (): void => void call("answer", { id: p.id, ok: false });
  if (state.locked) return <Unlock><button className="btn quiet" type="button" onClick={reject}>Reject</button></Unlock>;
  return <Request key={p.id} p={p} shield={state.shield} address={state.address} />;
}
