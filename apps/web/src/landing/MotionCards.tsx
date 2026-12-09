import { useEffect, useLayoutEffect, useRef, type ReactNode, type PointerEvent } from "react";
import { gsap, reducedMotion } from "../lib/motion";

export type MotionCard = { id: string; title: string; caption: string; planned?: boolean };

export const CARDS: MotionCard[] = [
  { id: "drain-blocked", title: "Quantum Shield", caption: "An unlimited approval, translated and blocked." },
  { id: "safe-swap", title: "Quantum Trade", caption: "With Quantum Shield on, the default, buys of tokens that fail Quantum Check are stopped." },
  { id: "quantum-switch", title: "Quantum Switch", caption: "Upgrade the math, keep your funds.", planned: true },
  { id: "radar", title: "Quantum Radar", caption: "Check any address. No connect, no signature." },
  { id: "qi-mind", title: "Qi Mind", caption: "Our own AI, built around quantum security. You sign." },
  { id: "logo-reveal", title: "Qi Wallet", caption: "Smart before you sign. Safe after Q-Day." },
];

function Card({ card, index }: { card: MotionCard; index: number }): ReactNode {
  const ref = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.muted = true;
    v.defaultMuted = true;
    v.playsInline = true;
    v.setAttribute("muted", "");
    v.setAttribute("playsinline", "");
    const io = new IntersectionObserver(([entry]) => {
      if (!entry) return;
      if (entry.isIntersecting && !reducedMotion()) void v.play().catch(() => undefined);
      else v.pause();
    }, { threshold: 0.35 });
    io.observe(v);
    return () => io.disconnect();
  }, []);

  const onMove = (e: PointerEvent<HTMLElement>): void => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty("--rx", `${((e.clientY - r.top) / r.height - 0.5) * -10}deg`);
    el.style.setProperty("--ry", `${((e.clientX - r.left) / r.width - 0.5) * 12}deg`);
    el.style.setProperty("--gx", `${((e.clientX - r.left) / r.width) * 100}%`);
  };
  const onLeave = (): void => {
    ref.current?.style.setProperty("--rx", "0deg");
    ref.current?.style.setProperty("--ry", "0deg");
  };

  return (
    <figure className="mcard" ref={ref} onPointerMove={onMove} onPointerLeave={onLeave} data-float="slow" style={{ animationDelay: `${-index * 1.7}s`, ["--i" as string]: index % 3 }}>
      <div className="mcard-inner glass">
        <div className="mcard-media">
          <video ref={video} muted loop playsInline autoPlay preload="metadata" poster={`/media/${card.id}-poster.jpg`}>
            <source src={`/media/${card.id}.webm`} type="video/webm" />
            <source src={`/media/${card.id}.mp4`} type="video/mp4" />
          </video>
          <span className="mcard-shutter" aria-hidden="true" />
        </div>
        <figcaption>
          <b className="display">
            {card.title}
            {card.planned && <>{" "}<span className="status status-planned" style={{ verticalAlign: "middle", fontSize: 11 }}>Planned</span></>}
          </b>
          <span>{card.caption}</span>
        </figcaption>
        <span className="mcard-gloss" aria-hidden="true" />
      </div>
    </figure>
  );
}

export function MotionCards(): ReactNode {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const cards = Array.from(el.querySelectorAll<HTMLElement>(".mcard"));
    if (reducedMotion()) {
      cards.forEach((c) => c.classList.add("in"));
      return;
    }
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("in");
        io.unobserve(entry.target);
      }
    }, { threshold: 0.12 });
    cards.forEach((c) => io.observe(c));
    return () => io.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el || reducedMotion()) return;
    const ctx = gsap.context(() => {
      gsap.fromTo(".cards-mega", { xPercent: -10 }, { xPercent: 10, ease: "none", scrollTrigger: { trigger: el, start: "top bottom", end: "bottom top", scrub: 1 } });
    }, el);
    return () => ctx.revert();
  }, []);

  return (
    <section className="cards" id="motion" ref={root}>
      <div className="cards-mega display" aria-hidden="true">IN MOTION</div>
      <div className="wrap">
        <div className="section-head">
          <span className="eyebrow" data-reveal="eyebrow">See it work</span>
          <h2 className="display" data-reveal="lines">Six moments where Qi steps in.</h2>
        </div>
        <div className="cards-grid">
          {CARDS.map((c, i) => <Card card={c} index={i} key={c.id} />)}
        </div>
      </div>
    </section>
  );
}
