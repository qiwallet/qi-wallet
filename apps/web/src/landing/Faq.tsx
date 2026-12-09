import type { ReactNode } from "react";
import { Accordion, type AccordionItem } from "./Accordion";

const QA: [string, string][] = [
  ["What makes a transfer quantum?", "A Quantum Transfer needs two signatures: your wallet's usual one and a one-time signature built from keccak256 hashes, made on your device. Hash-based signatures are the family quantum computers cannot shortcut, so a stolen or quantum-derived wallet key alone moves nothing."],
  ["Why one-time keys?", "A Lamport key reveals half of its secrets when it signs. Using it once keeps it unforgeable, so every transfer arms the next key in the same call and the vault refuses any key it has seen before."],
  ["Does Qi Wallet hold my keys?", "No. Your wallet key stays in your wallet and your quantum keys are created and kept on your device. You can export an encrypted backup at any time."],
  ["What is Quantum Trade?", "A live list of launchpad tokens with price, market cap and a Quantum Check for each one. You buy and sell from your own wallet, and every trade lands in your history."],
  ["What can the Quantum Radar see?", "Any address, without connecting or signing: exposed public keys, unlimited approvals and risky delegations. Its live feed shows keys becoming exposed as people sign on this network."],
  ["What will QIW do?", "Perks inside Qi Wallet such as Quantum Staking, Radar watchlists and more Qi Mind answers. 10,000,000 QIW, 1% of the fixed supply, is allocated to the community: 7,000,000 for the Quantum Rewards volume campaign and 3,000,000 for Quantum Staking. Protection is never gated by the token."],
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
