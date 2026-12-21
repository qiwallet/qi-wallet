import { useEffect, useRef, useState, type ReactNode } from "react";
import { navigate, type AppPath } from "../lib/router";
import { trackPending } from "../lib/history";
import { refreshBalances, refreshEthUsd, refreshOwnRadar, watchSession } from "../lib/session";
import { accountStore, lockStore, passkeyStore, settings } from "../lib/state";
import { useStore } from "../lib/store";
import { TradeScreen } from "../app/TradeScreen";
import { TokenScreen } from "../app/TokenScreen";
import { QuantumScreen } from "../app/QuantumScreen";
import { RadarScreen } from "../app/RadarScreen";
import { ActivityScreen } from "../app/ActivityScreen";
import { ShieldScreen } from "../app/ShieldScreen";
import { MindScreen } from "../app/MindScreen";
import { KeysScreen } from "../app/KeysScreen";
import { AddressBookScreen } from "../app/AddressBookScreen";
import { CreateWalletScreen, ImportWalletScreen } from "../app/WalletSetup";
import { UpgradeScreen } from "../app/UpgradeScreen";
import { VerifyScreen } from "../app/VerifyScreen";
import "../lib/localwallet";
import { WalletScreen } from "./WalletScreen";
import { SettingsScreen } from "./SettingsScreen";
import { LockScreen } from "./LockScreen";
import { Toasts } from "./Toasts";
import { ConnectHelpSheet } from "./Connect";
import { SignSheet, UnlockSheet } from "./WalletSheets";
import { QrCode } from "./QrCode";
import { SheetHost } from "./Sheet";
import { LayerActive, usePoll } from "./hooks";
import { Icon } from "./icons";
import "./native.css";
import "../app/app.css";

const TABS: { path: AppPath; label: string; icon: ReactNode }[] = [
  { path: "/app", label: "Wallet", icon: Icon.wallet },
  { path: "/app/trade", label: "Trade", icon: Icon.trade },
  { path: "/app/quantum", label: "Quantum", icon: Icon.quantum },
  { path: "/app/radar", label: "Radar", icon: Icon.radar },
  { path: "/app/settings", label: "Settings", icon: Icon.settings },
];

const PARENT: Partial<Record<AppPath, AppPath>> = {
  "/app/token": "/app/trade",
  "/app/activity": "/app",
  "/app/shield": "/app/settings",
  "/app/mind": "/app/settings",
  "/app/keys": "/app/settings",
  "/app/address-book": "/app/settings",
  "/app/create": "/app",
  "/app/import": "/app",
  "/app/upgrade": "/app/settings",
  "/app/verify": "/app/quantum",
};

const TITLES: Record<AppPath, string> = {
  "/app": "Wallet",
  "/app/trade": "Trade",
  "/app/quantum": "Quantum",
  "/app/radar": "Radar",
  "/app/settings": "Settings",
  "/app/token": "Token",
  "/app/activity": "Activity",
  "/app/shield": "Quantum Shield",
  "/app/mind": "Qi Mind",
  "/app/keys": "Quantum Keys",
  "/app/address-book": "Address book",
  "/app/create": "Create wallet",
  "/app/import": "Import wallet",
  "/app/upgrade": "Quantum Upgrade",
  "/app/verify": "Verify Receipt",
};

type Layer = { path: AppPath; search: string; id: number; cls: string };

const isTab = (p: AppPath): boolean => TABS.some((t) => t.path === p);
const tabIndex = (p: AppPath): number => TABS.findIndex((t) => t.path === p);

let layerSeq = 0;

function initial(path: AppPath, search: string): Layer[] {
  const parent = PARENT[path];
  const top = { path, search, id: ++layerSeq, cls: "" };
  return parent ? [{ path: parent, search: "", id: ++layerSeq, cls: "under" }, top] : [top];
}

function settle(stack: Layer[]): Layer[] {
  return stack
    .filter((l) => !l.cls.startsWith("out-pop") && l.cls !== "out-fade")
    .map((l) => ({ ...l, cls: l.cls === "out-push" || l.cls === "under" ? "under" : "" }));
}

