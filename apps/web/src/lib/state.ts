import { persisted, store } from "./store";
import type { RadarResult, WalletBalances } from "./api";
import type { Hex } from "./wallet";

export type Currency = "USD" | "ETH";
export type AutoLock = 1 | 5 | 15;

export type Settings = {
  hideBalances: boolean;
  holdToSign: boolean;
  currency: Currency;
  appLock: boolean;
  autoLockMinutes: AutoLock;
  slippageBps: number;
};

const DEFAULT_SETTINGS: Settings = {
  hideBalances: false,
  holdToSign: true,
  currency: "USD",
  appLock: false,
  autoLockMinutes: 5,
  slippageBps: 100,
};

export const settings = persisted<Settings>("qi-settings", DEFAULT_SETTINGS);
settings.set((s) => ({ ...DEFAULT_SETTINGS, ...s }));

export const setSetting = <K extends keyof Settings>(key: K, value: Settings[K]): void => settings.set((s) => ({ ...s, [key]: value }));

export type Contact = { address: Hex; label: string; addedAt: number };

export const addressBook = persisted<Contact[]>("qi-address-book", []);

export const accountStore = persisted<Hex | null>("qi-account", null);

export type PasskeyRecord = { id: string; publicKey: string; createdAt: number };

export const passkeyStore = persisted<PasskeyRecord | null>("qi-passkey", null);

export const joinedStore = persisted<string | null>("qi-ref-joined", null);

export const market = store<{ ethUsd: number | null }>({ ethUsd: null });

export const balancesStore = store<{ address: Hex; data: WalletBalances; at: number } | null>(null);

export const ownRadarStore = store<{ address: Hex; data: RadarResult | null; at: number } | null>(null);

export const lockStore = store<boolean>(false);

export function pendingInviteCode(): string | null {
  const code = localStorage.getItem("qi-ref")?.trim() ?? "";
  return /^[A-Za-z0-9_-]{2,40}$/.test(code) ? code : null;
}

export function resetAppData(): Promise<void> {
  Object.keys(localStorage).filter((k) => k.startsWith("qi-")).forEach((k) => localStorage.removeItem(k));
  Object.keys(sessionStorage).filter((k) => k.startsWith("qi-")).forEach((k) => sessionStorage.removeItem(k));
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase("qi-keystore");
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
}
