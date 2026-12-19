import { useCallback, useEffect, useState, type ReactNode } from "react";
import { navigate } from "../lib/router";
import { toast } from "../lib/feedback";
import { fmtEth, parseAmount } from "../lib/format";
import { record, type VaultItem } from "../lib/history";
import { loadSeed, seedStore } from "../lib/keystore";
import {
  ACTION,
  depositVault,
  openVault,
  planKey,
  QUANTUM_VAULT,
  QuantumError,
  readVault,
  requestExit,
  rotateKey,
  settleRotation,
  signTransfer,
  submitTransfer,
  ZERO_ADDRESS,
  type VaultInfo,
} from "../lib/quantum";
import { accountStore } from "../lib/state";
import { useStore } from "../lib/store";
import { walletError, type Hex } from "../lib/wallet";
import { connectOrHelp } from "../native/Connect";
import { HoldButton } from "../native/HoldButton";
import { Icon } from "../native/icons";
import { Sheet } from "../native/Sheet";
import { useNow } from "../native/hooks";
import { Chip, Glyph, Segmented } from "../native/ui";

type Op = "deposit" | "exit" | "cancel" | "rotate";

function countdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${m}m`;
}

export function useVault(account: Hex | null): { vault: VaultInfo | null; reload: () => void } {
  const [vault, setVault] = useState<VaultInfo | null>(null);
  const reload = useCallback(() => {
    if (!account || !QUANTUM_VAULT.address) {
      setVault(null);
      return;
    }
    readVault(account)
      .then((v) => {
        settleRotation(v);
        setVault(v);
      })
      .catch(() => setVault(null));
  }, [account]);
  useEffect(reload, [reload]);
  return { vault, reload };
}

type CardProps = { vault: VaultInfo | null; reload: () => void; receipts: number; openSignal: number };

export function VaultCard({ vault, reload, receipts, openSignal }: CardProps): ReactNode {
  const account = useStore(accountStore);
  const seed = useStore(seedStore);
  const [sheet, setSheet] = useState(false);
  const live = QUANTUM_VAULT.address !== null;
  const now = useNow(60_000);
  const exitAt = vault && vault.exitAt > 0n ? Number(vault.exitAt) * 1000 : null;

  useEffect(() => {
    if (openSignal > 0 && live && account) setSheet(true);
  }, [openSignal]);

  return (
    <section className="vault">
      <i className="vault-lattice" aria-hidden="true" />
      <div className="vault-head">
        <Glyph tone="quantum" size={30} />
        <div>
          <b className="display">Quantum Vault</b>
          <small>{live ? (vault?.exists ? "Open" : account ? "Not opened" : "Connect to view") : "Rehearsal mode"}</small>
        </div>
        {!live && <Chip tone="accent">Rehearsal</Chip>}
      </div>
      <div className="vault-stats">
        {live && vault?.exists && <div><small>Balance</small><b className="mono">{fmtEth(vault.balance)} ETH</b></div>}
        <div><small>Quantum Key</small><b>{seed ? "Ready" : "None"}</b></div>
        {live && vault?.exists && <div><small>Spends</small><b className="mono">{vault.nonce.toString()}</b></div>}
        <div><small>Receipts</small><b className="mono">{receipts}</b></div>
      </div>
      {exitAt !== null && (
        <div className="vault-exit"><Glyph tone="attention" size={18} />Classical exit {exitAt > now ? `opens in ${countdown(exitAt - now)}` : "is open"}</div>
      )}
      <div className="row-actions">
        {!seed && <button className="btn ghost sm" onClick={() => navigate("/app/keys")}>{Icon.key}Create key</button>}
        {live && !account && <button className="btn ghost sm" onClick={() => void connectOrHelp()}>Connect</button>}
        {live && account && <button className="btn ghost sm" onClick={() => setSheet(true)}>{vault?.exists ? "Manage" : "Open vault"}</button>}
      </div>
      {live && account && <VaultSheet open={sheet} onClose={() => setSheet(false)} account={account} vault={vault} onDone={reload} />}
    </section>
  );
}

function VaultSheet({ open, onClose, account, vault, onDone }: { open: boolean; onClose: () => void; account: Hex; vault: VaultInfo | null; onDone: () => void }): ReactNode {
  const [op, setOp] = useState<Op>("deposit");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const exists = vault?.exists === true;
  const pendingExit = exists && vault.exitAt > 0n;
  const wei = parseAmount(amount);

  const run = async (): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      let hash: Hex;
      let kind: VaultItem["op"];
      if (!exists) {
        const seed = await loadSeed();
        if (!seed) {
          setError("Create a Quantum Key first");
          return;
        }
        hash = await openVault(account, seed, wei ?? 0n);
        kind = "open";
      } else if (op === "deposit") {
        if (!wei) return;
        hash = await depositVault(account, wei);
        kind = "deposit";
      } else if (op === "exit") {
        hash = await requestExit(account, account);
        kind = "exit";
      } else if (op === "rotate") {
        const seed = await loadSeed();
        if (!seed) {
          setError("Restore your Quantum Key first");
          return;
        }
        hash = await rotateKey(seed, account);
        kind = "rotate";
      } else {
        const seed = await loadSeed();
        if (!seed) {
          setError("Restore your Quantum Key first");
          return;
        }
        const plan = await planKey(seed, account);
        const signed = await signTransfer(seed, plan, account, { action: ACTION.cancelExit, to: ZERO_ADDRESS, amount: 0n });
        hash = await submitTransfer(signed);
        kind = "cancel";
      }
      record<VaultItem>({ kind: "vault", account, status: "pending", op: kind, amountWei: kind === "open" || kind === "deposit" ? (wei ?? 0n).toString() : "0", hash });
      toast("Submitted", "ok");
      setAmount("");
      onClose();
      window.setTimeout(onDone, 4000);
    } catch (e) {
      setError(e instanceof QuantumError ? (e.code === "rotate_first" ? "Move to your next key first" : "The vault would refuse this") : walletError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title={exists ? "Quantum Vault" : "Open Quantum Vault"}>
      <div className="stack">
        {exists && (
          <Segmented
            label="Action"
            value={op}
            onChange={setOp}
            options={[{ value: "deposit", label: "Deposit" }, { value: "rotate", label: "New key" }, pendingExit ? { value: "cancel", label: "Cancel exit" } : { value: "exit", label: "Classical exit" }]}
          />
        )}
        {(!exists || op === "deposit") && (
          <>
            <label className="amount-field">
              <input className="mono" inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount in ETH" />
              <span>ETH</span>
            </label>
            <p className="balance-line mono">Vault limit {QUANTUM_VAULT.maxVaultBalanceEth} ETH</p>
          </>
        )}
        {exists && op === "exit" && <p className="sheet-lead">Moves the whole vault to your wallet after {QUANTUM_VAULT.exitDelayDays} days.</p>}
        {exists && op === "cancel" && <p className="sheet-lead">Signs with your Quantum Key and stops the pending exit.</p>}
        {exists && op === "rotate" && <p className="sheet-lead">Your current key signs once more and hands the vault to the next key from the same backup.</p>}
        {error && <p className="msg bad">{error}</p>}
        <HoldButton
          label={!exists ? "Open vault" : op === "deposit" ? "Deposit" : op === "exit" ? "Request exit" : op === "rotate" ? "Move to next key" : "Cancel exit"}
          onConfirm={() => void run()}
          busy={busy}
          disabled={exists && op === "deposit" && !wei}
        />
      </div>
    </Sheet>
  );
}
