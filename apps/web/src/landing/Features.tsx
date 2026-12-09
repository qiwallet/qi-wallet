import type { ReactNode } from "react";
import { launchApp } from "../lib/launch";

type Feature = { name: string; body: string; path: string; icon: string; soon?: boolean; testnet?: boolean; wide?: boolean };

const FEATURES: Feature[] = [
  { name: "Quantum Transfer", body: "Your wallet signature plus a one-time hash signature made on your device. Rehearse it on mainnet now.", path: "/app/quantum", icon: "M9 12h11M15 6.5l5.5 5.5-5.5 5.5M2.5 8.5h4M1.5 12h4.5M2.5 15.5h4", testnet: true, wide: true },
  { name: "Quantum Trade", body: "Every launchpad token, live, with a Quantum Check before you buy.", path: "/app/trade", icon: "M3.5 17l5-5.5 4 3.5 7.5-8.5M15 6.5h5v5" },
  { name: "Quantum Swap", body: "Bridge ETH in from other networks in one flow, tracked to arrival.", path: "/app", icon: "M4 8.5h14l-3.5-3.5M20 15.5H6l3.5 3.5" },
  { name: "Quantum Receive", body: "A QR code for your address with the chain inside, so senders pay on the right network.", path: "/app", icon: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5z" },
  { name: "Quantum Receipt", body: "A shareable receipt for every quantum-signed transfer: key used, key armed, hash verified.", path: "/app/quantum", icon: "M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3" },
  { name: "Quantum Shield", body: "Any request in plain words, with a verdict and its reason. On by default, it stops buys that fail Quantum Check.", path: "/app/shield", icon: "M12 3l8 3v6c0 4.5-3.3 8-8 9-4.7-1-8-4.5-8-9V6zM9 12l2 2 4-4" },
  { name: "Quantum Radar", body: "A live feed of exposed keys and a free check for any address.", path: "/app/radar", icon: "M12 12m-8.5 0a8.5 8.5 0 1 0 17 0 8.5 8.5 0 1 0-17 0M12 12m-4 0a4 4 0 1 0 8 0 4 4 0 1 0-8 0M12 12l6-6" },
  { name: "Quantum Keys", body: "One-time keys made on your device, encrypted backup, passkey lock.", path: "/app/settings", icon: "M14.5 9.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0zM13 13l8 8M17.5 17.5l2-2M15.5 15.5l2-2" },
  { name: "Qi Mind", body: "Our own AI, built around quantum security. Ask about any address, token or request.", path: "/app/mind", icon: "M12 3a6 6 0 0 0-3.5 10.9V17h7v-3.1A6 6 0 0 0 12 3zM9.5 20.5h5", wide: true },
  { name: "Second Key", body: "A co-signer designed to sign only what passes your rules.", path: "/app/settings", icon: "M8 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM16 20a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM10.5 9.5l3 5", soon: true },
  { name: "Quantum Invite", body: "Invite friends with your link and climb the board.", path: "/app", icon: "M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4 20c1-3.5 4.2-5 8-5s7 1.5 8 5M19 4v4M17 6h4" },
  { name: "Quantum Rewards", body: "Trade and swap through Qi Wallet to climb each round's board. Verified on chain, paid when the round ends.", path: "/app", icon: "M9 20V10h6v10M3.5 20v-6H9M15 20v-8h5.5v8M2.5 20h19M12 3.5l1 2 2.2.3-1.6 1.5.4 2.2-2-1-2 1 .4-2.2-1.6-1.5 2.2-.3z" },
  { name: "Quantum Staking", body: "Lock QIW for Qi Wallet perks. 3,000,000 QIW is set aside for it, part of the 10,000,000 QIW allocation (1% of supply) that also funds the volume campaign.", path: "/app", icon: "M5 10h14v10H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v2", soon: true, wide: true },
];

export function Features(): ReactNode {
  return (
    <section className="features" id="features">
      <div className="wrap">
        <div className="section-head">
          <span className="eyebrow" data-reveal="eyebrow">Everything inside</span>
          <h2 className="display" data-reveal="lines">One wallet. Every move made quantum.</h2>
        </div>
        <div className="feat-grid">
          {FEATURES.map((f, i) => (
            <a
              key={f.name}
              href={f.path}
              className={`feat glass ${f.wide ? "wide" : ""} ${f.soon ? "soon" : ""}`}
              data-reveal="card"
              data-tilt="8"
              style={{ ["--i" as string]: i % 4 }}
              onClick={(e) => { e.preventDefault(); launchApp(e.currentTarget, f.path); }}
            >
              <span className="feat-icon z2">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d={f.icon} /></svg>
              </span>
              <h3 className="z2">{f.name}</h3>
              <p className="z1">{f.body}</p>
              {f.soon || f.testnet ? <span className="feat-soon z2">{f.soon ? "Planned" : "Testnet"}</span> : <span className="feat-go z1" aria-hidden="true">↗</span>}
            </a>
          ))}
        </div>
      </div>
    </section>
  );
}
