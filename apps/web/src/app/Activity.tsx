import { useState, type ReactNode } from "react";
import { ago, fmtEth, fmtUnits, shortAddr, shortHash, when } from "../lib/format";
import type { BridgeItem, HistoryItem, ItemStatus, StealthItem, VaultItem } from "../lib/history";
import { ACTION } from "../lib/quantum";
import { copyText } from "../lib/feedback";
import { originTxUrl, txUrl, type Hex } from "../lib/wallet";
import { Icon } from "../native/icons";
import { Sheet } from "../native/Sheet";
import { useNow } from "../native/hooks";
import { Empty, Glyph, GroupedAddress, Row } from "../native/ui";
import { ReceiptActions, ReceiptCard } from "./Receipt";

/** Items of the connected account; without one, only items recorded without an account. */
export function forAccount(items: HistoryItem[], account: Hex | null): HistoryItem[] {
  const owner = account?.toLowerCase() ?? null;
  return items.filter((i) => (owner ? i.account?.toLowerCase() === owner : i.account === null));
}

const STATUS: Record<ItemStatus, string> = { pending: "Pending", success: "Confirmed", failed: "Failed", rehearsal: "Rehearsal", expired: "Unconfirmed" };

const VAULT_OPS: Record<VaultItem["op"], string> = { open: "Vault opened", deposit: "Vault deposit", exit: "Classical exit requested", cancel: "Classical exit canceled", rotate: "Vault key changed", close: "Vault closed" };

const STEALTH_OPS: Record<StealthItem["op"], string> = { register: "Private receiving on", send: "Sent privately", move: "Private payment moved" };

function describeItem(i: HistoryItem): { icon: ReactNode; title: string; sub: string; amount: string } {
  switch (i.kind) {
    case "transfer":
      return {
        icon: Icon.quantum,
        title: "Quantum Transfer",
        sub: `${i.receipt.action === ACTION.toVault ? "To vault" : "To"} ${shortAddr(i.receipt.to)}`,
        amount: `-${fmtEth(i.receipt.amountWei)} ETH`,
      };
    case "bridge":
      return { icon: Icon.swap, title: "Quantum Swap", sub: "Bridged in", amount: `+${fmtEth(i.amountOutWei)} ETH` };
    case "trade":
      return i.side === "buy"
        ? { icon: Icon.trade, title: `Bought ${i.symbol}`, sub: "Quantum Trade", amount: `-${fmtEth(i.amountIn)} ETH` }
        : { icon: Icon.trade, title: `Sold ${i.symbol}`, sub: "Quantum Trade", amount: `+~${fmtEth(i.amountOut)} ETH` };
    case "receive":
      return { icon: Icon.receive, title: "Quantum Receive", sub: i.target === "vault" ? "Vault deposit link shared" : "Address shared", amount: "" };
    case "stealth":
      return {
        icon: Icon.shield,
        title: STEALTH_OPS[i.op],
        sub: i.to ? `To ${shortAddr(i.to)}` : "Quantum Stealth",
        amount: i.amountWei !== "0" ? `${i.op === "send" ? "-" : ""}${fmtEth(i.amountWei)} ETH` : "",
      };
    case "vault":
      return {
        icon: Icon.hex,
        title: VAULT_OPS[i.op],
        sub: "Quantum Vault",
        amount: i.amountWei !== "0" ? `${fmtEth(i.amountWei)} ETH` : "",
      };
  }
}

function StatusTag({ status }: { status: ItemStatus }): ReactNode {
  return (
    <span className={`tx-status st-${status}`}>
      {status === "pending" ? <span className="spinner sm" aria-hidden="true" /> : <i aria-hidden="true" />}
      {STATUS[status]}
    </span>
  );
}

