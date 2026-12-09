import { useEffect, useRef, type ReactNode } from "react";
import { reducedMotion } from "../lib/motion";

export function Cursor(): ReactNode {
  const dot = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (reducedMotion() || !window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
    document.documentElement.classList.add("has-cursor");
    let tx = -100, ty = -100, rx = -100, ry = -100, frame = 0;
    const loop = (): void => {
      rx += (tx - rx) * 0.18;
      ry += (ty - ry) * 0.18;
      if (dot.current) dot.current.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
      if (ring.current) ring.current.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
      frame = Math.abs(tx - rx) + Math.abs(ty - ry) > 0.2 ? requestAnimationFrame(loop) : 0;
    };
    const onMove = (e: PointerEvent): void => {
      tx = e.clientX;
      ty = e.clientY;
      if (!frame) frame = requestAnimationFrame(loop);
    };
    const onOver = (e: PointerEvent): void => {
      const hot = (e.target as HTMLElement | null)?.closest("a, button, input, .mcard");
      ring.current?.classList.toggle("hot", Boolean(hot));
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerover", onOver, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerover", onOver);
      cancelAnimationFrame(frame);
      document.documentElement.classList.remove("has-cursor");
    };
  }, []);

  return (
    <>
      <div className="cursor-dot" ref={dot} aria-hidden="true" />
      <div className="cursor-ring" ref={ring} aria-hidden="true"><span /></div>
    </>
  );
}
