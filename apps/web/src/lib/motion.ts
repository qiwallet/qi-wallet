import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import Lenis from "lenis";

gsap.registerPlugin(ScrollTrigger, SplitText);

export { gsap, ScrollTrigger, SplitText };

export const DESKTOP = "(min-width: 980px) and (min-height: 560px)";
export const COMPACT = "not all and (min-width: 980px) and (min-height: 560px)";

export const reducedMotion = (): boolean =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let lenis: Lenis | null = null;

export function startSmoothScroll(): () => void {
  if (reducedMotion() || lenis) return () => undefined;
  lenis = new Lenis({ lerp: 0.085, wheelMultiplier: 0.95, smoothWheel: true });
  lenis.on("scroll", ScrollTrigger.update);
  const tick = (time: number): void => lenis?.raf(time * 1000);
  gsap.ticker.add(tick);
  gsap.ticker.lagSmoothing(0);
  return () => {
    gsap.ticker.remove(tick);
    lenis?.destroy();
    lenis = null;
  };
}

export function scrollToTarget(target: string | HTMLElement | number): void {
  if (lenis) lenis.scrollTo(target, { offset: 0, duration: 1.4 });
  else if (typeof target === "number") window.scrollTo({ top: target, behavior: "smooth" });
  else if (typeof target === "string") document.querySelector(target)?.scrollIntoView({ behavior: "smooth" });
  else target.scrollIntoView({ behavior: "smooth" });
}

export function stopSmoothScroll(stop: boolean): void {
  if (!lenis) return;
  if (stop) lenis.stop();
  else lenis.start();
}

const rand = (min: number, max: number): number => min + Math.random() * (max - min);

export function flyInChars(chars: Element[], opts: { delay?: number; spread?: number } = {}): gsap.core.Tween {
  const spread = opts.spread ?? 1;
  return gsap.from(chars, {
    x: () => rand(-520, 520) * spread,
    y: () => rand(-360, 360) * spread,
    z: () => rand(-200, 300),
    rotation: () => rand(-160, 160),
    scale: () => rand(0.2, 2.4),
    opacity: 0,
    duration: 1.5,
    ease: "expo.out",
    stagger: { each: 0.025, from: "random" },
    delay: opts.delay ?? 0,
  });
}
