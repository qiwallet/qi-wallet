import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { navigate } from "../lib/router";
import { launchApp } from "../lib/launch";
import { CookieConsent } from "../landing/CookieConsent";
import { PlaneGlyph, TELEGRAM_URL, XGlyph, X_URL } from "../landing/Nav";
import { GROUPS, HOME, PAGES, groupOf } from "./pages";
import { sectionId, type DocPage } from "./types";
import { Tiles } from "./ui";
import "../landing/depth.css";
import "./docs.css";

interface Hit {
  page: DocPage;
  section?: string;
}

const NOT_FOUND: DocPage = {
  slug: "not-found",
  title: "Page not found",
  lead: "No docs page lives at this address. Start from the docs home or pick one of these pages.",
  sections: [
    {
      h: "Where to go",
      body: (
        <Tiles
          items={[
            ["/docs", "Docs home", "What Qi Wallet is and where to start."],
            ["quickstart", "Quickstart", "Connect your wallet and make your first Quantum Transfer."],
            ["quantum-shield", "Quantum Shield", "Rule codes, three states and deny by default."],
            ["api", "API reference", "Every endpoint the app reads from."],
          ]}
        />
      ),
    },
  ],
};

/** Pages that changed name; old links keep working. */
const MOVED: Record<string, string> = { "one-time-signatures": "quantum-key" };

function pageFor(path: string): DocPage {
  const asked = path.replace(/^\/docs\/?/, "");
  const slug = MOVED[asked] ?? asked;
  if (!slug) return HOME;
  return PAGES.find((p) => p.slug === slug) ?? NOT_FOUND;
}

function hrefOf(page: DocPage): string {
  return page === HOME ? "/docs" : `/docs/${page.slug}`;
}

