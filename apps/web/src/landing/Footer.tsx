import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { gsap, SplitText, ScrollTrigger, reducedMotion } from "../lib/motion";
import { launchApp } from "../lib/launch";
import { navigate } from "../lib/router";
import { PlaneGlyph, TELEGRAM_URL, X_URL, XGlyph } from "./Nav";
import { openCookieSettings } from "./CookieConsent";
import { QiwContract } from "./QiwContract";

export function Footer(): ReactNode {
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || reducedMotion()) return;
    const ctx = gsap.context(() => {
      const split = new SplitText(".footer-word", { type: "chars", charsClass: "ch", mask: "chars" });
      gsap.set(split.chars, { yPercent: 105 });
      ScrollTrigger.create({
        trigger: ".footer-word",
        start: "top 92%",
        once: true,
        onEnter: () => { gsap.to(split.chars, { yPercent: 0, duration: 1.1, ease: "expo.out", stagger: 0.045 }); },
      });
      return () => split.revert();
    }, document.body);
    return () => ctx.revert();
  }, []);

  const go = (path: string) => (e: MouseEvent<HTMLAnchorElement>) => { e.preventDefault(); launchApp(e.currentTarget, path); };
  const page = (path: string) => (e: MouseEvent<HTMLAnchorElement>) => { e.preventDefault(); navigate(path); };

  return (
    <footer className="footer" ref={root}>
      <div className="footer-inner wrap">
        <div className="footer-top">
          <div>
            <span className="eyebrow">Qi Wallet</span>
            <p className="footer-tag display">Smart before you sign.<br />Safe after Q-Day.</p>
            <QiwContract />
          </div>
          <div className="footer-cols">
            <nav className="footer-links" aria-label="Product">
              <span className="footer-head mono">Product</span>
              <a href="/app" onClick={go("/app")}>Open the app</a>
              <a href="/app/quantum" onClick={go("/app/quantum")}>Quantum Transfer</a>
              <a href="/app/trade" onClick={go("/app/trade")}>Quantum Trade</a>
              <a href="/app/radar" onClick={go("/app/radar")}>Quantum Radar</a>
              <a href="/app/shield" onClick={go("/app/shield")}>Quantum Shield</a>
            </nav>
            <nav className="footer-links" aria-label="Docs">
              <span className="footer-head mono">Docs</span>
              <a href="/docs" onClick={page("/docs")}>Introduction</a>
              <a href="/docs/one-time-signatures" onClick={page("/docs/one-time-signatures")}>One-time signatures</a>
              <a href="/docs/quantum-shield" onClick={page("/docs/quantum-shield")}>Quantum Shield</a>
              <a href="/docs/api" onClick={page("/docs/api")}>API reference</a>
            </nav>
            <nav className="footer-links" aria-label="Legal">
              <span className="footer-head mono">Legal</span>
              <a href="/legal/terms" onClick={page("/legal/terms")}>Terms of Use</a>
              <a href="/legal/privacy" onClick={page("/legal/privacy")}>Privacy Policy</a>
              <a href="/legal/cookies" onClick={page("/legal/cookies")}>Cookie Policy</a>
              <a href="/legal/risk" onClick={page("/legal/risk")}>Risk Disclosure</a>
            </nav>
            <nav className="footer-links" aria-label="Community">
              <span className="footer-head mono">Community</span>
              <a className="footer-x" href={X_URL} target="_blank" rel="noopener noreferrer"><XGlyph />@qiwallet</a>
              <a className="footer-x" href={TELEGRAM_URL} target="_blank" rel="noopener noreferrer" aria-label="Qi Wallet on Telegram"><PlaneGlyph />@qi_wallet</a>
            </nav>
          </div>
        </div>
        <div className="footer-word display" aria-hidden="true">Qi Wallet</div>
        <div className="footer-bottom">
          <span>© 2026 Qi Wallet</span>
          <button className="footer-cookie" onClick={openCookieSettings}>Cookie settings</button>
        </div>
      </div>
    </footer>
  );
}
