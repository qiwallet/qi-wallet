import { useCallback, useEffect, useState, type ReactNode } from "react";
import { navigate } from "../lib/router";
import { toast } from "../lib/feedback";
import { fmtEth, parseAmount, shortAddr } from "../lib/format";
import { record, type VaultItem } from "../lib/history";
import { loadSeed, seedStore } from "../lib/keystore";
import {
  ACTION,
  depositVault,
  executeExit,
  exitStateOf,
  openVault,
  planKey,
  QUANTUM_VAULT,
  readVault,
  requestExit,
  rotateKey,
  signTransfer,
  submitTransfer,
  VAULT_CAP,
  vaultMessage,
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

type Op = "deposit" | "exit" | "cancel" | "rotate" | "close";

function countdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : `${h}h ${m}m`;
}

type VaultRead = { account: Hex | null; vault: VaultInfo | null; unread: boolean };

/** `unread`: the vault could not be read, which is not the same as having none. */
export function useVault(account: Hex | null): { vault: VaultInfo | null; unread: boolean; reload: () => void } {
  const [state, setState] = useState<VaultRead>({ account: null, vault: null, unread: false });
  const reload = useCallback(() => {
    if (!account || !QUANTUM_VAULT.address) return;
    readVault(account)
      .then((vault) => setState({ account, vault, unread: false }))
      .catch(() => setState({ account, vault: null, unread: true }));
  }, [account]);
  const current = state.account === account;
  return { vault: current ? state.vault : null, unread: current && state.unread, reload };
}

type CardProps = { vault: VaultInfo | null; unread: boolean; reload: () => void; receipts: number; openSignal: number };

export function VaultCard({ vault, unread, reload, receipts, openSignal }: CardProps): ReactNode {
  const account = useStore(accountStore);
  const seed = useStore(seedStore);
  const [sheet, setSheet] = useState(false);
  const live = QUANTUM_VAULT.address !== null;
  const now = useNow(60_000);
  const exit = exitStateOf(vault, now);
  const foreignExit = exit !== "none" && vault !== null && vault.exitTo.toLowerCase() !== account?.toLowerCase();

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
          <small>{live ? (vault?.exists ? "Open" : !account ? "Connect to view" : unread ? "Could not read" : vault ? "Not opened" : "Reading") : "Rehearsal mode"}</small>
        </div>
        {!live && <Chip tone="accent">Rehearsal</Chip>}
      </div>
      <div className="vault-stats">
        {live && vault?.exists && <div><small>Balance</small><b className="mono">{fmtEth(vault.balance)} ETH</b></div>}
        <div><small>Quantum Key</small><b>{seed ? "Ready" : "None"}</b></div>
        {live && vault?.exists && <div><small>Spends</small><b className="mono">{vault.nonce.toString()}</b></div>}
        <div><small>Receipts</small><b className="mono">{receipts}</b></div>
      </div>
      {vault && exit !== "none" && (
        <div className="vault-exit">
          <Glyph tone={foreignExit ? "blocked" : "attention"} size={18} />
          Classical exit{foreignExit ? ` to ${shortAddr(vault.exitTo)}` : ""} {exit === "waiting" ? `opens in ${countdown(Number(vault.exitAt) * 1000 - now)}` : exit === "ready" ? "is ready" : "has expired"}
        </div>
      )}
      <div className="row-actions">
        {!seed && <button className="btn ghost sm" onClick={() => navigate("/app/keys")}>{Icon.key}Create key</button>}
        {live && !account && <button className="btn ghost sm" onClick={() => void connectOrHelp()}>Connect</button>}
        {live && account && unread && <button className="btn ghost sm" onClick={reload}>Try again</button>}
        {live && account && vault && (vault.exists || QUANTUM_VAULT.deposits) && <button className="btn ghost sm" onClick={() => setSheet(true)}>{vault.exists ? "Manage" : "Open vault"}</button>}
      </div>
      {live && account && vault && <VaultSheet open={sheet} onClose={() => setSheet(false)} account={account} vault={vault} onDone={reload} />}
    </section>
  );
}

