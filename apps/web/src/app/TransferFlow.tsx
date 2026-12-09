import { useEffect, useMemo, useState, type ReactNode } from "react";
import { findLookAlike } from "@qi/core";
import { isAddress } from "../lib/api";
import { navigate } from "../lib/router";
import { toast } from "../lib/feedback";
import { fmtEth, parseAmount, safeBig, shortAddr, shortHash, when } from "../lib/format";
import { history, record, type TransferItem } from "../lib/history";
import { createSeed, loadSeed, seedStore } from "../lib/keystore";
import {
  ACTION,
  keyLabel,
  planKey,
  QUANTUM_VAULT,
  QuantumError,
  receiptOf,
  signTransfer,
  submitTransfer,
  type KeyPlan,
  type KeyUse,
  type QuantumReceipt,
  type SignedTransfer,
  type VaultAction,
} from "../lib/quantum";
import { canScan } from "../lib/scan";
import { accountStore, addressBook, balancesStore } from "../lib/state";
import { useStore } from "../lib/store";
import { shieldOn } from "./shield";
import { walletError, type Hex } from "../lib/wallet";
import { connectOrHelp } from "../native/Connect";
import { HoldButton } from "../native/HoldButton";
import { Identicon } from "../native/Identicon";
import { Icon } from "../native/icons";
import { Scanner } from "../native/Scanner";
import { Sheet } from "../native/Sheet";
import { Glyph, GroupedAddress, Segmented, Spinner } from "../native/ui";
import { ReceiptActions, ReceiptCard } from "./Receipt";

type Step = 1 | 2 | 3 | 4 | 5;

const STEP_NAMES = ["Recipient", "Quantum key", "Sign", "Confirm", "Receipt"];

type Props = { open: boolean; onClose: () => void; onOpenVault: () => void; vaultBalance: bigint | null };

export function TransferFlow({ open, onClose, onOpenVault, vaultBalance }: Props): ReactNode {
  return (
    <Sheet open={open} onClose={onClose} title="New Quantum Transfer">
      {open && <Flow onClose={onClose} onOpenVault={onOpenVault} vaultBalance={vaultBalance} />}
    </Sheet>
  );
}

