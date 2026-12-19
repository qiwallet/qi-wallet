import { useEffect, useRef, useState, type ReactNode } from "react";
import { reducedMotion } from "../lib/motion";
import { navigate } from "../lib/router";
import { QubitButton } from "../components/QubitButton";

const STEPS = [
  {
    k: "Build",
    t: "A tree of hashes, made on your device",
    b: "Your device grows a tree of 1,024 hashed branches from one secret. Its root is your public key: 40 bytes, the only part the vault ever stores.",
  },
  {
    k: "Sign",
    t: "Every signature opens its own path",
    b: "The transfer is hashed into 40 bytes: amount, recipient, chain, vault, nonce and expiry. Those bytes choose which leaves to open and the path that leads them up to the root.",
  },
  {
    k: "Verify",
    t: "The vault climbs back to your root",
    b: "The contract hashes the opened leaves up the path. Only the right transfer arrives at your root, and one changed bit anywhere ends somewhere else. Your wallet signature is checked in the same call.",
  },
  {
    k: "Repeat",
    t: "The same key, again and again",
    b: "Each signature opens a path of its own, so one key serves more than 100,000 of them. Your vault can still move to a new key whenever you want.",
  },
];

const BITS = [1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0, 0, 1, 0, 1];

function Board({ step }: { step: number }): ReactNode {
  return (
    <div className="lp-board glass" data-step={step} aria-hidden="true">
      <div className="lp-row lp-bits">
        {BITS.map((b, i) => <span key={i} className="mono" style={{ ["--i" as string]: i }}>{b}</span>)}
      </div>
      <div className="lp-row lp-pairs">
        {BITS.map((b, i) => (
          <div key={i} className="lp-pair" data-bit={b} style={{ ["--i" as string]: i }}>
            <i className="lp-sk a" />
            <i className="lp-sk b" />
          </div>
        ))}
      </div>
      <div className="lp-hash">
        <span className="mono">keccak256</span>
        <i />
      </div>
      <div className="lp-commit">
        <span className="lp-commit-label mono">Root</span>
        <span className="lp-commit-key mono">
          <b className="old">signature #7</b>
          <b className="new">signature #8</b>
        </span>
        <span className="lp-commit-ok">Match</span>
      </div>
      <div className="lp-caption mono">16 branches shown</div>
    </div>
  );
}

export function Tech(): ReactNode {
  const root = useRef<HTMLElement>(null);
  const [step, setStep] = useState(0);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setRunning(Boolean(entry?.isIntersecting)), { threshold: 0.3 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!running || reducedMotion()) return;
    const id = window.setInterval(() => setStep((s) => (s + 1) % STEPS.length), 4200);
    return () => window.clearInterval(id);
  }, [running, step]);

  return (
    <section className="tech" id="tech" ref={root}>
      <div className="wrap">
        <div className="section-head">
          <span className="eyebrow" data-reveal="eyebrow">Under the hood</span>
          <h2 className="display" data-reveal="lines">Hash-based signatures. The math quantum computers cannot shortcut.</h2>
          <p data-reveal="up">
            Your Quantum Key is made of hashes, the oldest and best understood idea in post-quantum cryptography and the
            same family as the standardized SLH-DSA. We bring it to everyday ETH transfers, on top of the wallet you already
            use.
          </p>
        </div>

        <div className="tech-grid">
          <ol className="tech-steps">
            {STEPS.map((s, i) => (
              <li key={s.k} className={i === step ? "on" : ""}>
                <button onClick={() => setStep(i)} aria-current={i === step ? "step" : undefined}>
                  <span className="tech-step-k mono">0{i + 1} {s.k}</span>
                  <b>{s.t}</b>
                  <span className="tech-step-bar" aria-hidden="true"><i key={`${i}-${step}`} /></span>
                </button>
                <p>{s.b}</p>
              </li>
            ))}
          </ol>
          <div className="tech-visual" data-arrive="right">
            <Board step={step} />
          </div>
        </div>

        <div className="tech-versus">
          <article className="vs-card glass" data-tilt="6">
            <span className="vs-tag mono z1">Today's wallets</span>
            <h3 className="display z2">ECDSA on secp256k1</h3>
            <p className="z1">
              Shor's algorithm solves the elliptic curve problem behind it. Your public key becomes visible the first
              time you sign, and from it a large enough quantum computer recovers your private key.
            </p>
            <div className="vs-meter bad z2"><i /><span className="mono">Broken by Shor</span></div>
          </article>
          <article className="vs-card glass accent" data-tilt="6">
            <span className="vs-tag mono z1">Quantum Transfer</span>
            <h3 className="display z2">A hash-based Quantum Key</h3>
            <p className="z1">
              Hashes have no structure for Shor's algorithm to use. The best known quantum attack is Grover's search: faster
              guessing, with no shortcut to your key.
            </p>
            <div className="vs-meter ok z2"><i /><span className="mono">No known shortcut</span></div>
          </article>
        </div>

        <div className="tech-more" data-reveal="up">
          <QubitButton variant="glass" href="/docs/quantum-key" onClick={() => navigate("/docs/quantum-key")}>Read the full specification</QubitButton>
        </div>
      </div>
    </section>
  );
}