export function ActivityList({ items, empty, limit }: { items: HistoryItem[]; empty?: ReactNode; limit?: number }): ReactNode {
  const [open, setOpen] = useState<string | null>(null);
  const now = useNow(30_000);
  const shown = limit ? items.slice(0, limit) : items;
  const current = items.find((i) => i.id === open) ?? null;
  if (items.length === 0) return <>{empty ?? <Empty icon={Icon.refresh} title="No activity yet" />}</>;
  return (
    <>
      <ul className="activity">
        {shown.map((i) => {
          const d = describeItem(i);
          return (
            <li key={i.id}>
              <button className="act-row" onClick={() => setOpen(i.id)}>
                <span className={`act-icon k-${i.kind}`}>{d.icon}</span>
                <span className="act-text">
                  <b>{d.title}</b>
                  <small>{d.sub} · {ago(i.at, now)}</small>
                </span>
                <span className="act-right">
                  {d.amount && <b className="mono">{d.amount}</b>}
                  <StatusTag status={i.status} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <Sheet open={current !== null} onClose={() => setOpen(null)} title={current ? describeItem(current).title : "Activity"}>
        {current && <ActivityDetail item={current} />}
      </Sheet>
    </>
  );
}

function TxLink({ hash, url }: { hash: string; url: string }): ReactNode {
  return (
    <span className="tx-link mono">
      <a href={url} target="_blank" rel="noopener noreferrer">{shortHash(hash)}{Icon.external}</a>
      <button className="rc-copy" onClick={() => void copyText(hash)} aria-label="Copy hash">{Icon.copy}</button>
    </span>
  );
}

const BRIDGE_STEPS: { key: BridgeItem["bridge"][]; label: string }[] = [
  { key: ["waiting", "pending", "success", "unknown"], label: "Sent from origin" },
  { key: ["pending", "success"], label: "Relaying" },
  { key: ["success"], label: "Arrived" },
];

function ActivityDetail({ item }: { item: HistoryItem }): ReactNode {
  if (item.kind === "transfer") {
    return (
      <div className="stack">
        <ReceiptCard receipt={item.receipt} status={item.status} />
        <ReceiptActions receipt={item.receipt} status={item.status} />
      </div>
    );
  }
  const rows: ReactNode[] = [<Row key="st" label="Status" value={<StatusTag status={item.status} />} />, <Row key="at" label="Time" value={when(item.at)} />];
  if (item.kind === "bridge") {
    rows.push(
      <Row key="in" label="You sent" value={<span className="mono">{fmtEth(item.amountWei)} ETH</span>} />,
      <Row key="out" label="You receive" value={<span className="mono">{fmtEth(item.amountOutWei)} ETH</span>} />,
      <Row key="fee" label="Fee" value={<span className="mono">{fmtEth(item.feeWei)} ETH</span>} />,
    );
    if (item.originTx) rows.push(<Row key="otx" label="Origin" value={<TxLink hash={item.originTx} url={originTxUrl(item.originChainId, item.originTx)} />} />);
    if (item.destinationTx) rows.push(<Row key="dtx" label="Arrival" value={<TxLink hash={item.destinationTx} url={txUrl(item.destinationTx)} />} />);
    return (
      <div className="stack">
        <ol className="timeline">
          {BRIDGE_STEPS.map((s) => (
            <li key={s.label} className={item.status === "failed" ? "bad" : s.key.includes(item.bridge) ? "done" : ""}>
              <Glyph tone={item.status === "failed" ? "blocked" : s.key.includes(item.bridge) ? "safe" : "info"} size={18} />
              {s.label}
            </li>
          ))}
        </ol>
        <div className="list">{rows}</div>
      </div>
    );
  }
  if (item.kind === "trade") {
    rows.push(
      <Row key="pay" label="You paid" value={<span className="mono">{item.side === "buy" ? `${fmtEth(item.amountIn)} ETH` : `${fmtUnits(item.amountIn, item.decimals)} ${item.symbol}`}</span>} />,
      <Row key="get" label="Expected" value={<span className="mono">{item.side === "buy" ? `~${fmtUnits(item.amountOut, item.decimals)} ${item.symbol}` : `~${fmtEth(item.amountOut)} ETH`}</span>} />,
      <Row key="tok" label="Token" value={<span className="mono">{shortAddr(item.token)}</span>} />,
    );
    if (item.hash) rows.push(<Row key="tx" label="Transaction" value={<TxLink hash={item.hash} url={txUrl(item.hash)} />} />);
    return <div className="list">{rows}</div>;
  }
  if (item.kind === "vault" || item.kind === "stealth") {
    if (item.amountWei !== "0") rows.push(<Row key="amt" label="Amount" value={<span className="mono">{fmtEth(item.amountWei)} ETH</span>} />);
    if (item.hash) rows.push(<Row key="tx" label="Transaction" value={<TxLink hash={item.hash} url={txUrl(item.hash)} />} />);
    return <div className="list">{rows}</div>;
  }
  return (
    <div className="stack">
      <div className="list">{rows}</div>
      <div className="addr-box">
        <span className="rc-k">{item.target === "vault" ? "Vault deposit link" : "Shared address"}</span>
        {item.account && <GroupedAddress address={item.account} />}
      </div>
    </div>
  );
}
