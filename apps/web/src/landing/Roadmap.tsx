import type { ReactNode } from "react";
import { Accordion, type AccordionItem } from "./Accordion";

const PHASES: { id: string; tag: string; title: string; status: string; items: string[] }[] = [
  { id: "p1", tag: "Phase 1", title: "The app", status: "Live", items: ["Qi Wallet app with passkey lock", "Quantum Radar with a live exposure feed", "Quantum Trade for launchpad tokens", "Quantum Shield request reader", "Quantum Swap bridge and Quantum Receive", "24-word wallets with a Quantum Key"] },
  { id: "p2", tag: "Phase 2", title: "Quantum Vault", status: "Live", items: ["Vault contract on chain 4663, tested with real ETH", "Deposits open in the app", "Quantum Receipts on chain"] },
  { id: "p3", tag: "Phase 3", title: "The Qi account", status: "Planned", items: ["Smart account with the Second Key", "Quantum Switch to post-quantum signatures", "Quantum Staking", "Qi Mind agent mode"] },
  { id: "p4", tag: "Phase 4", title: "Everywhere", status: "Planned", items: ["Browser extension", "Native mobile apps", "A second EVM network"] },
];

export function Roadmap(): ReactNode {
  const items: AccordionItem[] = PHASES.map((p) => ({
    id: p.id,
    tag: p.tag,
    head: (
      <>
        <span className="display">{p.title}</span>
        <span className={`status status-${p.status.toLowerCase().replace(/\s+/g, "-")}`}>{p.status}</span>
      </>
    ),
    body: (
      <ul className="road-list">
        {p.items.map((t) => <li key={t}>{t}</li>)}
      </ul>
    ),
  }));
  return (
    <section className="roadmap" id="roadmap">
      <div className="wrap roadmap-grid">
        <div className="section-head sticky-head">
          <span className="eyebrow" data-reveal="eyebrow">Roadmap</span>
          <h2 className="display" data-reveal="lines">Built in the open, one phase at a time.</h2>
        </div>
        <Accordion items={items} initial="p1" />
      </div>
    </section>
  );
}