function VaultSheet({ open, onClose, account, vault, onDone }: { open: boolean; onClose: () => void; account: Hex; vault: VaultInfo; onDone: () => void }): ReactNode {
  const seedInfo = useStore(seedStore);
  const now = useNow(60_000);
  const [picked, setOp] = useState<Op>("deposit");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { exists } = vault;
  const exit = exitStateOf(vault, now);
  const ownExit = vault.exitTo.toLowerCase() === account.toLowerCase();
  const wei = parseAmount(amount);
  const over = wei !== null && vault.balance + wei > VAULT_CAP;
  const options: { value: Op; label: string }[] = [];
  if (exit === "ready" && ownExit) options.push({ value: "close", label: "Finish exit" });
  if (exit === "waiting" || exit === "ready") options.push({ value: "cancel", label: "Cancel exit" });
  else if (QUANTUM_VAULT.deposits) options.push({ value: "deposit", label: "Deposit" });
  options.push({ value: "rotate", label: "New key" });
  if (exit === "none" || exit === "expired") options.push({ value: "exit", label: "Classical exit" });
  const op = options.some((o) => o.value === picked) ? picked : options[0]!.value;
  // Without a backup the Quantum Key dies with this browser, so a vault never opens with one.
  const needsBackup = !exists && seedInfo !== null && !seedInfo.backedUp;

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
      } else if (op === "close") {
        hash = await executeExit(account);
        kind = "close";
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
      record<VaultItem>({ kind: "vault", account, status: "pending", op: kind, amountWei: kind === "open" || kind === "deposit" ? (wei ?? 0n).toString() : kind === "close" ? vault.balance.toString() : "0", hash });
      toast("Submitted", "ok");
      setAmount("");
      setOp("deposit");
      onClose();
      window.setTimeout(onDone, 4000);
    } catch (e) {
      setError(vaultMessage(e) ?? walletError(e));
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
            options={options}
          />
        )}
        {!exists && (!seedInfo || needsBackup) && (
          <div className="key-empty">
            <Glyph tone="quantum" size={32} />
            <b>{seedInfo ? "Back up your Quantum Key first" : "Create a Quantum Key first"}</b>
            <button className="btn" onClick={() => { onClose(); navigate("/app/keys"); }}>{Icon.key}Quantum Keys</button>
          </div>
        )}
        {(exists ? op === "deposit" : seedInfo && !needsBackup) && (
          <>
            <label className="amount-field">
              <input className="mono" inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount in ETH" />
              <span>ETH</span>
            </label>
            <p className="balance-line mono">Vault limit {QUANTUM_VAULT.maxVaultBalanceEth} ETH</p>
            {over && <p className="msg bad">Over the vault limit</p>}
          </>
        )}
        {exists && op === "exit" && <p className="sheet-lead">Moves the whole vault to your wallet after {QUANTUM_VAULT.exitDelayDays} days.</p>}
        {exists && op === "close" && <p className="sheet-lead">Sends {fmtEth(vault.balance)} ETH to your wallet and closes the vault.</p>}
        {exists && op === "cancel" && <p className="sheet-lead">Signs with your Quantum Key and stops the pending exit.</p>}
        {exists && op === "rotate" && <p className="sheet-lead">Your current key signs once more and hands the vault to the next key from the same backup.</p>}
        {error && <p className="msg bad">{error}</p>}
        {(exists || (seedInfo && !needsBackup)) && (
          <HoldButton
            label={!exists ? "Open vault" : op === "deposit" ? "Deposit" : op === "exit" ? "Request exit" : op === "rotate" ? "Move to next key" : op === "close" ? "Finish exit" : "Cancel exit"}
            onConfirm={() => void run()}
            busy={busy}
            disabled={(!exists || op === "deposit") && (over || (exists && !wei))}
          />
        )}
      </div>
    </Sheet>
  );
}
