import { useMemo, useState, type ReactNode } from "react";
import { history, type HistoryItem } from "../lib/history";
import { accountStore } from "../lib/state";
import { useStore } from "../lib/store";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Empty, Segmented } from "../native/ui";
import { ActivityList, forAccount } from "./Activity";

type Props = { back: () => void; backLabel: string };

type Filter = "all" | "transfers" | "trades" | "swaps";

const MATCH: Record<Filter, (i: HistoryItem) => boolean> = {
  all: () => true,
  transfers: (i) => i.kind === "transfer" || i.kind === "vault" || i.kind === "receive",
  trades: (i) => i.kind === "trade",
  swaps: (i) => i.kind === "bridge",
};

export function ActivityScreen({ back, backLabel }: Props): ReactNode {
  const items = useStore(history);
  const account = useStore(accountStore);
  const [filter, setFilter] = useState<Filter>("all");
  const shown = useMemo(() => forAccount(items, account).filter(MATCH[filter]), [items, account, filter]);

  return (
    <Screen title="Activity" back={back} backLabel={backLabel}>
      <Segmented
        label="Filter"
        value={filter}
        onChange={setFilter}
        options={[
          { value: "all", label: "All" },
          { value: "transfers", label: "Transfers" },
          { value: "trades", label: "Trades" },
          { value: "swaps", label: "Swaps" },
        ]}
      />
      <ActivityList items={shown} empty={<Empty icon={Icon.refresh} title={filter === "all" ? "No activity yet" : "Nothing here yet"} />} />
    </Screen>
  );
}
