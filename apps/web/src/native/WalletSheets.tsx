import { useEffect, useMemo, useState, type ReactNode } from "react";
import { evaluateRequest, type DecodeResult } from "@qi/core";
import type { Review } from "@qi/keyring";
import { describe } from "../app/codes";
import { shieldOn } from "../app/shield";
import { fmtEth, safeBig, shortAddr } from "../lib/format";
import { answerSign, answerUnlock, signAsk, unlockAsk, unlockLocal, LocalWalletError } from "../lib/localwallet";
import { addressBook } from "../lib/state";
import { useStore } from "../lib/store";
import { CHAIN, ORIGINS } from "../lib/wallet";
import { HoldButton } from "./HoldButton";
import { Icon } from "./icons";
import { Sheet } from "./Sheet";
import { Field, Glyph, Row, Spinner, VERDICT_WORD } from "./ui";

/**
 * Shield rules that stop a built-in signature while Quantum Shield is on. The account-level rules
 * that deny unknown contracts and new recipients are left out: they are written for the Qi account's
 * on-chain policy, and the app's own trade, swap and transfer flows already check those targets.
 */
const HARD_RULES = new Set([
  "rule_unlimited_approval",
  "rule_operator_not_registry",
  "rule_permit_spender_not_allowed",
  "rule_typed_data_permit_like",
  "rule_marketplace_order",
  "rule_transfer_from_self",
  "rule_delegatecall",
  "rule_delegate_unknown",
  "rule_authorization_all_chains",
  "rule_blind_signature",
  "rule_chain_mismatch",
  "rule_malformed_request",
  "rule_recipient_lookalike",
  "rule_siwe_domain_mismatch",
  "rule_siwe_address_mismatch",
  "rule_siwe_chain_mismatch",
]);

export function chainName(id: number): string {
  if (id === CHAIN.id) return CHAIN.name;
  if (id === 46630) return "Testnet 46630";
  return ORIGINS.find((o) => o.id === id)?.name ?? `Chain ${id}`;
}

export function UnlockSheet(): ReactNode {
  const ask = useStore(unlockAsk);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!ask) {
      setPassword("");
      setError("");
    }
  }, [ask]);

  const submit = async (): Promise<void> => {
    if (!password) return;
    setBusy(true);
    setError("");
    try {
      await unlockLocal(password);
      setPassword("");
      answerUnlock(true);
    } catch (e) {
      setError(e instanceof LocalWalletError && e.code === "wrong_password" ? "Wrong password" : "Could not unlock");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={ask !== null} onClose={() => answerUnlock(false)} title="Unlock Qi Wallet">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Wallet password">
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
        </Field>
        {error && <p className="msg bad">{error}</p>}
        <button className="btn lg" type="submit" disabled={!password || busy}>{busy ? <Spinner /> : Icon.lock}Unlock</button>
        <button className="btn quiet" type="button" onClick={() => answerUnlock(false)}>Cancel</button>
      </form>
    </Sheet>
  );
}

type Tx = { to?: string; value?: string; data?: string; gas?: string; maxFeePerGas?: string };

function verdictOf(review: Review): { result: DecodeResult; tone: "safe" | "attention" | "blocked"; hard: DecodeResult["reasons"] } {
  const result = evaluateRequest({
    kind: review.kind,
    payload: review.payload,
    context: {
      chainId: review.chainId,
      origin: window.location.origin,
      mode: "normal",
      from: review.from,
      addressBook: addressBook.get().map((c) => ({ address: c.address, addedAt: c.addedAt, label: c.label })),
    },
  } as Parameters<typeof evaluateRequest>[0]);
  const hard = result.reasons.filter((r) => HARD_RULES.has(r.code));
  const tone = hard.length > 0 ? "blocked" : result.verdict === "blocked" ? "attention" : result.verdict;
  return { result, tone, hard };
}

export function SignSheet(): ReactNode {
  const ask = useStore(signAsk);
  const guarded = useStore(shieldOn);
  const review = ask?.review ?? null;
  const check = useMemo(() => (review ? verdictOf(review) : null), [review]);
  const stopped = check !== null && check.tone === "blocked" && guarded;

  let body: ReactNode = null;
  if (review?.kind === "transaction") {
    const tx = review.payload as Tx;
    const value = safeBig(tx.value);
    const fee = safeBig(tx.gas) * safeBig(tx.maxFeePerGas);
    body = (
      <div className="list">
        <Row icon={Icon.network} label="Network" value={chainName(review.chainId)} />
        {tx.to && <Row icon={Icon.receive} label="To" value={<span className="mono">{shortAddr(tx.to)}</span>} />}
        <Row icon={Icon.currency} label="Amount" value={<span className="mono">{fmtEth(value)} ETH</span>} />
        <Row icon={Icon.hold} label="Network fee, at most" value={<span className="mono">{fmtEth(fee, 6)} ETH</span>} />
        {tx.data && tx.data !== "0x" && <Row icon={Icon.doc} label="Contract call" value={<span className="mono">{tx.data.slice(0, 10)}</span>} />}
      </div>
    );
  } else if (review?.kind === "personalSign") {
    body = (
      <>
        <div className="list"><Row icon={Icon.network} label="Network" value={chainName(review.chainId)} /></div>
        <pre className="sign-text">{review.text ?? ""}</pre>
      </>
    );
  } else if (review?.kind === "typedData") {
    const typed = review.payload as { primaryType?: string; domain?: { name?: string; verifyingContract?: string } };
    body = (
      <div className="list">
        <Row icon={Icon.network} label="Network" value={chainName(review.chainId)} />
        <Row icon={Icon.doc} label="Type" value={typed.primaryType ?? "Typed data"} />
        {typed.domain?.name && <Row icon={Icon.info} label="App" value={typed.domain.name} />}
        {typed.domain?.verifyingContract && <Row icon={Icon.receive} label="Contract" value={<span className="mono">{shortAddr(typed.domain.verifyingContract)}</span>} />}
      </div>
    );
  }

  return (
    <Sheet open={ask !== null} onClose={() => answerSign(false)} title={review?.kind === "transaction" ? "Confirm transaction" : "Confirm signature"}>
      {check && (
        <section className={`check v-${check.tone}`} aria-live="polite">
          <div className="check-head">
            <Glyph tone={check.tone} size={30} />
            <div>
              <b>Quantum Shield</b>
              <span className="check-word">{VERDICT_WORD[check.tone]}</span>
            </div>
          </div>
          <p className="summary">{describe(check.result.summary.code, check.result.summary.params)}</p>
          {check.hard.length > 0 && (
            <ul className="code-list">
              {check.hard.map((r, i) => <li key={`${r.code}${i}`}>{describe(r.code, r.params)}</li>)}
            </ul>
          )}
          {check.tone === "blocked" && (
            <div className="next-step">
              {Icon.chevron}
              <span>{describe(check.result.nextStep.code, check.result.nextStep.params)}</span>
            </div>
          )}
        </section>
      )}
      {body}
      <div className="stack">
        {!stopped && <HoldButton label="Sign" onConfirm={() => answerSign(true)} />}
        <button className="btn quiet" onClick={() => answerSign(false)}>{stopped ? "Close" : "Reject"}</button>
      </div>
    </Sheet>
  );
}
