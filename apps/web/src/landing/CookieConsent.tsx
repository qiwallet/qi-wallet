import { useEffect, useState, type ReactNode, type MouseEvent } from "react";
import { navigate } from "../lib/router";
import "./consent.css";

const KEY = "qi-consent";
const OPEN_EVENT = "qi-cookie-settings";
const REF_PENDING = "qi-ref-pending";
const REF = "qi-ref";

type Consent = { v: 1; preferences: boolean; at: number };

function read(): Consent | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Consent;
    return parsed.v === 1 ? parsed : null;
  } catch {
    return null;
  }
}

function applyReferral(preferences: boolean): void {
  try {
    const pending = sessionStorage.getItem(REF_PENDING);
    if (preferences && pending) {
      localStorage.setItem(REF, pending);
      sessionStorage.removeItem(REF_PENDING);
    }
    if (!preferences) localStorage.removeItem(REF);
  } catch {
    return;
  }
}

function captureReferral(): void {
  const code = new URLSearchParams(window.location.search).get("ref")?.toLowerCase() ?? "";
  if (!/^[0-9a-f]{8}$/.test(code)) return;
  try {
    sessionStorage.setItem(REF_PENDING, code);
  } catch {
    return;
  }
  const consent = read();
  if (consent) applyReferral(consent.preferences);
}

export function openCookieSettings(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function CookieConsent(): ReactNode {
  const [open, setOpen] = useState(false);
  const [preferences, setPreferences] = useState(true);
  const [manage, setManage] = useState(false);

  useEffect(() => {
    captureReferral();
    const existing = read();
    let timer = 0;
    if (!existing) timer = window.setTimeout(() => setOpen(true), 1200);
    else setPreferences(existing.preferences);
    const onOpen = (): void => {
      setManage(true);
      setOpen(true);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(OPEN_EVENT, onOpen);
    };
  }, []);

  const save = (prefs: boolean): void => {
    const value: Consent = { v: 1, preferences: prefs, at: Date.now() };
    try {
      localStorage.setItem(KEY, JSON.stringify(value));
    } catch {
      return;
    }
    applyReferral(prefs);
    setPreferences(prefs);
    setOpen(false);
    setManage(false);
  };

  const policy = (e: MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault();
    navigate("/legal/cookies");
  };

  return (
    <aside className={`consent glass ${open ? "show" : ""}`} aria-label="Cookie preferences" aria-hidden={!open} inert={!open}>
      <div className="consent-head">
        <span className="consent-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 9 9 3 3 0 0 1-3-3 3 3 0 0 1-3-3 3 3 0 0 1-3-3zM8.5 10.5h.01M10 15.5h.01M15 14h.01" /></svg>
        </span>
        <b className="display">Your device, your choice</b>
      </div>
      <p>
        Qi Wallet keeps a few items on your device so the app remembers your settings and your invite link. No ads, no
        tracking, nothing sold. <a href="/legal/cookies" onClick={policy}>Cookie Policy</a>
      </p>
      {manage && (
        <div className="consent-options">
          <label className="consent-row">
            <span><b>Essential</b><small>Keys, settings and security. Always on.</small></span>
            <input type="checkbox" checked disabled />
          </label>
          <label className="consent-row">
            <span><b>Preferences</b><small>Remembers your invite link and display choices.</small></span>
            <input type="checkbox" checked={preferences} onChange={(e) => setPreferences(e.target.checked)} />
          </label>
        </div>
      )}
      <div className="consent-actions">
        {manage ? (
          <button className="consent-btn primary" onClick={() => save(preferences)}>Save choices</button>
        ) : (
          <button className="consent-btn primary" onClick={() => save(true)}>Accept all</button>
        )}
        <button className="consent-btn" onClick={() => save(false)}>Essential only</button>
        {!manage && <button className="consent-link" onClick={() => setManage(true)}>Manage</button>}
      </div>
    </aside>
  );
}
