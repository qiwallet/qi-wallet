import { useCallback, useEffect, useState, type ReactNode } from "react";
import { copyText, shareText } from "../lib/feedback";
import { persisted } from "../lib/store";
import { QrCode } from "../native/QrCode";
import { isAddress } from "../lib/api";
import { toast } from "../lib/feedback";
import { fmtEth, parseAmount, shortAddr } from "../lib/format";
import { history, record, type StealthItem } from "../lib/history";
import { loadSeed, seedStore } from "../lib/keystore";
import { navigate } from "../lib/router";
import { accountStore, addressBook } from "../lib/state";
import { moveStealth, registerStealth, scanStealth, sendStealth, stealthMessage, stealthMetaOf, type StealthBalance, type StealthScan } from "../lib/stealth";
import { useStore } from "../lib/store";
import { walletError, type Hex } from "../lib/wallet";
import { connectOrHelp } from "../native/Connect";
import { HoldButton } from "../native/HoldButton";
import { Icon } from "../native/icons";
import { Sheet } from "../native/Sheet";
import { Chip, Glyph, GroupedAddress, Segmented, Spinner } from "../native/ui";

type Side = "receive" | "send";

const message = (e: unknown): string => stealthMessage(e) ?? walletError(e);

/** Accounts that turned private receiving on with this device's key, so the card looks for payments by itself. */
const turnedOn = persisted<Record<string, true>>("qi-stealth-on", {});