function transition(prev: Layer[], path: AppPath, search: string): Layer[] {
  const stack = settle(prev);
  const top = stack[stack.length - 1]!;
  if (top.path === path && top.search === search) return prev;
  const below = stack[stack.length - 2];
  if (below && below.path === path && below.search === search) {
    return [...stack.slice(0, -2), { ...below, cls: "in-pop" }, { ...top, cls: "out-pop" }];
  }
  const fresh = { path, search, id: ++layerSeq, cls: "" };
  if (isTab(path)) {
    const root = stack[0]!;
    if (root.path === path && root.search === search && stack.length > 1) return [{ ...root, cls: "in-pop" }, { ...top, cls: "out-pop" }];
    const from = tabIndex(root.path);
    const dir = tabIndex(path) >= from ? "next" : "prev";
    return [{ ...top, cls: "out-fade" }, { ...fresh, cls: `in-tab-${dir}` }];
  }
  if (top.path === path) return [...stack.slice(0, -1), { ...fresh, cls: "in-fade" }];
  return [...stack.slice(0, -1).map((l) => ({ ...l, cls: "under" })), { ...top, cls: "out-push" }, { ...fresh, cls: "in-push" }];
}

function useDeviceScale(enabled: boolean): number {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    if (!enabled) return;
    const fit = (): void => setScale(Math.min(1, (window.innerHeight - 40) / 880, (window.innerWidth * 0.92) / 426));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [enabled]);
  return scale;
}

function useAppLock(): boolean {
  const locked = useStore(lockStore);
  const { appLock, autoLockMinutes } = useStore(settings);
  const passkey = useStore(passkeyStore);
  const enabled = appLock && passkey !== null;
  const last = useRef(Date.now());

  useEffect(() => {
    if (enabled) lockStore.set(true);
  }, []);

  useEffect(() => {
    if (!enabled) {
      lockStore.set(false);
      return;
    }
    const limit = autoLockMinutes * 60_000;
    const touch = (): void => { last.current = Date.now(); };
    const check = (): void => {
      if (Date.now() - last.current > limit) lockStore.set(true);
    };
    const onVisible = (): void => {
      if (document.visibilityState === "visible") check();
      else touch();
    };
    const id = window.setInterval(check, 10_000);
    window.addEventListener("pointerdown", touch, { passive: true });
    window.addEventListener("keydown", touch);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("keydown", touch);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, autoLockMinutes]);

  useEffect(() => {
    if (!locked) last.current = Date.now();
  }, [locked]);

  return locked && enabled;
}

const DESKTOP = "(min-width: 760px) and (pointer: fine)";

