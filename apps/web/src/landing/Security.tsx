import type { ReactNode } from "react";

type Claim = { shape: "hex" | "bolt" | "clock"; t: string; b: string };

const CLAIMS: Claim[] = [
  {
    shape: "hex",
    t: "Two keys, two kinds of math",
    b: "Every Quantum Transfer needs your wallet's ECDSA signature and a one-time keccak256 signature. A quantum computer that derives your wallet key still cannot move vault ETH.",
  },
  {
    shape: "bolt",
    t: "No admin, no upgrades, no fees",
    b: "Nobody can change the vault code, pause it, freeze it or take a cut. What you deposit answers to your keys and nothing else.",
  },
  {
    shape: "clock",
    t: "A guarded way out",
    b: "Lost your backup? A wallet-only exit opens after a public 7-day timelock, and only your quantum key can cancel an exit you did not ask for.",
  },
];

function Glyph({ shape }: { shape: Claim["shape"] }): ReactNode {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      {shape === "hex" && <path d="M16 3l11 6.3v13.4L16 29 5 22.7V9.3z M16 10l5.5 3.2v6.4L16 22.8l-5.5-3.2v-6.4z" />}
      {shape === "bolt" && <path d="M16 3l11 4v8c0 7-4.7 12-11 14C9.7 27 5 22 5 15V7zM12 16l3 3 6-6" />}
      {shape === "clock" && <path d="M16 4a12 12 0 1 0 0 24 12 12 0 0 0 0-24zM16 9v7l5 3" />}
    </svg>
  );
}

export function Security(): ReactNode {
  return (
    <section className="security" id="security">
      <div className="wrap">
        <div className="section-head">
          <span className="eyebrow" data-reveal="eyebrow">Security claims</span>
          <h2 className="display" data-reveal="lines">What we promise, written into the contract.</h2>
          <p data-reveal="up">Each claim is enforced by code, not by a policy page.</p>
        </div>
        <div className="claims">
          {CLAIMS.map((c, i) => (
            <article className="claim glass" key={c.t} data-reveal="card" data-tilt="8" style={{ ["--i" as string]: i }}>
              <span className="claim-icon z2"><Glyph shape={c.shape} /></span>
              <h3 className="z2">{c.t}</h3>
              <p className="z1">{c.b}</p>
              <span className="claim-n mono z1">0{i + 1}</span>
            </article>
          ))}
        </div>
        <div className="claims-proof" data-reveal="up">
          <span><b className="display">247</b> automated contract tests</span>
          <span><b className="display">0</b> admin keys</span>
          <span><b className="display">32 B</b> stored per vault key</span>
          <span><b className="display">2^128</b> quantum work to forge</span>
        </div>
      </div>
    </section>
  );
}
