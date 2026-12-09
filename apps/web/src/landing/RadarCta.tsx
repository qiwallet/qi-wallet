import { useState, type FormEvent, type ReactNode } from "react";
import { launchApp } from "../lib/launch";
import { QubitButton } from "../components/QubitButton";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function RadarCta(): ReactNode {
  const [value, setValue] = useState("");
  const [error, setError] = useState(false);
  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const v = value.trim();
    if (!ADDRESS.test(v)) {
      setError(true);
      return;
    }
    launchApp(document.querySelector(".radar-form .qb"), `/app/radar?address=${v}`);
  };
  return (
    <section className="radar-cta" id="radar">
      <div className="wrap">
        <div className="radar-box glass" data-tilt="3">
          <div className="radar-rings" aria-hidden="true"><i /><i /><i /><b /></div>
          <span className="eyebrow" data-reveal="eyebrow">Quantum Radar</span>
          <h2 className="display" data-reveal="lines">Is your wallet already exposed?</h2>
          <p data-reveal="up">Paste any address. No connect, no signature. Nothing you paste is stored.</p>
          <form className="radar-form" onSubmit={submit} noValidate>
            <label className="sr-only" htmlFor="radar-input">Wallet address</label>
            <input
              id="radar-input"
              className={`mono ${error ? "bad" : ""}`}
              placeholder="0x..."
              value={value}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => { setValue(e.target.value); setError(false); }}
            />
            <QubitButton type="submit">Scan</QubitButton>
          </form>
          {error && <p className="radar-err" role="alert">That does not look like an address. It starts with 0x and has 40 more characters.</p>}
        </div>
      </div>
    </section>
  );
}
