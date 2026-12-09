import { useLayoutEffect, useRef, type ReactNode } from "react";
import { gsap, SplitText, ScrollTrigger, flyInChars, reducedMotion, DESKTOP } from "../lib/motion";

const LAYERS: { n: string; title: string; body: string; planned?: boolean }[] = [
  { n: "01", title: "Quantum Shield on your device", body: "Any request decoded into plain words, with a verdict and its reason. On by default, it stops buys of tokens that fail Quantum Check and holds look-alike recipients." },
  { n: "02", title: "The Second Key", body: "A co-signer designed to sign only what passes Quantum Check and your own rules, so a stolen phone key alone is not enough.", planned: true },
  { n: "03", title: "The account itself", body: "A policy hook inside the smart account, designed to refuse unlimited approvals, unknown recipients and blind permits even when both keys sign.", planned: true },
];

export function Layers(): ReactNode {
  const root = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ctx = gsap.context(() => {
      const split = new SplitText(".layers-title", { type: "chars,words", charsClass: "ch" });
      if (reducedMotion()) return () => split.revert();
      ScrollTrigger.create({ trigger: el, start: "top 65%", once: true, onEnter: () => { flyInChars(split.chars, { spread: 0.5 }); } });
      const mm = gsap.matchMedia();
      mm.add(DESKTOP, () => {
        gsap.set(".layer-step", { opacity: 0.35, x: -12 });
        const tl = gsap.timeline({
          scrollTrigger: { trigger: ".layers-pin", start: "top top", end: "+=220%", pin: true, scrub: 0.8, anticipatePin: 1 },
        });
        tl.fromTo(".slab-1", { z: 0 }, { z: 170, ease: "power2.inOut", duration: 1 }, 0)
          .fromTo(".slab-3", { z: 0 }, { z: -170, ease: "power2.inOut", duration: 1 }, 0)
          .fromTo(".layers-iso", { rotateZ: -28, rotateX: 58 }, { rotateZ: -42, rotateX: 62, duration: 3.2, ease: "none" }, 0)
          .to(".layer-step:nth-child(1)", { opacity: 1, x: 0, duration: 0.4 }, 0.5)
          .fromTo(".packet", { z: 420, opacity: 0 }, { z: 200, opacity: 1, duration: 0.5, ease: "power2.out" }, 0.8)
          .to(".slab-1", { "--hit": 1, duration: 0.2, yoyo: true, repeat: 1 }, 1.25)
          .to(".packet", { z: 10, duration: 0.5, ease: "power1.in" }, 1.3)
          .to(".layer-step:nth-child(2)", { opacity: 1, x: 0, duration: 0.4 }, 1.4)
          .to(".slab-2", { "--hit": 1, duration: 0.2, yoyo: true, repeat: 1 }, 1.75)
          .to(".packet", { z: -150, duration: 0.5, ease: "power1.in" }, 1.8)
          .to(".layer-step:nth-child(3)", { opacity: 1, x: 0, duration: 0.4 }, 2)
          .to(".packet", { scale: 1.6, duration: 0.15, ease: "power2.out" }, 2.3)
          .to(".slab-3", { "--hit": 1, duration: 0.3 }, 2.3)
          .to(".refused", { opacity: 1, scale: 1, duration: 0.35, ease: "back.out(2)" }, 2.35)
          .to(".packet", { opacity: 0, scale: 0.2, duration: 0.3 }, 2.55)
          .to(".slab-1", { z: 0, ease: "power3.inOut", duration: 0.7 }, 2.7)
          .to(".slab-3", { z: 0, ease: "power3.inOut", duration: 0.7 }, 2.7)
          .to(".slab-3", { "--hit": 0, duration: 0.4 }, 2.8);
      });
      return () => split.revert();
    }, el);
    return () => ctx.revert();
  }, []);

  return (
    <section className="layers" id="how" ref={root}>
      <div className="layers-pin wrap">
        <div className="layers-copy">
          <span className="eyebrow" data-reveal="eyebrow">How it protects</span>
          <h2 className="layers-title display">Three layers. The last one is your account.</h2>
          <ol className="layer-steps">
            {LAYERS.map((l) => (
              <li className="layer-step" key={l.n}>
                <span className="mono">{l.n}</span>
                <div>
                  <h3>
                    {l.title}
                    {l.planned && <>{" "}<span className="status status-planned" style={{ verticalAlign: "middle" }}>Planned</span></>}
                  </h3>
                  <p>{l.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
        <div className="layers-stage" aria-hidden="true" data-float="slow">
          <div className="layers-iso">
            <div className="slab slab-3"><span>On-chain guard</span></div>
            <div className="slab slab-2"><span>Second Key</span></div>
            <div className="slab slab-1"><span>Device firewall</span></div>
            <div className="packet"><span className="mono">approve(max)</span></div>
          </div>
          <div className="refused display">Refused</div>
        </div>
      </div>
    </section>
  );
}
