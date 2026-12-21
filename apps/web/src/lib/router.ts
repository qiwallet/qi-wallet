import { useEffect, useState } from "react";

export type Route = string;

const LEGACY: Record<string, string> = {
  "/radar": "/app/radar",
  "/token": "/app/trade",
  "/firewall": "/app/shield",
  "/quantum": "/app/quantum",
  "/account": "/app/keys",
  "/security": "/app/settings",
  "/app/swap": "/app/trade",
  "/app/read": "/app/shield",
  "/app/account": "/app/keys",
  "/app/security": "/app/settings",
};

export const APP_PATHS = [
  "/app",
  "/app/trade",
  "/app/quantum",
  "/app/radar",
  "/app/settings",
  "/app/token",
  "/app/activity",
  "/app/shield",
  "/app/mind",
  "/app/keys",
  "/app/address-book",
  "/app/create",
  "/app/import",
  "/app/upgrade",
  "/app/verify",
] as const;
export type AppPath = (typeof APP_PATHS)[number];

export const LEGAL_PATHS = ["/legal/terms", "/legal/privacy", "/legal/cookies", "/legal/risk"] as const;
export type LegalPath = (typeof LEGAL_PATHS)[number];

function current(): Route {
  const raw = window.location.pathname.replace(/\/+$/, "") || "/";
  const legacy = LEGACY[raw];
  if (legacy) {
    window.history.replaceState({}, "", legacy + window.location.search);
    return legacy;
  }
  if ((APP_PATHS as readonly string[]).includes(raw)) return raw;
  if ((LEGAL_PATHS as readonly string[]).includes(raw)) return raw;
  if (raw === "/legal") return "/legal/terms";
  if (raw === "/docs" || /^\/docs\/[a-z0-9-]+$/.test(raw)) return raw;
  if (raw.startsWith("/app/")) {
    window.history.replaceState({}, "", "/app");
    return "/app";
  }
  return "/";
}

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (to === window.location.pathname + window.location.search) return;
  if (opts.replace) window.history.replaceState({}, "", to);
  else window.history.pushState({ inApp: to.startsWith("/app") }, "", to);
  window.dispatchEvent(new PopStateEvent("popstate"));
  if (!to.startsWith("/app")) window.scrollTo(0, 0);
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(current);
  useEffect(() => {
    const onPop = (): void => setRoute(current());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  return route;
}

export function queryParam(name: string): string {
  return new URLSearchParams(window.location.search).get(name) ?? "";
}
