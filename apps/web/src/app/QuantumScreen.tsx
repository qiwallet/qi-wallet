import { useEffect, useMemo, useState, type ReactNode } from "react";
import { history } from "../lib/history";
import { QUANTUM_VAULT } from "../lib/quantum";
import { accountStore } from "../lib/state";
import { useStore } from "../lib/store";
import { QubitButton } from "../components/QubitButton";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Empty, Section } from "../native/ui";
import { ActivityList } from "./Activity";
import { TransferFlow } from "./TransferFlow";
import { useVault, VaultCard } from "./VaultCard";

export function QuantumScreen({ startNew }: { startNew: boolean }): ReactNode {
  const account = useStore(accountStore);
  const items = useStore(history);
  const transfers = useMemo(() => items.filter((i) => i.kind === "transfer"), [items]);
  const { vault, reload } = useVault(account);
  const [flow, setFlow] = useState(startNew);
  const [vaultFocus, setVaultFocus] = useState(0);

  useEffect(() => {
    if (startNew) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, [startNew]);

  const close = (): void => {
    setFlow(false);
    reload();
  };

  return (
    <Screen title="Quantum Transfer">
      <VaultCard vault={vault} reload={reload} receipts={transfers.length} openSignal={vaultFocus} />
      <div className="cta">
        <QubitButton icon={Icon.quantum} onClick={() => setFlow(true)}>New Quantum Transfer</QubitButton>
      </div>
      <Section title="Quantum Receipts">
        <ActivityList items={transfers} empty={<Empty icon={Icon.quantum} title="No transfers yet" />} />
      </Section>
      <TransferFlow
        open={flow}
        onClose={close}
        onOpenVault={() => setVaultFocus((n) => n + 1)}
        vaultBalance={QUANTUM_VAULT.address && vault?.exists ? vault.balance : null}
      />
    </Screen>
  );
}