function search(query: string): Hit[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const scored: { hit: Hit; score: number }[] = [];
  for (const page of PAGES) {
    const title = page.title.toLowerCase();
    const heads = page.sections.map((s) => s.h);
    const text = `${title} ${page.lead} ${page.keywords ?? ""} ${heads.join(" ")}`.toLowerCase();
    if (!terms.every((t) => text.includes(t))) continue;
    const section = heads.find((h) => terms.every((t) => h.toLowerCase().includes(t)));
    const score = (terms.every((t) => title.includes(t)) ? 4 : 0) + (section ? 2 : 0) + 1;
    scored.push({ hit: section ? { page, section } : { page }, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 8).map((s) => s.hit);
}

function Search({ onOpen }: { onOpen: (slug: string, id?: string) => void }): ReactNode {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => search(query), [query]);
  const showing = open && query.trim() !== "";

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pick = (hit: Hit): void => {
    setQuery("");
    input.current?.blur();
    onOpen(hit.page.slug, hit.section ? sectionId(hit.section) : undefined);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((c) => Math.min(c + 1, hits.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === "Enter") {
      const hit = hits[cursor];
      if (hit) pick(hit);
    } else if (e.key === "Escape") {
      setQuery("");
      input.current?.blur();
    }
  };

  return (
    <div className="docs-search" role="search">
      <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="9" cy="9" r="5.5" /><path d="M13.2 13.2l3.6 3.6" /></svg>
      <input
        ref={input}
        type="search"
        value={query}
        placeholder="Search the docs"
        aria-label="Search the docs"
        role="combobox"
        aria-expanded={showing}
        aria-controls="docs-results"
        aria-autocomplete="list"
        onChange={(e) => {
          setQuery(e.target.value);
          setCursor(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <kbd className="mono">/</kbd>
      {showing && (
        <ul id="docs-results" className="docs-results" role="listbox">
          {hits.length === 0 && <li className="docs-results-empty">No results for “{query.trim()}”</li>}
          {hits.map((hit, i) => (
            <li
              key={hit.page.slug}
              role="option"
              aria-selected={i === cursor}
              className={i === cursor ? "on" : ""}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(hit);
              }}
              onMouseEnter={() => setCursor(i)}
            >
              <small className="mono">{groupOf(hit.page)}</small>
              <b>{hit.page.title}</b>
              {hit.section && <span>{hit.section}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Docs({ path }: { path: string }): ReactNode {
  const page = pageFor(path);
  const index = PAGES.indexOf(page);
  const prev = index > 0 ? PAGES[index - 1] : undefined;
  const next = index >= 0 ? PAGES[index + 1] : undefined;
  const [menu, setMenu] = useState(false);
  const [active, setActive] = useState("");

  useEffect(() => {
    document.title = `${page.title} | Qi Wallet Docs`;
    setMenu(false);
    const target = document.getElementById(window.location.hash.slice(1));
    if (target) target.scrollIntoView({ block: "start" });
    else window.scrollTo(0, 0);
    return () => {
      document.title = "Qi Wallet";
    };
  }, [page]);

  useEffect(() => {
    let frame = 0;
    const ids = page.sections.map((s) => sectionId(s.h));
    const update = (): void => {
      frame = 0;
      let current = ids[0] ?? "";
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top < 140) current = id;
      }
      setActive(current);
    };
    const onScroll = (): void => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [page]);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === "Escape") setMenu(false);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const go = (to: string) => (e: MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault();
    navigate(to);
  };

  const jump = (id: string): void => {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    window.history.replaceState(window.history.state, "", `#${id}`);
  };

  const open = (slug: string, id?: string): void => {
    if (slug !== page.slug) {
      navigate(`/docs/${slug}${id ? `#${id}` : ""}`);
      return;
    }
    if (id) jump(id);
    else window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <div className="docs">
      <header className="docs-bar">
        <div className="docs-bar-inner">
          <button className="docs-menu" onClick={() => setMenu((m) => !m)} aria-expanded={menu} aria-controls="docs-nav" aria-label="Documentation menu">
            <span />
            <span />
          </button>
          <a className="docs-brand" href="/" onClick={go("/")}>
            <img src="/brand/qi-mark.svg" alt="" width="34" height="34" />
            <span className="display">Qi Wallet</span>
          </a>
          <a className="docs-chip mono" href="/docs" onClick={go("/docs")}>Docs</a>
          <Search onOpen={open} />
          <div className="docs-actions">
            <a className="docs-x" href={X_URL} target="_blank" rel="noopener noreferrer" aria-label="Qi Wallet on X"><XGlyph /></a>
            <a className="docs-x" href={TELEGRAM_URL} target="_blank" rel="noopener noreferrer" aria-label="Qi Wallet on Telegram"><PlaneGlyph /></a>
            <a className="open-app" href="/app" onClick={(e) => { e.preventDefault(); launchApp(e.currentTarget.querySelector(".open-app-icon"), "/app"); }}>
              <span className="open-app-icon"><img src="/brand/app-icon-192.png" alt="" width="42" height="42" /></span>
              <span className="open-app-text"><small>Qi Wallet</small><b>Open app</b></span>
            </a>
          </div>
        </div>
      </header>

      <div className="docs-shell">
        <nav id="docs-nav" className={`docs-nav ${menu ? "open" : ""}`} aria-label="Documentation">
          {GROUPS.map((group) => (
            <div className="docs-nav-group" key={group.title}>
              <span className="mono">{group.title}</span>
              {group.pages.map((p) => (
                <a key={p.slug} href={hrefOf(p)} onClick={go(hrefOf(p))} className={p === page ? "on" : ""} aria-current={p === page ? "page" : undefined}>
                  {p.title}
                  {p.status && p.status !== "Live" && <em className="mono">{p.status}</em>}
                </a>
              ))}
            </div>
          ))}
        </nav>
        {menu && <button className="docs-scrim" aria-label="Close menu" onClick={() => setMenu(false)} />}

        <main className="docs-main">
          <article className="docs-article" key={page.slug}>
            <header className="doc-head">
              <div className="doc-kicker">
                <span className="eyebrow">{groupOf(page) || "Docs"}</span>
                {page.status && <span className={`doc-status ${page.status.toLowerCase()}`}>{page.status}</span>}
              </div>
              <h1 className="display">{page.title}</h1>
              <p className="doc-lead">{page.lead}</p>
            </header>

            {page.sections.map((s, i) => (
              <section key={s.h} id={sectionId(s.h)} className="doc-section">
                <h2>
                  <span className="mono">{String(i + 1).padStart(2, "0")}</span>
                  {s.h}
                </h2>
                {s.body}
              </section>
            ))}

            <nav className="doc-pager" aria-label="More pages">
              {prev ? (
                <a className="prev" href={hrefOf(prev)} onClick={go(hrefOf(prev))}>
                  <small className="mono">Previous</small>
                  <b>{prev.title}</b>
                </a>
              ) : <span />}
              {next ? (
                <a className="next" href={hrefOf(next)} onClick={go(hrefOf(next))}>
                  <small className="mono">Next</small>
                  <b>{next.title}</b>
                </a>
              ) : <span />}
            </nav>
          </article>

          <aside className="docs-toc" aria-label="On this page">
            <span className="mono">On this page</span>
            {page.sections.map((s) => {
              const id = sectionId(s.h);
              return (
                <a key={id} href={`#${id}`} className={active === id ? "on" : ""} onClick={(e) => { e.preventDefault(); jump(id); }}>
                  {s.h}
                </a>
              );
            })}
          </aside>
        </main>
      </div>

      <footer className="docs-foot">
        <span>© 2026 Qi Wallet</span>
        <nav aria-label="Site">
          <a href="/" onClick={go("/")}>Website</a>
          <a href="/legal/terms" onClick={go("/legal/terms")}>Legal</a>
          <a href={X_URL} target="_blank" rel="noopener noreferrer">X</a>
          <a href={TELEGRAM_URL} target="_blank" rel="noopener noreferrer">Telegram</a>
        </nav>
      </footer>
      <CookieConsent />
    </div>
  );
}
