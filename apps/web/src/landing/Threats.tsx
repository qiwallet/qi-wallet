import { useLayoutEffect, useRef, type ReactNode } from "react";
import { gsap, SplitText, ScrollTrigger, flyInChars, reducedMotion, DESKTOP, COMPACT } from "../lib/motion";

type Stat = { value: number; prefix?: string; suffix?: string; decimals?: number; label: string; source: string };

const STATS: Stat[] = [
  {
    value: 83.85, prefix: "$", suffix: "M", decimals: 2,
    label: "stolen by wallet drainers in 2025, from 106,106 victims.",
    source: "https://drops.scamsniffer.io/scam-sniffer-2025-crypto-phishing-losses-fall-83-to-84-million/",
  },
  {
    value: 207, prefix: "+", suffix: "%",
    label: "jump in signature phishing losses in January 2026 against the month before.",
    source: "https://decrypt.co/357450/signature-phishing-up-200-as-january-losses-pass-6m",
  },
  {
    value: 62, prefix: "$", suffix: "M",
    label: "lost in two copy-paste address poisoning cases, December 2025 and January 2026.",
    source: "https://cointelegraph.com/news/over-62m-lost-address-poisoning-since-december-scam-sniffer",
  },
  {
    value: 38, suffix: "%",
    label: "of 2025 drainer losses in cases above $1M came from permit-style signatures.",
    source: "https://drops.scamsniffer.io/scam-sniffer-2025-crypto-phishing-losses-fall-83-to-84-million/",
  },
];

function format(v: number, s: Stat): string {
  return `${s.prefix ?? ""}${v.toLocaleString("en-US", { minimumFractionDigits: s.decimals ?? 0, maximumFractionDigits: s.decimals ?? 0 })}${s.suffix ?? ""}`;
}

export function Threats(): ReactNode {
  const root = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ctx = gsap.context(() => {
      const split = new SplitText(".threats-title", { type: "chars,words", charsClass: "ch" });
      const counters = gsap.utils.toArray<HTMLElement>(".threat-stat");
      const runCount = (node: HTMLElement): void => {
        const stat = STATS[Number(node.dataset.i)];
        if (!stat || node.dataset.done) return;
        node.dataset.done = "1";
        const obj = { v: 0 };
        gsap.to(obj, { v: stat.value, duration: 1.6, ease: "power3.out", onUpdate: () => { node.textContent = format(obj.v, stat); } });
      };
      if (reducedMotion()) {
        counters.forEach((n) => { const s = STATS[Number(n.dataset.i)]; if (s) n.textContent = format(s.value, s); });
        return () => split.revert();
      }
      gsap.set(".threats-open", { scaleY: 1 });
      gsap.to(".threats-open", { scaleY: 0, ease: "power3.inOut", scrollTrigger: { trigger: el, start: "top 85%", end: "top 25%", scrub: 0.6 } });

      ScrollTrigger.create({ trigger: el, start: "top 60%", once: true, onEnter: () => { flyInChars(split.chars, { spread: 0.6 }); } });

      const mm = gsap.matchMedia();
      mm.add(DESKTOP, () => {
        const track = el.querySelector<HTMLElement>(".threats-track");
        if (!track) return;
        const distance = (): number => track.scrollWidth - window.innerWidth + 80;
        const tween = gsap.to(track, {
          x: () => -distance(),
          ease: "none",
          scrollTrigger: { trigger: ".threats-pin", start: "top top", end: () => `+=${distance()}`, pin: true, scrub: 0.8, invalidateOnRefresh: true, anticipatePin: 1 },
        });
        gsap.to(".threats-mega", { xPercent: -30, ease: "none", scrollTrigger: { trigger: ".threats-pin", start: "top top", end: () => `+=${distance()}`, scrub: 1 } });
        gsap.utils.toArray<HTMLElement>(".threat-card").forEach((card) => {
          gsap.fromTo(card, { rotateY: -24, z: -160, opacity: 0.35 }, {
            rotateY: 0, z: 0, opacity: 1, ease: "power2.out",
            scrollTrigger: { trigger: card, containerAnimation: tween, start: "left 95%", end: "left 55%", scrub: true },
          });
          const counter = card.querySelector<HTMLElement>(".threat-stat");
          if (counter) ScrollTrigger.create({ trigger: card, containerAnimation: tween, start: "left 70%", onEnter: () => runCount(counter) });
        });
      });
      mm.add(COMPACT, () => {
        counters.forEach((n) => ScrollTrigger.create({ trigger: n, start: "top 85%", once: true, onEnter: () => runCount(n) }));
      });
      return () => split.revert();
    }, el);
    return () => ctx.revert();
  }, []);

  return (
    <section className="threats" id="threats" ref={root}>
      <div className="threats-open" aria-hidden="true" />
      <div className="threats-pin">
        <div className="threats-mega display" aria-hidden="true">REFUSE</div>
        <div className="threats-head wrap">
          <span className="eyebrow" data-reveal="eyebrow">Today's problem</span>
          <h2 className="threats-title display">Drains and rugs happen in one signature.</h2>
        </div>
        <div className="threats-track">
          {STATS.map((s, i) => (
            <article className="threat-card" key={s.label}>
              <div className="threat-face glass" data-tilt="9">
                <span className="threat-index mono z1">0{i + 1}</span>
                <div className="threat-stat display z3" data-i={i}>{format(0, s)}</div>
                <p className="z2">{s.label}</p>
                <a className="threat-src z1" href={s.source} target="_blank" rel="noopener noreferrer">Source <span aria-hidden="true">{"↗"}</span></a>
              </div>
            </article>
          ))}
          <article className="threat-card threat-final-wrap">
            <div className="threat-final" data-tilt="7">
              <span className="eyebrow z1">The difference</span>
              <p className="display z3">Most wallets warn you. <span className="accent">Qi Wallet stops the buy.</span></p>
              <p className="threat-final-sub z2">Warnings can be clicked through. A rule inside your account cannot.</p>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
