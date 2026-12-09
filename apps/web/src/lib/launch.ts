import { gsap, reducedMotion } from "./motion";
import { navigate } from "./router";

export function launchApp(from: Element | null, to = "/app"): void {
  sessionStorage.setItem("qi-launched", "1");
  if (reducedMotion() || !from) {
    navigate(to);
    return;
  }
  const r = from.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const overlay = document.createElement("div");
  overlay.className = "app-launch";
  const icon = document.createElement("img");
  icon.src = "/brand/app-icon-512.png";
  icon.alt = "";
  overlay.appendChild(icon);
  document.body.appendChild(overlay);
  gsap.set(overlay, { x: r.left, y: r.top, scaleX: r.width / vw, scaleY: r.height / vh, borderRadius: 160 });
  gsap.set(icon, { opacity: 0, scale: 0.55 });
  gsap
    .timeline()
    .to(overlay, { x: 0, y: 0, scaleX: 1, scaleY: 1, borderRadius: 0, duration: 0.62, ease: "expo.inOut" })
    .to(icon, { opacity: 1, scale: 1, duration: 0.42, ease: "back.out(1.8)" }, "-=0.18")
    .add(() => navigate(to))
    .to(overlay, { opacity: 0, duration: 0.45, delay: 0.3, ease: "power2.out", onComplete: () => overlay.remove() });
}
