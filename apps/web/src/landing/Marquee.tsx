import { useEffect, useRef, type ReactNode } from "react";
import { gsap, ScrollTrigger, reducedMotion } from "../lib/motion";

type Props = { words: string[]; reverse?: boolean; tone?: "accent" | "line" };

export function Marquee({ words, reverse = false, tone = "line" }: Props): ReactNode {
  const track = useRef<HTMLDivElement>(null);
  const band = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = track.current;
    const wrap = band.current;
    if (!el || !wrap || reducedMotion()) return;
    let x = 0;
    let boost = 0;
    let visible = false;
    const dir = reverse ? 1 : -1;
    const half = (): number => el.scrollWidth / 2;
    const st = ScrollTrigger.create({
      trigger: wrap,
      start: "top bottom",
      end: "bottom top",
      onToggle: (self) => { visible = self.isActive; },
      onUpdate: (self) => { boost = gsap.utils.clamp(-14, 14, self.getVelocity() / 260); },
    });
    const tick = (_t: number, dt: number): void => {
      if (!visible) return;
      boost *= 0.92;
      x += (dir * (0.045 * dt)) + dir * Math.abs(boost) * (boost >= 0 ? 1 : -1) * 0.9;
      const w = half();
      if (w > 0) x = ((x % w) + w) % w - w;
      el.style.transform = `translate3d(${x.toFixed(1)}px,0,0) skewX(${(-boost * 0.9).toFixed(2)}deg)`;
    };
    gsap.ticker.add(tick);
    return () => {
      gsap.ticker.remove(tick);
      st.kill();
    };
  }, [reverse]);

  const items = [...words, ...words];
  return (
    <div className={`marquee marquee-${tone}`} ref={band} aria-hidden="true">
      <div className="marquee-track" ref={track}>
        {[...items, ...items].map((w, i) => (
          <span key={i} className="marquee-item display">
            {w}
            <i className="marquee-dot" />
          </span>
        ))}
      </div>
    </div>
  );
}
