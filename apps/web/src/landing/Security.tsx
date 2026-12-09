import type { ReactNode } from "react";

type Claim = { shape: "hex" | "circle" | "ring" | "lock" | "bolt" | "clock"; t: string; b: string };

const CLAIMS: Claim[] = [
  {
    shape: "hex",
    t: "Two keys, two kinds of math",
    b: "Every Quantum Transfer needs your wallet's ECDSA signature and a one-time keccak256 signature. A quantum computer that derives your wallet key still cannot move vault ETH.",
  },
  {
    shape: "ring",
    t: "One-time by construction",
    b: "Each transfer installs the next key in the same call. The vault never accepts the same commitment twice, so no key can sign a second time.",
  },
  {
    shape: "circle",
    t: "Bound to exactly one transfer",
    b: "The signature covers the chain, the vault, your address, the nonce, the recipient, the amount and an expiry. It cannot be replayed anywhere else.",
  },
  {
    shape: "lock",
    t: "Secrets never leave your device",
    b: "The 512 secrets are created and kept on your device and leave it only as an encrypted backup you export. The vault sees a 32-byte commitment and the half you reveal.",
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
      {shape === "ring" && <path d="M16 4a12 12 0 1 0 0 24 12 12 0 0 0 0-24zM13.2 12.4L16.6 10v12M13 22h7.2" />}
      {shape === "circle" && <path d="M16 4a12 12 0 1 0 0 24 12 12 0 0 0 0-24zM10.5 16.5l3.8 3.8 7.5-8.5" />}
      {shape === "lock" && <path d="M8 14h16v13H8zM11 14v-4a5 5 0 0 1 10 0v4M16 19v3" />}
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