function Flow({ onClose, onOpenVault, vaultBalance }: Omit<Props, "open">): ReactNode {
  const account = useStore(accountStore);
  const book = useStore(addressBook);
  const seedInfo = useStore(seedStore);
  const balances = useStore(balancesStore);
  const live = QUANTUM_VAULT.address !== null;
  const [step, setStep] = useState<Step>(1);
  const [action, setAction] = useState<VaultAction>(ACTION.withdraw);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [scan, setScan] = useState(false);
  const [plan, setPlan] = useState<KeyPlan | null>(null);
  const [signed, setSigned] = useState<SignedTransfer | null>(null);
  const [receipt, setReceipt] = useState<{ r: QuantumReceipt; item: TransferItem } | null>(null);
  const items = useStore(history);
  const receiptStatus = receipt ? items.find((i) => i.id === receipt.item.id)?.status ?? receipt.item.status : "rehearsal";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [held, setHeld] = useState<KeyUse | null>(null);
  const [lookalikeOk, setLookalikeOk] = useState(false);
  const guarded = useStore(shieldOn);

  const recipient = to.trim().toLowerCase();
  const validTo = isAddress(recipient);
  const wei = parseAmount(amount);
  const contact = validTo ? book.find((c) => c.address.toLowerCase() === recipient) : undefined;
  const lookalike = useMemo(() => (validTo && !contact ? findLookAlike(recipient, book.map((c) => c.address)) : null), [recipient, validTo, contact, book]);
  const lookLabel = lookalike ? book.find((c) => c.address.toLowerCase() === lookalike.target.toLowerCase())?.label ?? shortAddr(lookalike.target) : "";
  const walletEth = balances && balances.address === account ? safeBig(balances.data.eth) : null;
  const over = wei !== null && live && vaultBalance !== null && wei > vaultBalance;
  const needsWallet = live && !account;

  useEffect(() => setLookalikeOk(false), [recipient]);

  const goKey = async (): Promise<void> => {
    setStep(2);
    setError("");
    setPlan(null);
    if (!seedStore.get()) return;
    setBusy(true);
    try {
      const seed = await loadSeed();
      if (!seed) throw new Error("no_seed");
      setPlan(await planKey(seed, account));
    } catch (e) {
      setError(e instanceof QuantumError ? (e.code === "no_vault" ? "no_vault" : "key_mismatch") : "Could not read your quantum key");
    } finally {
      setBusy(false);
    }
  };

  const makeKey = async (): Promise<void> => {
    setBusy(true);
    try {
      await createSeed();
      toast("Quantum key created", "ok");
    } catch {
      setError("Could not create a key on this device");
    } finally {
      setBusy(false);
    }
    await goKey();
  };

  const sign = async (resend?: KeyUse): Promise<void> => {
    if (!plan) return;
    setStep(3);
    setError("");
    setHeld(null);
    setSigned(null);
    setBusy(true);
    try {
      const seed = await loadSeed();
      if (!seed) throw new Error("no_seed");
      const request = resend
        ? { action: resend.request.action, to: resend.request.to, amount: BigInt(resend.request.amount) }
        : { action, to: recipient as Hex, amount: wei ?? 0n };
      if (resend) {
        setTo(resend.request.to);
        setAmount(fmtEth(resend.request.amount, 18).replace(/,/g, ""));
        setAction(resend.request.action);
      }
      const result = await signTransfer(seed, plan, account, request, resend ? BigInt(resend.expiry) : undefined);
      window.setTimeout(() => setSigned(result), 40);
    } catch (e) {
      if (e instanceof QuantumError && (e.code === "key_busy" || e.code === "key_spent") && e.use) {
        setHeld(e.use);
        setError(e.code);
      } else setError("Signing failed. Nothing was sent.");
    } finally {
      setBusy(false);
    }
  };

  const finish = async (): Promise<void> => {
    if (!signed) return;
    setBusy(true);
    setError("");
    try {
      const hash = signed.plan.mode === "vault" ? await submitTransfer(signed) : null;
      const r = receiptOf(signed, hash);
      const item = record<TransferItem>({ kind: "transfer", account, status: hash ? "pending" : "rehearsal", receipt: r });
      setReceipt({ r, item });
      setStep(5);
    } catch (e) {
      setError(e instanceof QuantumError ? "The vault would refuse this transfer. Nothing was sent." : walletError(e));
    } finally {
      setBusy(false);
    }
  };

  const paste = async (): Promise<void> => {
    try {
      setTo((await navigator.clipboard.readText()).trim());
    } catch {
      setError("Paste is not allowed here");
    }
  };

  const canNext = validTo && wei !== null && !over && !needsWallet && (!lookalike || lookalikeOk || !guarded);
  const confirmName = plan?.mode === "rehearsal" ? "Rehearsal" : "Confirm";

  return (
    <div className="flow">
      <div className="flow-steps" aria-label={`Step ${step} of 5`}>
        {STEP_NAMES.map((n, i) => (
          <span key={n} className={i + 1 < step ? "done" : i + 1 === step ? "on" : ""}>
            <i />
            <small>{i === 3 ? confirmName : n}</small>
          </span>
        ))}
      </div>

      {step === 1 && (
        <div className="stack">
          {needsWallet && <button className="btn lg" onClick={() => void connectOrHelp()}>Connect wallet</button>}
          <Segmented
            label="Send to"
            value={action}
            onChange={setAction}
            options={[{ value: ACTION.withdraw, label: "Any address" }, { value: ACTION.toVault, label: "Quantum Vault" }]}
          />
          <div className="addr-input">
            <input className="mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Recipient 0x..." spellCheck={false} autoCapitalize="off" aria-label="Recipient address" />
            <button className="icon-btn sm" onClick={() => void paste()} aria-label="Paste">{Icon.paste}</button>
            {canScan() && <button className="icon-btn sm" onClick={() => setScan(true)} aria-label="Scan QR">{Icon.scan}</button>}
          </div>
          {book.length > 0 && !validTo && (
            <div className="contacts">
              {book.slice(0, 8).map((c) => (
                <button key={c.address} className="contact-chip" onClick={() => setTo(c.address)}>
                  <Identicon address={c.address} size={22} />
                  {c.label}
                </button>
              ))}
            </div>
          )}
          {validTo && (
            <div className={`recipient ${lookalike ? "warn" : ""}`}>
              <Identicon address={recipient} size={36} />
              <div>
                <small>{contact ? contact.label : lookalike ? `Looks like ${lookLabel}` : "New address"}</small>
                <GroupedAddress address={recipient} compare={lookalike?.target ?? null} />
              </div>
              {contact && <Glyph tone="safe" size={20} />}
              {lookalike && <Glyph tone="attention" size={20} />}
            </div>
          )}
          {lookalike && !lookalikeOk && guarded && (
            <div className="row-actions">
              <button className="btn" onClick={() => setTo("")}>Clear address</button>
              <button className="btn quiet" onClick={() => setLookalikeOk(true)}>It is correct</button>
            </div>
          )}
          {to && !validTo && <p className="msg bad">That is not a valid address</p>}
          <label className="amount-field">
            <input className="mono" inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount in ETH" />
            <span>ETH</span>
          </label>
          <div className="balance-line mono">
            {live && vaultBalance !== null
              ? <button className="link-btn" onClick={() => setAmount(fmtEth(vaultBalance, 18).replace(/,/g, ""))}>Vault {fmtEth(vaultBalance)} ETH · Max</button>
              : walletEth !== null && <>Wallet {fmtEth(walletEth)} ETH</>}
          </div>
          {over && <p className="msg bad">Insufficient balance</p>}
          <button className="btn lg" disabled={!canNext} onClick={() => void goKey()}>Continue</button>
          <Scanner
            open={scan}
            onClose={() => setScan(false)}
            onResult={(t) => {
              setScan(false);
              setTo(t.address);
              if (t.toVault) setAction(ACTION.toVault);
              if (t.valueWei) setAmount(fmtEth(t.valueWei, 18).replace(/,/g, ""));
            }}
          />
        </div>
      )}

      {step === 2 && (
        <div className="stack">
          {!seedInfo && (
            <div className="key-empty">
              <Glyph tone="quantum" size={40} />
              <b>No quantum key on this device</b>
              <div className="row-actions">
                <button className="btn" onClick={() => void makeKey()} disabled={busy}>{busy ? <Spinner /> : Icon.key}Create key</button>
                <button className="btn ghost" onClick={() => { onClose(); navigate("/app/keys"); }}>Restore</button>
              </div>
            </div>
          )}
          {seedInfo && busy && <div className="quote loading"><Spinner />Deriving your one-time keys</div>}
          {error === "no_vault" && (
            <div className="key-empty">
              <Glyph tone="info" size={32} />
              <b>Open your Quantum Vault first</b>
              <button className="btn" onClick={() => { onClose(); onOpenVault(); }}>Open vault</button>
            </div>
          )}
          {error === "key_mismatch" && (
            <div className="key-empty">
              <Glyph tone="attention" size={32} />
              <b>This device key does not match your vault</b>
              <button className="btn" onClick={() => { onClose(); navigate("/app/keys"); }}>Restore key</button>
            </div>
          )}
          {error && error !== "no_vault" && error !== "key_mismatch" && <p className="msg bad">{error}</p>}
          {plan && (
            <>
              <div className="keyplan">
                <div className="kp-now">
                  <small>Signs with</small>
                  <b className="mono">#{keyLabel(plan.keyIndex)}</b>
                  <span className="mono">{shortHash(plan.commitment)}</span>
                </div>
                <span className="kp-arrow">{Icon.quantum}</span>
                <div className="kp-next">
                  <small>Next key</small>
                  <b className="mono">#{keyLabel(plan.keyIndex + 1)}</b>
                  <span className="mono">{shortHash(plan.nextCommitment)}</span>
                </div>
              </div>
              {seedInfo && !seedInfo.backedUp && (
                <button className="row-note" onClick={() => { onClose(); navigate("/app/keys"); }}>{Icon.download}Back up this key<span>{Icon.chevron}</span></button>
              )}
              <div className="row-actions">
                <button className="btn quiet" onClick={() => setStep(1)}>{Icon.back}Back</button>
                <button className="btn lg grow" onClick={() => void sign()}>Sign on this device</button>
              </div>
            </>
          )}
        </div>
      )}

      {step === 3 && (
        <div className="stack">
          <div className={`reveal ${signed ? (signed.verified ? "ok" : "bad") : ""}`} aria-hidden="true">
            {Array.from({ length: 256 }, (_, i) => <i key={i} style={{ ["--d" as string]: `${(i * 37) % 256}` }} />)}
            <span className="reveal-seal"><Glyph tone={signed && !signed.verified ? "blocked" : "quantum"} size={44} /></span>
          </div>
          {busy && <p className="msg center"><Spinner />Signing</p>}
          {signed && (
            <div className="sign-facts">
              <b className={signed.verified ? "t-ok" : "t-bad"}>{signed.verified ? "Signature verified on this device" : "Signature check failed. Nothing was sent."}</b>
              <span className="mono">256 secrets revealed · {signed.verifyMs.toFixed(1)} ms</span>
              <span className="mono">Message {shortHash(signed.messageHash)}</span>
            </div>
          )}
          {held && error === "key_busy" && (
            <div className="key-empty">
              <Glyph tone="attention" size={32} />
              <b>Key #{plan ? keyLabel(plan.keyIndex) : ""} holds a signed transfer until {when(held.expiry)}</b>
              <button className="btn" onClick={() => void sign(held)}>Resend it</button>
            </div>
          )}
          {held && error === "key_spent" && (
            <div className="key-empty">
              <Glyph tone="blocked" size={32} />
              <b>Key #{plan ? keyLabel(plan.keyIndex) : ""} signed a transfer that did not land</b>
              <button className="btn" onClick={() => { onClose(); onOpenVault(); }}>Open vault</button>
            </div>
          )}
          {error && !held && <p className="msg bad">{error}</p>}
          {signed?.verified && <button className="btn lg" onClick={() => setStep(4)}>Continue</button>}
        </div>
      )}

      {step === 4 && signed && (
        <div className="stack">
          <p className="summary">
            You send <b className="mono">{fmtEth(signed.request.amount, 8)} ETH</b>
            {signed.request.action === ACTION.toVault ? " into the Quantum Vault of " : " to "}
            <b className="mono">{shortAddr(signed.request.to)}</b>
            {signed.plan.mode === "vault" ? " from your Quantum Vault." : "."}
          </p>
          <div className="two-keys">
            <div className={signed.plan.mode === "rehearsal" ? "skip" : ""}>
              <Glyph tone={signed.plan.mode === "rehearsal" ? "info" : "safe"} size={20} />
              <b>Wallet signature</b>
              <small>{signed.plan.mode === "rehearsal" ? "Not needed in a rehearsal" : "Confirm in your wallet"}</small>
            </div>
            <div className="done">
              <Glyph tone="quantum" size={20} />
              <b>Quantum key #{keyLabel(signed.plan.keyIndex)}</b>
              <small>Verified</small>
            </div>
          </div>
          {error && <p className="msg bad">{error}</p>}
          <HoldButton label={signed.plan.mode === "vault" ? "Confirm in wallet" : "Finish rehearsal"} onConfirm={() => void finish()} busy={busy} />
          <button className="btn quiet" onClick={() => setStep(1)} disabled={busy}>Edit transfer</button>
        </div>
      )}

      {step === 5 && receipt && (
        <div className="stack">
          <ReceiptCard receipt={receipt.r} status={receiptStatus} />
          <ReceiptActions receipt={receipt.r} status={receiptStatus} />
          <button className="btn lg" onClick={onClose}>Done</button>
        </div>
      )}
    </div>
  );
}
