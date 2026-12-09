import { gsap, ScrollTrigger, SplitText, reducedMotion } from "./motion";

export function initTilt(root: HTMLElement): () => void {
  if (reducedMotion() || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return () => undefined;
  let active: HTMLElement | null = null;
  let frame = 0;
  let px = 0, py = 0;

  const apply = (): void => {
    frame = 0;
    if (!active) return;
    const r = active.getBoundingClientRect();
    const x = (px - r.left) / r.width;
    const y = (py - r.top) / r.height;
    const max = Number(active.dataset.tilt || 10);
    active.style.setProperty("--rx", `${((0.5 - y) * max).toFixed(2)}deg`);
    active.style.setProperty("--ry", `${((x - 0.5) * max * 1.2).toFixed(2)}deg`);
    active.style.setProperty("--gx", `${(x * 100).toFixed(1)}%`);
    active.style.setProperty("--gy", `${(y * 100).toFixed(1)}%`);
  };
  const reset = (el: HTMLElement): void => {
    el.classList.remove("is-tilting");
    el.style.setProperty("--rx", "0deg");
    el.style.setProperty("--ry", "0deg");
  };
  const onMove = (e: PointerEvent): void => {
    const el = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tilt]") ?? null;
    if (el !== active) {
      if (active) reset(active);
      active = el;
      active?.classList.add("is-tilting");
    }
    px = e.clientX;
    py = e.clientY;
    if (active && !frame) frame = requestAnimationFrame(apply);
  };
  const onLeave = (): void => {
    if (active) reset(active);
    active = null;
  };
  root.addEventListener("pointermove", onMove, { passive: true });
  root.addEventListener("pointerleave", onLeave);
  return () => {
    root.removeEventListener("pointermove", onMove);
    root.removeEventListener("pointerleave", onLeave);
    cancelAnimationFrame(frame);
  };
}

export function initReveals(scope: HTMLElement): () => void {
  if (reducedMotion()) return () => undefined;
  const ctx = gsap.context(() => {
    const splits: SplitText[] = [];
    gsap.utils.toArray<HTMLElement>("[data-reveal='lines']").forEach((el) => {
      const split = new SplitText(el, { type: "lines", linesClass: "rv-line", mask: "lines" });
      splits.push(split);
      gsap.from(split.lines, {
        yPercent: 110,
        rotate: 2,
        duration: 1.1,
        ease: "expo.out",
        stagger: 0.09,
        scrollTrigger: { trigger: el, start: "top 88%", once: true },
      });
    });
    gsap.utils.toArray<HTMLElement>("[data-reveal='eyebrow']").forEach((el) => {
      const split = new SplitText(el, { type: "chars", charsClass: "rv-ch" });
      splits.push(split);
      gsap.from(split.chars, {
        opacity: 0,
        x: -14,
        filter: "none",
        duration: 0.6,
        ease: "power3.out",
        stagger: 0.022,
        scrollTrigger: { trigger: el, start: "top 90%", once: true },
      });
    });
    ScrollTrigger.batch("[data-reveal='up']", {
      start: "top 90%",
      once: true,
      onEnter: (els) => gsap.fromTo(els, { y: 46, opacity: 0 }, { y: 0, opacity: 1, duration: 1, ease: "expo.out", stagger: 0.08, overwrite: true }),
    });
    ScrollTrigger.batch("[data-reveal='card']", {
      start: "top 92%",
      once: true,
      onEnter: (els) =>
        gsap.fromTo(
          els,
          { y: 110, z: -180, rotateX: 28, opacity: 0 },
          { y: 0, z: 0, rotateX: 0, opacity: 1, duration: 1.3, ease: "expo.out", stagger: 0.1, overwrite: true, clearProps: "transform" },
        ),
    });
    ScrollTrigger.batch("[data-reveal='pop']", {
      start: "top 92%",
      once: true,
      onEnter: (els) => gsap.fromTo(els, { scale: 0.6, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.9, ease: "back.out(1.8)", stagger: 0.08, overwrite: true }),
    });
    gsap.utils.toArray<HTMLElement>("[data-arrive]").forEach((el) => {
      const from = el.dataset.arrive ?? "up";
      const vars: gsap.TweenVars =
        from === "left" ? { x: -220, rotateY: 35 } : from === "right" ? { x: 220, rotateY: -35 } : from === "depth" ? { z: -500, scale: 0.6 } : { y: 220, rotateX: 40 };
      gsap.from(el, { ...vars, opacity: 0, duration: 1.6, ease: "expo.out", scrollTrigger: { trigger: el, start: "top 90%", once: true } });
    });
    return () => splits.forEach((s) => s.revert());
  }, scope);
  return () => ctx.revert();
}