export function NativeApp({ path }: { path: string }): ReactNode {
  const appPath = path as AppPath;
  const [search, setSearch] = useState(() => window.location.search);
  const [stack, setStack] = useState<Layer[]>(() => initial(appPath, window.location.search));
  const [splash, setSplash] = useState(() => sessionStorage.getItem("qi-launched") !== "1");
  const [desktop, setDesktop] = useState(() => window.matchMedia(DESKTOP).matches);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const account = useStore(accountStore);
  const locked = useAppLock();
  const scale = useDeviceScale(desktop);
  const timer = useRef(0);

  useEffect(() => {
    sessionStorage.removeItem("qi-launched");
    document.documentElement.classList.add("native-mode");
    const mq = window.matchMedia(DESKTOP);
    const onMq = (): void => setDesktop(mq.matches);
    const onPop = (): void => setSearch(window.location.search);
    mq.addEventListener("change", onMq);
    window.addEventListener("popstate", onPop);
    const stop = watchSession();
    const id = window.setTimeout(() => setSplash(false), 1100);
    return () => {
      mq.removeEventListener("change", onMq);
      window.removeEventListener("popstate", onPop);
      document.documentElement.classList.remove("native-mode");
      window.clearTimeout(id);
      stop();
    };
  }, []);

  useEffect(() => {
    setStack((prev) => transition(prev, appPath, search));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStack(settle), 460);
  }, [appPath, search]);

  usePoll(refreshBalances, 2 * 60_000, [account]);
  usePoll(refreshEthUsd, 10 * 60_000);
  usePoll(trackPending, 5_000);
  useEffect(() => {
    if (account) void refreshOwnRadar();
  }, [account]);

  const back = (from: AppPath) => (): void => {
    if (window.history.state?.inApp) window.history.back();
    else navigate(PARENT[from] ?? "/app", { replace: true });
  };

  const render = (l: Layer): ReactNode => {
    const q = new URLSearchParams(l.search);
    const pushed = { back: back(l.path), backLabel: TITLES[PARENT[l.path] ?? "/app"] };
    switch (l.path) {
      case "/app/trade": return <TradeScreen />;
      case "/app/quantum": return <QuantumScreen startNew={q.get("new") === "1"} pay={q.get("pay")} amount={q.get("amount")} />;
      case "/app/radar": return <RadarScreen address={q.get("address") ?? ""} />;
      case "/app/settings": return <SettingsScreen />;
      case "/app/token": return <TokenScreen address={q.get("address") ?? ""} {...pushed} />;
      case "/app/activity": return <ActivityScreen {...pushed} />;
      case "/app/shield": return <ShieldScreen {...pushed} />;
      case "/app/mind": return <MindScreen {...pushed} />;
      case "/app/keys": return <KeysScreen {...pushed} />;
      case "/app/address-book": return <AddressBookScreen {...pushed} />;
      case "/app/create": return <CreateWalletScreen {...pushed} />;
      case "/app/import": return <ImportWalletScreen {...pushed} />;
      case "/app/upgrade": return <UpgradeScreen {...pushed} />;
      case "/app/verify": return <VerifyScreen tx={q.get("tx") ?? ""} {...pushed} />;
      default: return <WalletScreen />;
    }
  };

  const activeTab = tabIndex(settle(stack)[0]!.path);

  const app = (
    <div className={`native ${desktop ? "in-device" : "fullscreen"}`}>
      <SheetHost.Provider value={host}>
        <div className="native-viewport">
          {stack.map((l) => {
            const hidden = l.cls === "under" || l.cls.startsWith("out");
            return (
              <div key={l.id} className={`layer ${l.cls}`} aria-hidden={hidden ? true : undefined}>
                <LayerActive.Provider value={!hidden}>{render(l)}</LayerActive.Provider>
              </div>
            );
          })}
        </div>
        <nav className="tabbar" aria-label="App" style={{ ["--tab" as string]: Math.max(0, activeTab) }}>
          <span className="tabbar-pill" aria-hidden="true" />
          {TABS.map((tb, i) => (
            <button key={tb.path} className={i === activeTab ? "on" : ""} onClick={() => navigate(tb.path)} aria-current={i === activeTab ? "page" : undefined}>
              <span className="tab-icon">{tb.icon}</span>
              <span className="tab-label">{tb.label}</span>
            </button>
          ))}
        </nav>
        <div className="sheet-host" ref={setHost} />
        <ConnectHelpSheet />
        <UnlockSheet />
        <SignSheet />
        <Toasts />
        {locked && <LockScreen />}
        {splash && (
          <div className="splash" aria-hidden="true">
            <img src="/brand/app-icon-512.png" alt="" width="112" height="112" />
            <b className="display">Qi Wallet</b>
          </div>
        )}
      </SheetHost.Provider>
    </div>
  );

  if (!desktop) return app;

  return (
    <div className="device-stage">
      <aside className="device-side">
        <a className="device-brand" href="/" onClick={(e) => { e.preventDefault(); navigate("/"); }}>
          <img src="/brand/app-icon-192.png" alt="" width="44" height="44" />
          <span className="display">Qi Wallet</span>
        </a>
        <h1 className="display">Smart before you sign.</h1>
        <div className="device-qr">
          <QrCode value={`${window.location.origin}/app`} label="Open Qi Wallet on your phone" />
          <span>Scan to open on your phone</span>
        </div>
      </aside>
      <div className="device" style={{ ["--s" as string]: scale }}>
        <div className="device-frame">
          <span className="device-btn a" aria-hidden="true" />
          <span className="device-btn b" aria-hidden="true" />
          <span className="device-btn c" aria-hidden="true" />
          <div className="device-screen">
            <div className="device-status" aria-hidden="true">
              <span className="mono">9:41</span>
              <span className="device-island" />
              <span className="device-icons"><i /><i /><i /></span>
            </div>
            {app}
          </div>
        </div>
      </div>
    </div>
  );
}
