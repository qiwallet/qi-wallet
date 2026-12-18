import { useEffect, useRef, type ReactNode } from "react";
import { scrollToTarget } from "../lib/motion";
import { launchApp } from "../lib/launch";
import { navigate } from "../lib/router";

const LINKS: [string, string][] = [
  ["Features", "#app"],
  ["Technology", "#tech"],
  ["Security", "#security"],
  ["Rewards", "#rewards"],
  ["Roadmap", "#roadmap"],
  ["FAQ", "#faq"],
  ["Docs", "/docs"],
];

function follow(target: string): void {
  if (target.startsWith("/")) navigate(target);
  else scrollToTarget(target);
}

export const X_URL = "https://x.com/qiwallet";

export const TELEGRAM_URL = "https://t.me/qi_wallet";

/** A paper plane in our own line style. */
export function PlaneGlyph(): ReactNode {
  return (
    <svg className="plane" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M21 3.5L2.8 10.6l6.4 2.6M21 3.5l-3 16.2-8.8-6.5M21 3.5L9.2 13.2v6.3l3.4-3.8" />
    </svg>
  );
}

export function XGlyph(): ReactNode {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.37 5.78L17.75 3zm-1.08 16.17h1.7L7.4 4.73H5.58l11.09 14.44z" />
    </svg>
  );
}

export function Nav(): ReactNode {
  const ref = useRef<HTMLElement>(null);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let last = window.scrollY;
    let frame = 0;
    const onScroll = (): void => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const y = window.scrollY;
        const el = ref.current;
        if (el) {
          el.classList.toggle("nav-solid", y > 40);
          el.classList.toggle("nav-hide", y > last && y > 400);
        }
        const max = document.documentElement.scrollHeight - window.innerHeight;
        if (bar.current) bar.current.style.transform = `scaleX(${max > 0 ? y / max : 0})`;
        last = y;
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <header className="nav" ref={ref}>
      <div className="nav-progress" ref={bar} aria-hidden="true" />
      <div className="nav-inner wrap">
        <a className="nav-brand" href="/" aria-label="Qi Wallet home" onClick={(e) => { e.preventDefault(); scrollToTarget("#top"); }}>
          <img src="/brand/qi-mark.svg" alt="" width="40" height="40" />
          <span className="display">Qi Wallet</span>
        </a>
        <nav className="nav-links" aria-label="Sections">
          {LINKS.map(([label, target]) => (
            <a key={target} href={target} onClick={(e) => { e.preventDefault(); follow(target); }}>
              <span data-text={label}>{label}</span>
            </a>
          ))}
        </nav>
        <div className="nav-actions">
          <a className="nav-social" href={X_URL} target="_blank" rel="noopener noreferrer" aria-label="Qi Wallet on X">
            <XGlyph />
          </a>
          <a className="nav-social" href={TELEGRAM_URL} target="_blank" rel="noopener noreferrer" aria-label="Qi Wallet on Telegram">
            <PlaneGlyph />
          </a>
          <a className="open-app" href="/app" onClick={(e) => { e.preventDefault(); launchApp(e.currentTarget.querySelector(".open-app-icon"), "/app"); }}>
            <span className="open-app-icon"><img src="/brand/app-icon-192.png" alt="" width="42" height="42" /></span>
            <span className="open-app-text"><small>Qi Wallet</small><b>Open app</b></span>
          </a>
        </div>
      </div>
    </header>
  );
}
