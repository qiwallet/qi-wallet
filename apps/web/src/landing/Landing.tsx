import { useEffect, useRef, type ReactNode } from "react";
import { ScrollTrigger, startSmoothScroll } from "../lib/motion";
import { initReveals, initTilt } from "../lib/interactive";
import { Cursor } from "../components/Cursor";
import { Nav } from "./Nav";
import { Hero } from "./Hero";
import { Marquee } from "./Marquee";
import { Threats } from "./Threats";
import { Layers } from "./Layers";
import { AppDemo } from "./AppDemo";
import { Quantum } from "./Quantum";
import { Features } from "./Features";
import { Tech } from "./Tech";
import { Security } from "./Security";
import { CookieConsent } from "./CookieConsent";
import { MotionCards } from "./MotionCards";
import { RadarCta } from "./RadarCta";
import { Rewards } from "./Rewards";
import { Roadmap } from "./Roadmap";
import { Faq } from "./Faq";
import { Footer } from "./Footer";
import "./landing.css";
import "./depth.css";

export function Landing(): ReactNode {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const stop = startSmoothScroll();
    const untilt = initTilt(el);
    const unreveal = initReveals(el);
    void document.fonts.ready.then(() => ScrollTrigger.refresh());
    const idle = new IntersectionObserver((entries) => {
      for (const entry of entries) (entry.target as HTMLElement).toggleAttribute("data-idle", !entry.isIntersecting);
    });
    el.querySelectorAll(".phone-stage, .radar-box, .lp-board, [data-float]").forEach((n) => idle.observe(n));
    return () => {
      idle.disconnect();
      unreveal();
      untilt();
      stop();
    };
  }, []);

  return (
    <div className="landing" ref={root}>
      <Cursor />
      <Nav />
      <main className="landing-main">
        <Hero />
        <Marquee words={["Quantum Transfer", "Quantum Trade", "Quantum Shield", "Quantum Radar"]} />
        <Threats />
        <Layers />
        <AppDemo />
        <Features />
        <Quantum />
        <Tech />
        <Security />
        <Marquee words={["One-time keys", "keccak256", "Second Key", "Qi Mind"]} reverse tone="accent" />
        <MotionCards />
        <RadarCta />
        <Rewards />
        <Roadmap />
        <Faq />
      </main>
      <Footer />
      <CookieConsent />
    </div>
  );
}
