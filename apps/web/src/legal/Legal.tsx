import { useEffect, type MouseEvent, type ReactNode } from "react";
import { LEGAL_PATHS, navigate, type LegalPath } from "../lib/router";
import { launchApp } from "../lib/launch";
import { CookieConsent } from "../landing/CookieConsent";
import { PlaneGlyph, TELEGRAM_URL, XGlyph, X_URL } from "../landing/Nav";
import { DOCS, UPDATED, type Block } from "./content";
import "../landing/depth.css";
import "./legal.css";

function slug(h: string): string {
  return h.toLowerCase().replace(/^[0-9]+\.\s*/, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}

function BlockView({ block }: { block: Block }): ReactNode {
  if (typeof block === "string") return <p>{block}</p>;
  if ("list" in block) return <ul>{block.list.map((item) => <li key={item}>{item}</li>)}</ul>;
  const [head, ...rows] = block.table;
  return (
    <div className="legal-table">
      <table>
        <thead><tr>{head?.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r[0]}>{r.map((c, i) => <td key={i} className={i === 0 ? "mono" : undefined}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function Legal({ path }: { path: string }): ReactNode {
  const current = ((LEGAL_PATHS as readonly string[]).includes(path) ? path : "/legal/terms") as LegalPath;
  const doc = DOCS[current];

  useEffect(() => {
    document.title = `${doc.title} | Qi Wallet`;
    window.scrollTo(0, 0);
    return () => { document.title = "Qi Wallet"; };
  }, [doc.title]);

  const go = (to: string) => (e: MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault();
    navigate(to);
  };

  const jump = (id: string) => (e: MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault();
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="legal">
      <header className="legal-bar">
        <div className="wrap legal-bar-inner">
          <a className="legal-brand" href="/" onClick={go("/")}>
            <img src="/brand/qi-mark.svg" alt="" width="36" height="36" />
            <span className="display">Qi Wallet</span>
          </a>
          <div className="legal-actions">
            <a className="legal-x" href={X_URL} target="_blank" rel="noopener noreferrer" aria-label="Qi Wallet on X"><XGlyph /></a>
            <a className="legal-x" href={TELEGRAM_URL} target="_blank" rel="noopener noreferrer" aria-label="Qi Wallet on Telegram"><PlaneGlyph /></a>
            <a className="open-app" href="/app" onClick={(e) => { e.preventDefault(); launchApp(e.currentTarget.querySelector(".open-app-icon"), "/app"); }}>
              <span className="open-app-icon"><img src="/brand/app-icon-192.png" alt="" width="42" height="42" /></span>
              <span className="open-app-text"><small>Qi Wallet</small><b>Open app</b></span>
            </a>
          </div>
        </div>
      </header>

      <main className="wrap legal-main">
        <div className="legal-head">
          <span className="eyebrow">Legal</span>
          <h1 className="display">{doc.title}</h1>
          <p className="legal-updated mono">Last updated {UPDATED}</p>
          <nav className="legal-tabs" aria-label="Legal documents">
            {LEGAL_PATHS.map((p) => (
              <a key={p} href={p} onClick={go(p)} className={p === current ? "on" : ""} aria-current={p === current ? "page" : undefined}>
                {DOCS[p].short}
              </a>
            ))}
          </nav>
        </div>

        <div className="legal-grid">
          <aside className="legal-toc" aria-label="On this page">
            <span className="mono">On this page</span>
            {doc.sections.map((s) => (
              <a key={s.h} href={`#${slug(s.h)}`} onClick={jump(slug(s.h))}>{s.h.replace(/^[0-9]+\.\s*/, "")}</a>
            ))}
          </aside>
          <article className="legal-doc">
            <p className="legal-intro">{doc.intro}</p>
            {doc.sections.map((s) => (
              <section key={s.h} id={slug(s.h)}>
                <h2>{s.h}</h2>
                {s.body.map((b, i) => <BlockView key={i} block={b} />)}
              </section>
            ))}
          </article>
        </div>
      </main>

      <footer className="legal-foot wrap">
        <span>© 2026 Qi Wallet</span>
        <a href="/" onClick={go("/")}>Back to the website</a>
      </footer>
      <CookieConsent />
    </div>
  );
}
