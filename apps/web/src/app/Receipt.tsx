import type { ReactNode } from "react";
import { copyText, shareText } from "../lib/feedback";
import { fmtEth, shortHash, when } from "../lib/format";
import type { ItemStatus } from "../lib/history";
import { ACTION, keyLabel, SIGNATURE_BYTES, type QuantumReceipt } from "../lib/quantum";
import { txUrl } from "../lib/wallet";
import { Icon } from "../native/icons";
import { Identicon } from "../native/Identicon";
import { Glyph, GroupedAddress } from "../native/ui";

const TYPE: Record<ItemStatus, string> = { rehearsal: "Rehearsal", pending: "Pending", success: "Confirmed", failed: "Failed", expired: "Unconfirmed" };

function receiptText(r: QuantumReceipt, status: ItemStatus): string {
  return [
    `Quantum Receipt (${TYPE[status]})`,
    `${fmtEth(r.amountWei, 8)} ETH to ${r.to}`,
    `Quantum key #${keyLabel(r.keyIndex)}, next key #${keyLabel(r.keyIndex + 1)}`,
    `Commitment before ${r.commitmentBefore}`,
    `Commitment after ${r.commitmentAfter}`,
    `Message hash ${r.messageHash}`,
    `Signature verified on device: ${r.verified ? "yes" : "no"}`,
    r.hash ? `Transaction ${txUrl(r.hash)}` : null,
  ].filter(Boolean).join("\n");
}

function Line({ label, value, copy }: { label: string; value: ReactNode; copy?: string }): ReactNode {
  return (
    <div className="rc-line">
      <span>{label}</span>
      <span className="rc-val mono">
        {value}
        {copy && <button className="rc-copy" onClick={() => void copyText(copy)} aria-label={`Copy ${label.toLowerCase()}`}>{Icon.copy}</button>}
      </span>
    </div>
  );
}

export function ReceiptCard({ receipt: r, status }: { receipt: QuantumReceipt; status: ItemStatus }): ReactNode {
  return (
    <article className={`receipt st-${status}`} aria-label="Quantum Receipt">
      <i className="receipt-lattice" aria-hidden="true" />
      <header className="rc-head">
        <span className="rc-seal"><Glyph tone="quantum" size={26} /></span>
        <span>
          <b className="display">Quantum Receipt</b>
          <small>{when(r.at)}</small>
        </span>
        <span className={`tag ${status === "failed" ? "danger" : status === "pending" || status === "expired" ? "warn" : "accent"}`}>{TYPE[status]}</span>
      </header>
      <div className="rc-amount mono">{fmtEth(r.amountWei, 8)}<small> ETH</small></div>
      <div className="rc-to">
        <Identicon address={r.to} size={34} />
        <div>
          <span className="rc-k">{r.action === ACTION.toVault ? "To Quantum Vault of" : "To"}</span>
          <GroupedAddress address={r.to} />
        </div>
      </div>
      <div className="rc-lines">
        <Line label="Quantum key" value={<>#{keyLabel(r.keyIndex)} <span className="rc-arrow">to</span> #{keyLabel(r.keyIndex + 1)}</>} />
        <Line label="Commitment before" value={shortHash(r.commitmentBefore)} copy={r.commitmentBefore} />
        <Line label="Commitment after" value={shortHash(r.commitmentAfter)} copy={r.commitmentAfter} />
        <Line label="Message hash" value={shortHash(r.messageHash)} copy={r.messageHash} />
        <Line label="Signature" value={`${SIGNATURE_BYTES.toLocaleString("en-US")} bytes`} />
        {r.hash && (
          <Line
            label="Transaction"
            value={<a href={txUrl(r.hash)} target="_blank" rel="noopener noreferrer">{shortHash(r.hash)}{Icon.external}</a>}
            copy={r.hash}
          />
        )}
      </div>
      <footer className={`rc-verified ${r.verified ? "" : "bad"}`}>
        <Glyph tone={r.verified ? "quantum" : "blocked"} size={18} />
        {r.verified ? `Verified on this device in ${r.verifyMs.toFixed(1)} ms` : "Signature check failed"}
      </footer>
    </article>
  );
}

export function ReceiptActions({ receipt, status }: { receipt: QuantumReceipt; status: ItemStatus }): ReactNode {
  const text = receiptText(receipt, status);
  return (
    <div className="row-actions">
      <button className="btn ghost" onClick={() => void copyText(text, "Receipt copied")}>{Icon.copy}Copy</button>
      <button className="btn ghost" onClick={() => void shareText({ title: "Quantum Receipt", text })}>{Icon.share}Share</button>
    </div>
  );
}
