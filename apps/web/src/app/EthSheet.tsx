import { useMemo, type ReactNode } from "react";
import { formatEther } from "viem";
import { navigate } from "../lib/router";
import { fmtEth, money } from "../lib/format";
import { history } from "../lib/history";
import { market, settings } from "../lib/state";
import { useStore } from "../lib/store";
import type { Hex } from "../lib/wallet";
import { Icon } from "../native/icons";
import { Sheet } from "../native/Sheet";
import { CopyButton, GroupedAddress, Section, Skeleton } from "../native/ui";
import { ActivityList } from "./Activity";

type Props = { open: boolean; onClose: () => void; account: Hex; balanceWei: bigint | null; onAction: (next: "receive" | "swap") => void };

export function EthSheet({ open, onClose, account, balanceWei, onAction }: Props): ReactNode {
  const { ethUsd } = useStore(market);
  const { hideBalances } = useStore(settings);
  const all = useStore(history);
  const ethItems = useMemo(() => all.filter((i) => i.kind !== "receive"), [all]);
  const mask = (s: string): string => (hideBalances ? "••••••" : s);

  return (
    <Sheet open={open} onClose={onClose} title="ETH">
      <div className="stack">
        <div className="eth-hero">
          <span className="eth-logo lg" aria-hidden="true">Ξ</span>
          {balanceWei === null ? <Skeleton w={160} h={34} /> : <b className="mono">{mask(fmtEth(balanceWei, 8))} ETH</b>}
          {balanceWei !== null && ethUsd !== null && <small className="mono">{mask(money(Number(formatEther(balanceWei)), ethUsd, "USD"))}</small>}
        </div>
        <div className="addr-box">
          <span className="rc-k">Your address</span>
          <GroupedAddress address={account} />
          <CopyButton text={account} done="Address copied" />
        </div>
        <div className="sheet-actions">
          <button className="sa" onClick={() => onAction("receive")}><span>{Icon.receive}</span>Receive</button>
          <button className="sa" onClick={() => onAction("swap")}><span>{Icon.swap}</span>Bridge in</button>
          <button className="sa" onClick={() => { onClose(); navigate("/app/quantum?new=1"); }}><span>{Icon.quantum}</span>Send</button>
        </div>
        <Section title="Recent ETH activity">
          <ActivityList items={ethItems} limit={6} />
        </Section>
      </div>
    </Sheet>
  );
}
