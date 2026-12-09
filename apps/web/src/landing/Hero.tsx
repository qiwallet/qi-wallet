import { useLayoutEffect, useRef, type ReactNode } from "react";
import { gsap, SplitText, flyInChars, reducedMotion, scrollToTarget, DESKTOP } from "../lib/motion";
import { launchApp } from "../lib/launch";
import { Phone } from "../components/Phone";
import { QubitButton } from "../components/QubitButton";
import { EthTicker } from "./EthPrice";

export function Hero(): ReactNode {
  const root = useRef<HTMLElement>(null);
  const phone = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const ctx = gsap.context(() => {
      const split = new SplitText(".hero-title .line", { type: "words,chars", wordsClass: "wd", charsClass: "ch" });
      if (!reducedMotion()) {
        const intro = gsap.timeline({ defaults: { ease: "expo.out" } });
        intro
          .add(flyInChars(split.chars, { delay: 0.15 }), 0)
          .from(".hero-lead, .hero-cta > *, .hero-ticker", { y: 40, opacity: 0, duration: 1.2, stagger: 0.08, clearProps: "transform" }, 0.9)
          .from(".hero-visual .phone-stage", { y: 260, rotateX: 40, opacity: 0, duration: 1.8 }, 0.35)
          .from(".float-card", { scale: 0.4, opacity: 0, duration: 1.1, stagger: 0.12, ease: "back.out(1.8)" }, 1.1)
          .from(".hero-mega", { scale: 0.7, opacity: 0, duration: 2.2 }, 0);

        const mm = gsap.matchMedia();
        mm.add(DESKTOP, () => {
          gsap.set(".hero-curtain.top", { yPercent: -101 });
          gsap.set(".hero-curtain.bottom", { yPercent: 101 });
          gsap.set(".hero-visual .phone", { rotateY: -18, rotateX: 8 });
          const tl = gsap.timeline({
            scrollTrigger: { trigger: el, start: "top top", end: "+=110%", pin: true, scrub: 0.7, anticipatePin: 1 },
          });
          tl.to(".hero-mega", { yPercent: -18, scale: 1.25, opacity: 0.5, ease: "none" }, 0)
            .to(split.chars, { y: () => gsap.utils.random(-420, 120), x: () => gsap.utils.random(-260, 260), rotation: () => gsap.utils.random(-90, 90), opacity: 0, stagger: { each: 0.004, from: "edges" }, ease: "power2.in" }, 0.05)
            .to(".hero-lead, .hero-cta, .hero-ticker", { y: -80, opacity: 0, ease: "power1.in" }, 0)
            .to(".hero-visual", { y: -40, scale: 1.06, ease: "power1.inOut" }, 0)
            .to(".hero-visual .phone", { rotateY: 160, rotateX: 4, ease: "power1.inOut" }, 0)
            .to(".float-card", { z: 400, opacity: 0, stagger: 0.05, ease: "power2.in" }, 0.05)
            .to(".hero-curtain", { yPercent: 0, ease: "power3.inOut" }, 0.62);
        });
      }
      return () => split.revert();
    }, el);

    let frame = 0;
    let tx = 0, ty = 0, cx = 0, cy = 0;
    const onMove = (e: PointerEvent): void => {
      tx = e.clientX / window.innerWidth - 0.5;
      ty = e.clientY / window.innerHeight - 0.5;
      if (!frame) frame = requestAnimationFrame(loop);
    };
    const loop = (): void => {
      cx += (tx - cx) * 0.08;
      cy += (ty - cy) * 0.08;
      el.style.setProperty("--px", cx.toFixed(4));
      el.style.setProperty("--py", cy.toFixed(4));
      frame = Math.abs(tx - cx) + Math.abs(ty - cy) > 0.0005 ? requestAnimationFrame(loop) : 0;
    };
    if (!reducedMotion()) window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(frame);
      ctx.revert();
    };
  }, []);

  return (
    <section className="hero" id="top" ref={root}>
      <div className="hero-bg lattice" aria-hidden="true" />
      <div className="hero-glow" aria-hidden="true" />
      <div className="hero-mega display" aria-hidden="true">Qi</div>
      <div className="wrap hero-grid">
        <div className="hero-copy">
          <h1 className="hero-title display">
            <span className="line">Smart before</span>
            <span className="line">you sign.</span>
            <span className="line accent">Safe after Q-Day.</span>
          </h1>
          <p className="hero-lead">
            One wallet for Quantum Trade, Quantum Shield and Quantum Transfer. Read any request in plain words, run every
            buy through Quantum Check, and sign with hash-based one-time keys that tomorrow's computers cannot forge.
          </p>
          <div className="hero-cta">
            <QubitButton href="/app" onClick={(e) => launchApp(e.currentTarget, "/app")}>Open Qi Wallet</QubitButton>
            <QubitButton variant="glass" onClick={() => scrollToTarget("#tech")}>See the technology</QubitButton>
          </div>
          <div className="hero-ticker">
            <EthTicker />
          </div>
        </div>
        <div className="hero-visual">
          <div className="hero-tilt" data-float="slow">
            <Phone screen="wallet" width={286} ref={phone} />
          </div>
          <div className="float fc1"><div className="float-card glass"><b className="dot ok" />Quantum signature verified</div></div>
          <div className="float fc2"><div className="float-card glass"><b className="dot bad" />Unlimited approval blocked</div></div>
          <div className="float fc3"><div className="float-card glass"><span className="mono">KEY #7</span> retired, #8 armed</div></div>
        </div>
      </div>
      <button className="scroll-hint" onClick={() => scrollToTarget("#threats")} aria-label="Scroll to the next section">
        <span />
      </button>
      <div className="hero-curtain top" aria-hidden="true" />
      <div className="hero-curtain bottom" aria-hidden="true" />
    </section>
  );
}
