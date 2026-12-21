import type { ReactNode } from "react";
import { copyText, shareText } from "../lib/feedback";
import { fmtEth, shortHash, when } from "../lib/format";
import type { ItemStatus } from "../lib/history";
import { ACTION, SIGNATURE_BYTES, type QuantumReceipt } from "../lib/quantum";
import { navigate } from "../lib/router";
import { txUrl } from "../lib/wallet";
import { Icon } from "../native/icons";
import { Identicon } from "../native/Identicon";
import { Glyph, GroupedAddress } from "../native/ui";

const TYPE: Record<ItemStatus, string> = { rehearsal: "Rehearsal", pending: "Pending", success: "Confirmed", failed: "Failed", expired: "Unconfirmed" };

/** Size of a one-time signature, for receipts from before the reusable key. */
const ONE_TIME_BYTES = 16_384;

function keyLines(r: QuantumReceipt): { label: string; value: ReactNode; text: string; copy?: string }[] {
  if ("publicKey" in r) {
    return [
      { label: "Quantum Key", value: shortHash(r.publicKey), text: r.publicKey, copy: r.publicKey },
      { label: "Signature number", value: `#${r.signatureNo.toLocaleString("en-US")}`, text: String(r.signatureNo) },
      { label: "Message", value: shortHash(r.messageHash), text: r.messageHash, copy: r.messageHash },
      { label: "Signature", value: `${SIGNATURE_BYTES.toLocaleString("en-US")} bytes`, text: `${SIGNATURE_BYTES} bytes` },
    ];
  }
  return [
    { label: "Commitment before", value: shortHash(r.commitmentBefore), text: r.commitmentBefore, copy: r.commitmentBefore },
    { label: "Commitment after", value: shortHash(r.commitmentAfter), text: r.commitmentAfter, copy: r.commitmentAfter },
    { label: "Message hash", value: shortHash(r.messageHash), text: r.messageHash, copy: r.messageHash },
    { label: "Signature", value: `${ONE_TIME_BYTES.toLocaleString("en-US")} bytes`, text: `${ONE_TIME_BYTES} bytes` },
  ];
}

function receiptText(r: QuantumReceipt, status: ItemStatus): string {
  return [
    `Quantum Receipt (${TYPE[status]})`,
    `${fmtEth(r.amountWei, 8)} ETH to ${r.to}`,
    ...keyLines(r).map((l) => `${l.label} ${l.text}`),
    `Signature verified on device: ${r.verified ? "yes" : "no"}`,
    r.hash ? `Transaction ${txUrl(r.hash)}` : null,
    r.hash && "publicKey" in r ? `Verify it yourself: https://qiwallet.tech/app/verify?tx=${r.hash}` : null,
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
        {keyLines(r).map((l) => <Line key={l.label} label={l.label} value={l.value} {...(l.copy ? { copy: l.copy } : {})} />)}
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
      {receipt.hash && "publicKey" in receipt && status === "success" && <button className="btn ghost" onClick={() => navigate(`/app/verify?tx=${receipt.hash}`)}>{Icon.shield}Verify</button>}
    </div>
  );
}
