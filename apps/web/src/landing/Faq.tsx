import type { ReactNode } from "react";
import { BRAND } from "@qi/core/brand";
import { Accordion, type AccordionItem } from "./Accordion";

const QA: [string, string][] = [
  ["What makes a transfer quantum?", "A Quantum Transfer needs two signatures: your wallet's usual one and a hash-based one from your Quantum Key, made on your device. Hashes give a quantum computer no shortcut to follow, so a wallet key derived from its public key is not enough to send one. It runs from your Quantum Vault, which holds up to 0.05 ETH for now."],
  ["Does Qi Wallet hold my keys?", "No. Your wallet key stays in your wallet and your quantum keys are created and kept on your device. You can export an encrypted backup at any time."],
  ["What can the Quantum Radar see?", "Any address, without connecting or signing: exposed public keys, unlimited approvals and risky delegations. Its live feed shows keys becoming exposed as people sign on this network."],
  ["What will QIW do?", "Perks inside Qi Wallet such as Quantum Staking, Radar watchlists and more Qi Mind answers. 10,000,000 QIW, 1% of the fixed supply, is allocated to the community: 7,000,000 for the Quantum Rewards volume campaign and 3,000,000 for Quantum Staking. Protection is never gated by the token."],
  ["Which QIW contract is the official one?", `There is one: ${BRAND.token.address} on chain 4663. Names and tickers are not unique on chain, so check the address. In Quantum Trade it carries the Official mark.`],
];

export function Faq(): ReactNode {
  const items: AccordionItem[] = QA.map(([q, a], i) => ({ id: `q${i}`, head: <span>{q}</span>, body: <p>{a}</p> }));
  return (
    <section className="faq" id="faq">
      <div className="wrap faq-grid">
        <div className="section-head">
          <span className="eyebrow" data-reveal="eyebrow">Straight answers</span>
          <h2 className="display" data-reveal="lines">FAQ</h2>
        </div>
        <Accordion items={items} />
      </div>
    </section>
  );
}
