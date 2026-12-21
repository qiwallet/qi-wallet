import { useEffect, useMemo, useState, type ReactNode } from "react";
import { history } from "../lib/history";
import { navigate } from "../lib/router";
import { QUANTUM_VAULT } from "../lib/quantum";
import { accountStore } from "../lib/state";
import { useStore } from "../lib/store";
import { QubitButton } from "../components/QubitButton";
import { Icon } from "../native/icons";
import { Screen } from "../native/Screen";
import { Empty, Section } from "../native/ui";
import { ActivityList } from "./Activity";
import { StealthCard } from "./StealthCard";
import { TransferFlow } from "./TransferFlow";
import { TransferGuide, transferGuideSeen } from "./TransferGuide";
import { useVault, VaultCard } from "./VaultCard";

export function QuantumScreen({ startNew, pay = null, amount = null }: { startNew: boolean; pay?: string | null; amount?: string | null }): ReactNode {
  const account = useStore(accountStore);
  const items = useStore(history);
  const transfers = useMemo(() => items.filter((i) => i.kind === "transfer"), [items]);
  const { vault, unread, reload } = useVault(account);
  // The guide opens on every visit until the user opts out; a requested transfer waits for it.
  // A pay link goes straight to the payment.
  const [guide, setGuide] = useState(() => !transferGuideSeen.get() && !pay);
  const [flow, setFlow] = useState(() => startNew && transferGuideSeen.get());
  const [pendingFlow, setPendingFlow] = useState(() => startNew && !transferGuideSeen.get());
  const [vaultFocus, setVaultFocus] = useState(0);

  // Read the vault again once one of its transactions settles.
  const settled = items.filter((i) => (i.kind === "vault" || i.kind === "transfer") && i.status !== "pending").length;
  useEffect(reload, [reload, settled]);

  useEffect(() => {
    if (startNew) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, [startNew]);

  const close = (): void => {
    setFlow(false);
    reload();
  };
  const closeGuide = (): void => {
    setGuide(false);
    if (pendingFlow) {
      setPendingFlow(false);
      window.setTimeout(() => setFlow(true), 340);
    }
  };

  return (
    <Screen title="Quantum Transfer">
      <VaultCard vault={vault} unread={unread} reload={reload} receipts={transfers.length} openSignal={vaultFocus} />
      <div className="cta">
        <QubitButton icon={Icon.quantum} onClick={() => setFlow(true)}>New Quantum Transfer</QubitButton>
        <button className="link-btn cta-help" onClick={() => setGuide(true)}>{Icon.info}How it works</button>
        <button className="link-btn cta-help" onClick={() => navigate("/app/verify")}>{Icon.shield}Verify a receipt</button>
      </div>
      <StealthCard pay={pay} amount={amount} />
      <Section title="Quantum Receipts">
        <ActivityList items={transfers} empty={<Empty icon={Icon.quantum} title="No transfers yet" />} />
      </Section>
      <TransferGuide open={guide} onClose={closeGuide} />
      <TransferFlow
        open={flow}
        onClose={close}
        onOpenVault={() => setVaultFocus((n) => n + 1)}
        vaultBalance={QUANTUM_VAULT.address && vault?.exists ? vault.balance : null}
      />
    </Screen>
  );
}
