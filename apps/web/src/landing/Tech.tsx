import { useEffect, useRef, useState, type ReactNode } from "react";
import { reducedMotion } from "../lib/motion";

const STEPS = [
  {
    k: "Generate",
    t: "512 secrets, made on your device",
    b: "Your device draws 256 pairs of random 32-byte secrets and hashes each one with keccak256. The hash of all 512 hashes is your commitment: 32 bytes, the only thing the vault ever stores.",
  },
  {
    k: "Sign",
    t: "Every bit opens one secret",
    b: "The transfer is hashed into 256 bits: amount, recipient, chain, vault, nonce, expiry and your next key. For each bit you reveal one secret of its pair. A 0 opens the first, a 1 opens the second.",
  },
  {
    k: "Verify",
    t: "The vault rebuilds your key",
    b: "The contract hashes every revealed secret, adds the hashes you kept closed and rebuilds the commitment. One wrong byte anywhere and it no longer matches. Your wallet signature is checked in the same call.",
  },
  {
    k: "Rotate",
    t: "Used once, then retired",
    b: "The same transfer installs your next commitment. A revealed key can never sign again, so a recorded signature is worth nothing to anyone who copies it.",
  },
];

const BITS = [1, 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, 0, 0, 1, 0, 1];

const SPECS: [string, string][] = [
  ["Hash function", "keccak256, the Keccak permutation behind SHA-3"],
  ["Signature", "Lamport one-time signature over a 256-bit digest"],
  ["Quantum security", "About 2^128 work for the best known quantum search"],
  ["Signature size", "16 KB per transfer, about 678k gas on chain"],
  ["Bound to", "Chain, vault, owner, nonce, recipient, amount, expiry"],
  ["Classical layer", "Your wallet's ECDSA signature on every call"],
];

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
        <span className="lp-commit-label mono">Commitment</span>
        <span className="lp-commit-key mono">
          <b className="old">key #7 0x5f2c…a91e</b>
          <b className="new">key #8 0x93d0…17b4</b>
        </span>
        <span className="lp-commit-ok">Match</span>
      </div>
      <div className="lp-caption mono">16 of 256 pairs shown</div>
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
            Quantum Transfer signs with keys made of hashes, the oldest and best understood idea in post-quantum
            cryptography and the same family as the standardized SLH-DSA, LMS and XMSS schemes. We bring it to everyday ETH
            transfers, on top of the wallet you already use.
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
            <h3 className="display z2">keccak256 one-time keys</h3>
            <p className="z1">
              Against hashes, the best known quantum attack is Grover's search, which only takes a square root: 2^256
              becomes 2^128. That is still far beyond any computer that will ever be built.
            </p>
            <div className="vs-meter ok z2"><i /><span className="mono">Holds at 2^128</span></div>
          </article>
        </div>

        <dl className="tech-specs">
          {SPECS.map(([k, v]) => (
            <div key={k} data-reveal="up">
              <dt className="mono">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
