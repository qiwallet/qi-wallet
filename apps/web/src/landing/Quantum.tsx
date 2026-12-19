import { useLayoutEffect, useRef, type ReactNode } from "react";
import { gsap, SplitText, ScrollTrigger, flyInChars, reducedMotion } from "../lib/motion";

type Pt = { ax: number; ay: number; bx: number; by: number; d: number };

function buildPoints(): { pts: Pt[]; edges: [number, number][] } {
  const cols = 13, rows = 11, step = 0.072;
  const lattice: [number, number][] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      lattice.push([0.5 + (c - (cols - 1) / 2) * step + (r % 2 ? step / 2 : 0), 0.5 + (r - (rows - 1) / 2) * step * 0.87]);
    }
  }
  const n = lattice.length;
  const curve: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const y = (t - 0.5) * 3.4;
    const x = Math.cbrt(y * y - 2) + (Math.sin(i * 12.9898) * 0.06);
    curve.push([0.5 + x * 0.18 - 0.06, 0.5 + y * 0.12]);
  }
  curve.sort((a, b) => a[1] - b[1]);
  const pts: Pt[] = lattice.map(([bx, by], i) => {
    const [ax, ay] = curve[i] ?? [0.5, 0.5];
    return { ax, ay, bx, by, d: (Math.hypot(bx - 0.5, by - 0.5) * 1.6) % 1 };
  });
  const edges: [number, number][] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (c < cols - 1) edges.push([i, i + 1]);
      if (r < rows - 1) edges.push([i, i + cols - (r % 2 ? 0 : 1)]);
      if (r < rows - 1 && (r % 2 ? c < cols - 1 : c > 0)) edges.push([i, i + cols + (r % 2 ? 1 : 0)]);
    }
  }
  return { pts, edges: edges.filter(([a, b]) => b < pts.length && a !== b) };
}

const STEPS = [
  { k: "Today", t: "A Quantum Key on your device", b: "One hash-based key that signs again and again. New wallets bring it back with the same 24 words. Rehearse a transfer in the app." },
  { k: "Deployed", t: "The Quantum Vault", b: "The contract checks both signatures on every spend. Deployed on chain 4663, source verified, no admin, capped at 0.05 ETH per vault." },
  { k: "Planned", t: "The Quantum Switch", b: "A post-quantum key waits behind a hash. One timelocked step makes it count. Same address, same funds." },
];

export function Quantum(): ReactNode {
  const root = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const el = root.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    const ctx2d = cv.getContext("2d");
    if (!ctx2d) return;
    const { pts, edges } = buildPoints();
    const state = { p: 0 };
    let size = 0, dpr = 1, frame = 0;

    const resize = (): void => {
      const rect = cv.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      size = rect.width;
      cv.width = Math.round(rect.width * dpr);
      cv.height = Math.round(rect.width * dpr);
      draw();
    };
    const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const draw = (): void => {
      frame = 0;
      const c = ctx2d;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, size, size);
      const xy = pts.map((pt) => {
        const local = Math.min(1, Math.max(0, (state.p * 1.5 - pt.d * 0.5)));
        const e = ease(local);
        return [(pt.ax + (pt.bx - pt.ax) * e) * size, (pt.ay + (pt.by - pt.ay) * e) * size, e] as const;
      });
      const lineAlpha = Math.max(0, (state.p - 0.55) / 0.45);
      if (lineAlpha > 0) {
        c.strokeStyle = `rgba(197, 245, 54,${(0.32 * lineAlpha).toFixed(3)})`;
        c.lineWidth = 1;
        c.beginPath();
        for (const [a, b] of edges) {
          const pa = xy[a], pb = xy[b];
          if (!pa || !pb) continue;
          c.moveTo(pa[0], pa[1]);
          c.lineTo(pb[0], pb[1]);
        }
        c.stroke();
      }
      for (const [x, y, e] of xy) {
        const r = 2.2 + e * 1.6;
        c.fillStyle = e > 0.98 ? "#c5f536" : `rgba(${Math.round(150 + 47 * e)},${Math.round(160 + 85 * e)},${Math.round(150 - 96 * e)},${(0.6 + 0.4 * e).toFixed(2)})`;
        c.beginPath();
        c.arc(x, y, r, 0, Math.PI * 2);
        c.fill();
      }
    };
    const request = (): void => {
      if (!frame) frame = requestAnimationFrame(draw);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);

    const ctx = gsap.context(() => {
      const split = new SplitText(".quantum-title", { type: "chars,words", charsClass: "ch" });
      if (reducedMotion()) {
        state.p = 1;
        request();
        return () => split.revert();
      }
      ScrollTrigger.create({ trigger: el, start: "top 65%", once: true, onEnter: () => { flyInChars(split.chars, { spread: 0.5 }); } });
      gsap.to(state, {
        p: 1,
        ease: "none",
        onUpdate: request,
        scrollTrigger: { trigger: el, start: "top 70%", end: "center 40%", scrub: 0.6 },
      });
      gsap.fromTo(".quantum-mega", { xPercent: 12 }, { xPercent: -22, ease: "none", scrollTrigger: { trigger: el, start: "top bottom", end: "bottom top", scrub: 1 } });
      gsap.utils.toArray<HTMLElement>(".q-step").forEach((step, i) => {
        gsap.from(step, { y: 60, opacity: 0, rotateX: -30, duration: 1, ease: "expo.out", clearProps: "transform", scrollTrigger: { trigger: step, start: "top 85%" }, delay: i * 0.05 });
      });
      return () => split.revert();
    }, el);

    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      ctx.revert();
    };
  }, []);

  return (
    <section className="quantum" id="quantum" ref={root}>
      <div className="quantum-mega display" aria-hidden="true">Q-DAY</div>
      <div className="wrap quantum-grid">
        <div className="quantum-copy">
          <span className="eyebrow" data-reveal="eyebrow">Tomorrow's problem</span>
          <h2 className="quantum-title display">Upgrade the math. Keep your funds.</h2>
          <p className="quantum-lead" data-reveal="lines">
            Quantum computers will break the curves most wallets sign with. Moving funds in a hurry is how people lose
            them. Qi Wallet is designed to change its signature math in place. Quantum Transfer already signs with
            a hash-based Quantum Key, and the Quantum Vault that checks it is deployed on chain 4663.
          </p>
          <div className="q-steps">
            {STEPS.map((s) => (
              <div className="q-step glass" key={s.k} data-tilt="7">
                <span className="eyebrow z1">{s.k}</span>
                <h3 className="z2">{s.t}</h3>
                <p className="z1">{s.b}</p>
              </div>
            ))}
          </div>
        </div>
        <div className="quantum-visual" data-float="drift" data-arrive="depth">
          <canvas ref={canvas} className="quantum-canvas" aria-label="Dots on an elliptic curve rearranging into a lattice" role="img" />
          <div className="quantum-legend mono">
            <span><i className="a" />elliptic curve keys</span>
            <span><i className="b" />lattice keys</span>
          </div>
        </div>
      </div>
    </section>
  );
}
