import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { gsap, ScrollTrigger, reducedMotion, scrollToTarget, DESKTOP, COMPACT } from "../lib/motion";
import { Phone } from "../components/Phone";
import type { ScreenId } from "../screens/Screens";

type Step = { id: ScreenId; title: string; body: string; chips: [string, "ok" | "bad"][] };

const STEPS: Step[] = [
  {
    id: "shield",
    title: "Quantum Shield",
    body: "Paste any request and read it in plain words. Dangerous ones are marked Blocked with the reason and a safe next step, never a wall of hex.",
    chips: [["Unlimited approval blocked", "bad"], ["Spender not verified", "bad"], ["Look-alike recipient held", "ok"]],
  },
  {
    id: "trade",
    title: "Quantum Trade",
    body: "Every launchpad token appears the moment it launches, with price, market cap and a Quantum Check. Press and hold to buy, so a stray tap never spends.",
    chips: [["Launched 40 s ago", "ok"], ["Liquidity locked forever", "ok"], ["Top wallets hold 84%", "bad"]],
  },
  {
    id: "transfer",
    title: "Quantum Transfer",
    body: "A small step-by-step sheet signs your transfer with a one-time hash key, verifies it on your device and hands you a Quantum Receipt.",
    chips: [["256 secrets revealed", "ok"], ["Key #7 retired", "ok"], ["Key #8 armed", "ok"]],
  },
  {
    id: "radar",
    title: "Quantum Radar",
    body: "Watch keys get exposed live as people sign, then check any address for exposure, approvals and risky delegations.",
    chips: [["Live from the latest block", "ok"], ["Public key exposed", "bad"], ["Smart account", "ok"]],
  },
];

export function AppDemo(): ReactNode {
  const root = useRef<HTMLElement>(null);
  const [active, setActive] = useState(0);
  const activeRef = useRef(0);
  const pinRef = useRef<ScrollTrigger | null>(null);

  const go = (i: number): void => {
    const st = pinRef.current;
    if (st) {
      scrollToTarget(st.start + ((i + 0.5) / STEPS.length) * (st.end - st.start));
    } else {
      activeRef.current = i;
      setActive(i);
    }
  };

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ctx = gsap.context(() => {
      if (reducedMotion()) return;
      gsap.from(".demo-head > *, .demo-tab", { y: 40, opacity: 0, duration: 1, stagger: 0.07, ease: "expo.out", scrollTrigger: { trigger: el, start: "top 75%", once: true } });
      gsap.from(".demo-float", { y: 200, rotateX: 35, opacity: 0, duration: 1.6, ease: "expo.out", scrollTrigger: { trigger: el, start: "top 75%", once: true } });
      const mm = gsap.matchMedia();
      mm.add(DESKTOP, () => {
        gsap.set(".demo-phone .phone", { rotateY: -22, rotateX: 6 });
        const tl = gsap.timeline({
          scrollTrigger: {
            trigger: ".demo-pin",
            start: "top top",
            end: "+=320%",
            pin: true,
            scrub: 0.8,
            anticipatePin: 1,
            onUpdate: (self) => {
              const seg = self.progress * STEPS.length;
              el.style.setProperty("--seg", (seg % 1).toFixed(3));
              const next = Math.min(STEPS.length - 1, Math.floor(seg));
              if (next !== activeRef.current) {
                activeRef.current = next;
                setActive(next);
              }
            },
          },
        });
        pinRef.current = tl.scrollTrigger ?? null;
        tl.to(".demo-phone .phone", { rotateY: 18, rotateX: 2, duration: 1, ease: "sine.inOut" })
          .to(".demo-phone .phone", { rotateY: -14, rotateX: 8, duration: 1, ease: "sine.inOut" })
          .to(".demo-phone .phone", { rotateY: 10, rotateX: 4, duration: 1, ease: "sine.inOut" })
          .to(".demo-phone .phone", { rotateY: -6, rotateX: 6, duration: 1, ease: "sine.inOut" });
        gsap.to(".demo-orbit", { rotate: 200, ease: "none", scrollTrigger: { trigger: ".demo-pin", start: "top top", end: "+=320%", scrub: 1 } });
        return () => { pinRef.current = null; };
      });
      mm.add(COMPACT, () => {
        let timer = 0;
        const stop = (): void => { window.clearInterval(timer); timer = 0; };
        ScrollTrigger.create({
          trigger: el,
          start: "top 80%",
          end: "bottom 20%",
          onToggle: (self) => {
            stop();
            if (self.isActive) {
              timer = window.setInterval(() => {
                activeRef.current = (activeRef.current + 1) % STEPS.length;
                setActive(activeRef.current);
              }, 3600);
            }
          },
        });
        return stop;
      });
    }, el);
    return () => ctx.revert();
  }, []);

  const current = STEPS[active] ?? STEPS[0]!;

  return (
    <section className="demo" id="app" ref={root}>
      <div className="demo-pin wrap">
        <div className="demo-num display" aria-hidden="true">
          <span key={active}>0{active + 1}</span>
        </div>
        <div className="demo-copy">
          <div className="demo-head">
            <span className="eyebrow">Inside the app</span>
            <h2 className="demo-title display">Four moments that feel different.</h2>
          </div>
          <ol className="demo-tabs">
            {STEPS.map((s, i) => (
              <li key={s.id} className={`demo-tab ${i === active ? "on" : ""} ${i < active ? "done" : ""}`}>
                <button onClick={() => go(i)} aria-current={i === active ? "step" : undefined}>
                  <span className="demo-tab-n mono">0{i + 1}</span>
                  <span className="demo-tab-t">{s.title}</span>
                  <span className="demo-tab-bar" aria-hidden="true"><i /></span>
                </button>
                <div className="demo-tab-body">
                  <p>{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
        <div className="demo-phone">
          <div className="demo-orbit" aria-hidden="true"><i /><i /><i /></div>
          <div className="demo-float" data-float="slow">
            <Phone screen={current.id} width={316} />
          </div>
          <div className="demo-chips" key={current.id} aria-live="polite">
            {current.chips.map(([label, tone], i) => (
              <span className={`demo-chip glass chip-${i}`} key={label} style={{ animationDelay: `${0.12 + i * 0.12}s` }}>
                <b className={`dot ${tone}`} />
                {label}
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