/** A link that opens a private payment to `account` in Qi Wallet. */
export const payLink = (account: string, amount?: string): string => `https://qiwallet.tech/app/quantum?pay=${account}${amount ? `&amount=${amount}` : ""}`;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function StealthCard({ pay, amount }: { pay: string | null; amount: string | null }): ReactNode {
  const account = useStore(accountStore);
  const seed = useStore(seedStore);
  const on = useStore(turnedOn);
  const request = pay && ADDRESS.test(pay) ? { to: pay.toLowerCase(), amount: amount && /^\d*\.?\d+$/.test(amount) ? amount : "" } : null;
  const [sheet, setSheet] = useState<Side | null>(request ? "send" : null);
  const [scan, setScan] = useState<StealthScan | null>(null);
  const watching = account !== null && on[account] === true && seed?.backedUp === true;

  // Payments waiting are counted on the card, so nobody has to open the sheet to look.
  useEffect(() => {
    if (!watching) return;
    let live = true;
    loadSeed()
      .then((secret) => (secret ? scanStealth(account, secret) : null))
      .then((s) => live && s && setScan(s))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [watching, account]);

  const onScan = useCallback((s: StealthScan): void => {
    setScan(s);
    if (account && s.registered === "this") turnedOn.set((m) => ({ ...m, [account]: true }));
  }, [account]);
  const waiting = scan?.registered === "this" ? scan.payments : [];
  const waitingWei = waiting.reduce((sum, p) => sum + p.balance, 0n);
  return (
    <section className="vault">
      <div className="vault-head">
        <Glyph tone="quantum" size={30} />
        <div>
          <b className="display">Quantum Stealth</b>
          <small>Private payments to a fresh address each time</small>
        </div>
        {waiting.length > 0 && <Chip tone="accent">{waiting.length} waiting, {fmtEth(waitingWei, 6)} ETH</Chip>}
      </div>
      <div className="row-actions">
        {!account && <button className="btn ghost sm" onClick={() => void connectOrHelp()}>Connect</button>}
        {account && <button className="btn ghost sm" onClick={() => setSheet("receive")}>{Icon.receive}Receive</button>}
        {account && <button className="btn ghost sm" onClick={() => setSheet("send")}>{Icon.shield}Send</button>}
      </div>
      {account && (
        <Sheet open={sheet !== null} onClose={() => setSheet(null)} title="Quantum Stealth">
          {sheet && (
            <div className="stack">
              <Segmented label="Side" value={sheet} onChange={setSheet} options={[{ value: "receive", label: "Receive" }, { value: "send", label: "Send" }]} />
              {sheet === "receive" ? <Receive key={account} account={account} onClose={() => setSheet(null)} onScan={onScan} /> : <Send key={account} account={account} onClose={() => setSheet(null)} initial={request} />}
            </div>
          )}
        </Sheet>
      )}
    </section>
  );
}

function Receive({ account, onClose, onScan }: { account: Hex; onClose: () => void; onScan: (s: StealthScan) => void }): ReactNode {
  const seed = useStore(seedStore);
  const items = useStore(history);
  const [scan, setScan] = useState<StealthScan | null>(null);
  const [moving, setMoving] = useState<StealthBalance | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = seed?.backedUp === true;
  const settled = items.filter((i) => i.kind === "stealth" && i.status !== "pending").length;
  const turningOn = items.some((i) => i.kind === "stealth" && i.op === "register" && i.status === "pending" && i.account === account);

  const refresh = useCallback(async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const secret = await loadSeed();
      if (secret) {
        const s = await scanStealth(account, secret);
        setScan(s);
        onScan(s);
      }
    } catch (e) {
      setError(stealthMessage(e) ?? "Could not read the network");
    } finally {
      setBusy(false);
    }
  }, [account, onScan]);

  useEffect(() => {
    if (ready) void refresh();
  }, [ready, refresh, settled]);

  const turnOn = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const secret = await loadSeed();
      if (!secret) throw new Error("no_seed");
      record<StealthItem>({ kind: "stealth", account, status: "pending", op: "register", to: null, amountWei: "0", hash: await registerStealth(account, secret) });
      toast("Submitted", "ok");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  if (!ready) {
    return (
      <div className="key-empty">
        <Glyph tone="quantum" size={32} />
        <b>{seed ? "Back up your Quantum Key first" : "Create a Quantum Key first"}</b>
        <button className="btn" onClick={() => { onClose(); navigate("/app/keys"); }}>{Icon.key}Quantum Keys</button>
      </div>
    );
  }
  if (moving) return <Move account={account} payment={moving} onDone={() => setMoving(null)} />;
  return (
    <>
      {!scan && busy && <div className="quote loading"><Spinner />Looking for your payments</div>}
      {scan && scan.registered !== "this" && (
        <>
          <p className="sheet-lead">{scan.registered === "other" ? "This address uses the Quantum Key of another device." : "Turn it on once. After that, people pay your usual address and the ETH lands on a fresh one only you can find."}</p>
          <button className="btn lg" onClick={() => void turnOn()} disabled={busy || turningOn}>{busy || turningOn ? <Spinner /> : Icon.shield}{turningOn ? "Turning on" : scan.registered === "other" ? "Use this device" : "Turn on private receiving"}</button>
        </>
      )}
      {scan?.registered === "this" && (
        <>
          <div className="addr-box">
            <span className="rc-k">Private receiving is on for</span>
            <GroupedAddress address={account} />
          </div>
          <div className="pay-link">
            <QrCode value={payLink(account)} label="Private pay link" />
            <div className="row-actions">
              <button className="btn ghost" onClick={() => void copyText(payLink(account), "Link copied")}>{Icon.copy}Copy link</button>
              <button className="btn ghost" onClick={() => void shareText({ title: "Pay me privately", text: "Pay me privately with Qi Wallet", url: payLink(account) })}>{Icon.share}Share</button>
            </div>
          </div>
        </>
      )}
      {scan && scan.payments.length > 0 && (
        <ul className="activity">
          {scan.payments.map((p) => (
            <li key={p.address}>
              <button className="act-row" onClick={() => setMoving(p)}>
                <span className="act-icon k-receive">{Icon.receive}</span>
                <span className="act-text"><b>Private payment</b><small className="mono">{shortAddr(p.address)}</small></span>
                <span className="act-right"><b className="mono">{fmtEth(p.balance)} ETH</b></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {scan?.registered === "this" && scan.payments.length === 0 && <p className="sheet-lead">No payments waiting</p>}
      {error && <p className="msg bad">{error}</p>}
      {(scan || error) && <button className="btn quiet" onClick={() => void refresh()} disabled={busy}>{busy ? "Checking" : "Check again"}</button>}
    </>
  );
}

function Move({ account, payment, onDone }: { account: Hex; payment: StealthBalance; onDone: () => void }): ReactNode {
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const target = to.trim().toLowerCase();
  const move = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const secret = await loadSeed();
      if (!secret) throw new Error("no_seed");
      const { hash, amount } = await moveStealth(account, secret, payment, target as Hex);
      record<StealthItem>({ kind: "stealth", account, status: "pending", op: "move", to: target as Hex, amountWei: amount.toString(), hash });
      toast("Submitted", "ok");
      onDone();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="addr-box">
        <span className="rc-k">{fmtEth(payment.balance, 8)} ETH at</span>
        <GroupedAddress address={payment.address} />
      </div>
      <div className="addr-input">
        <input className="mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="A fresh address 0x..." spellCheck={false} autoCapitalize="off" aria-label="Destination address" />
      </div>
      {to && !isAddress(target) && <p className="msg bad">That is not a valid address</p>}
      {error && <p className="msg bad">{error}</p>}
      <HoldButton label="Move payment" onConfirm={() => void move()} busy={busy} disabled={!isAddress(target)} />
      <button className="btn quiet" onClick={onDone} disabled={busy}>Back</button>
    </>
  );
}

function Send({ account, onClose, initial }: { account: Hex; onClose: () => void; initial: { to: string; amount: string } | null }): ReactNode {
  const book = useStore(addressBook);
  const [to, setTo] = useState(initial?.to ?? "");
  const [amount, setAmount] = useState(initial?.amount ?? "");
  const [accepts, setAccepts] = useState<{ to: string; state: "yes" | "no" | "unread" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const target = to.trim().toLowerCase();
  const valid = isAddress(target);
  const wei = parseAmount(amount);
  const state = accepts?.to === target ? accepts.state : null;

  useEffect(() => {
    if (!valid) return;
    let live = true;
    const set = (s: "yes" | "no" | "unread"): void => {
      if (live) setAccepts({ to: target, state: s });
    };
    stealthMetaOf(target as Hex).then((m) => set(m ? "yes" : "no")).catch(() => set("unread"));
    return () => {
      live = false;
    };
  }, [target, valid]);

  const send = async (): Promise<void> => {
    if (!wei) return;
    setBusy(true);
    setError("");
    try {
      const hash = await sendStealth(account, target as Hex, wei);
      record<StealthItem>({ kind: "stealth", account, status: "pending", op: "send", to: target as Hex, amountWei: wei.toString(), hash });
      toast("Submitted", "ok");
      onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="addr-input">
        <input className="mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Recipient 0x..." spellCheck={false} autoCapitalize="off" aria-label="Recipient address" />
      </div>
      {book.length > 0 && !valid && (
        <div className="contacts">
          {book.slice(0, 8).map((c) => <button key={c.address} className="contact-chip" onClick={() => setTo(c.address)}>{c.label}</button>)}
        </div>
      )}
      {to && !valid && <p className="msg bad">That is not a valid address</p>}
      {valid && state === null && <div className="quote loading"><Spinner />Checking the recipient</div>}
      {valid && state === "yes" && <p className="msg ok">Accepts private payments</p>}
      {valid && state === "no" && <p className="msg bad">This address has not turned on private receiving</p>}
      {valid && state === "unread" && <p className="msg bad">Could not read the network</p>}
      <label className="amount-field">
        <input className="mono" inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount in ETH" />
        <span>ETH</span>
      </label>
      {error && <p className="msg bad">{error}</p>}
      <button className="btn lg" onClick={() => void send()} disabled={busy || state !== "yes" || !wei}>{busy ? <Spinner /> : Icon.shield}Send privately</button>
    </>
  );
}
