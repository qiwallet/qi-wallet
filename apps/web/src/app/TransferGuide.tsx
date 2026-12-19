import { useEffect, useRef, useState, type ReactNode } from "react";
import { QUANTUM_VAULT } from "../lib/quantum";
import { persisted } from "../lib/store";
import { Icon } from "../native/icons";
import { Sheet } from "../native/Sheet";

/** True once the user ticked "Do not show this again". */
export const transferGuideSeen = persisted<boolean>("qi-guide-transfer", false);

type Slide = { icon: ReactNode; step: string; title: string; text: string };

function slides(live: boolean): Slide[] {
  const list: Slide[] = [
    {
      icon: Icon.quantum,
      step: "Quantum Transfer",
      title: "Two keys for every send",
      text: "Your wallet and a Quantum Key made on this device both sign every transfer. One signature without the other is refused.",
    },
    {
      icon: Icon.key,
      step: "Step 1",
      title: "Create your Quantum Key",
      text: "Open Settings, then Quantum Keys. The key is made and kept on this device. Wallets with 24 words bring it back from the phrase; others use the encrypted backup file.",
    },
    {
      icon: Icon.lock,
      step: "Step 2",
      title: "Open your Quantum Vault",
      text: "Deposit ETH into the vault. Every Quantum Transfer then needs your wallet signature plus your Quantum Key.",
    },
    {
      icon: Icon.receive,
      step: "Step 3",
      title: "Choose the recipient",
      text: "Paste, scan or pick a saved address, then enter the amount. A look-alike of a saved address is flagged before you continue.",
    },
    {
      icon: Icon.hex,
      step: "Step 4",
      title: "Sign on this device",
      text: "Your Quantum Key signs the exact recipient, amount and expiry with hashes alone. The signature is checked here before anything is sent.",
    },
    {
      icon: Icon.doc,
      step: "Step 5",
      title: "Confirm and keep the receipt",
      text: "Confirm in your wallet. The receipt shows the key that signed, the message and the signature number.",
    },
  ];
  if (!live) {
    list.push({
      icon: Icon.refresh,
      step: "Rehearsal mode",
      title: "Practice every step",
      text: "Until the Quantum Vault opens on this network, a transfer runs the full signing on this device and sends nothing.",
    });
  }
  return list;
}

export function TransferGuide({ open, onClose }: { open: boolean; onClose: () => void }): ReactNode {
  const list = slides(QUANTUM_VAULT.address !== null);
  const [index, setIndex] = useState(0);
  const [hide, setHide] = useState(false);
  const track = useRef<HTMLDivElement>(null);
  const last = list.length - 1;

  useEffect(() => {
    if (!open) return;
    setIndex(0);
    setHide(false);
    track.current?.scrollTo({ left: 0 });
  }, [open]);

  const go = (next: number): void => {
    const el = track.current;
    const to = Math.max(0, Math.min(last, next));
    if (el) el.scrollTo({ left: to * el.clientWidth, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    setIndex(to);
  };

  const onScroll = (): void => {
    const el = track.current;
    if (el && el.clientWidth > 0) setIndex(Math.round(el.scrollLeft / el.clientWidth));
  };

  const finish = (): void => {
    if (hide) transferGuideSeen.set(true);
    onClose();
  };

  return (
    <Sheet open={open} onClose={finish} title="How it works" accessory={<button className="link-btn" onClick={finish}>Skip</button>}>
      <div className="guide">
        <div className="guide-track" ref={track} onScroll={onScroll}>
          {list.map((s, n) => (
            <section key={s.title} className={`guide-slide ${n === index ? "on" : ""}`} aria-roledescription="slide" aria-label={`${n + 1} of ${list.length}`} aria-hidden={n !== index}>
              <span className="guide-orb" aria-hidden="true">{s.icon}</span>
              <small className="guide-step mono">{s.step}</small>
              <h3 className="display">{s.title}</h3>
              <p>{s.text}</p>
            </section>
          ))}
        </div>
        <div className="guide-dots" role="group" aria-label="Slides">
          {list.map((s, n) => (
            <button key={s.title} className={n === index ? "on" : ""} aria-label={`Show slide ${n + 1}`} aria-current={n === index} onClick={() => go(n)} />
          ))}
        </div>
        <label className="guide-hide">
          <input type="checkbox" checked={hide} onChange={(e) => setHide(e.target.checked)} />
          <span>Do not show this again</span>
        </label>
        <div className="guide-nav">
          <button className="btn quiet" onClick={() => go(index - 1)} disabled={index === 0}>Back</button>
          {index < last ? <button className="btn" onClick={() => go(index + 1)}>Next</button> : <button className="btn" onClick={finish}>Start</button>}
        </div>
      </div>
    </Sheet>
  );
}
