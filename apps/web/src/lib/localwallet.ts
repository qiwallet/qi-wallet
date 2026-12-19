import type { BackupEnvelope } from "@qi/pq-crypto";
import type { Review } from "@qi/keyring";
import { getAddress } from "viem";
import { createSeed, loadSeed, seedStore, storeSeed } from "./keystore";
import { accountStore, settings } from "./state";
import { persisted, store } from "./store";
import { CHAIN, chooseWallet, registerLocalWallet, type Eip1193, type Hex } from "./wallet";

/** EIP-6963 style id of the wallet that lives in this app. */
export const LOCAL_WALLET_ID = "tech.qiwallet.local";

/** Chains the built-in wallet signs for: chain 4663, its testnet, and the networks Quantum Swap bridges from. */
export const LOCAL_CHAINS: readonly number[] = [CHAIN.id, 46630, 1, 42161, 8453];

export type LocalRecord = {
  /** Lower-case address, readable while locked. */
  address: Hex;
  kind: "phrase" | "key";
  /** The phrase or key, sealed with the user's password (scrypt and AES-256-GCM). */
  envelope: BackupEnvelope;
  createdAt: number;
  /** The phrase was confirmed, or a backup file was saved. */
  backedUp: boolean;
};

export const localRecord = persisted<LocalRecord | null>("qi-local-wallet", null);

/** True while the key is not in memory. */
export const localLocked = store(true);

type Unlocked = { key: Hex; mnemonic: string | null; accountIndex: number };
let unlocked: Unlocked | null = null;

const keyring = (): Promise<typeof import("@qi/keyring")> => import("@qi/keyring");

export class LocalWalletError extends Error {
  constructor(readonly code: "wrong_password" | "weak_password" | "bad_phrase" | "bad_key" | "bad_backup" | "seed_only" | "seed_conflict" | "has_wallet" | "no_wallet") {
    super(code);
  }
}

async function wrap<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof LocalWalletError) throw e;
    const code = (e as { code?: unknown }).code;
    if (code === "wrong_password" || code === "weak_password" || code === "bad_phrase" || code === "bad_key" || code === "bad_backup") throw new LocalWalletError(code);
    throw e;
  }
}

function setUnlocked(next: Unlocked | null): void {
  unlocked = next;
  localLocked.set(next === null);
  if (next) touchLocal();
}

/** Makes the built-in wallet the active one and shows its account. */
function activate(address: Hex): void {
  chooseWallet(LOCAL_WALLET_ID);
  accountStore.set(address);
}

/**
 * A 24-word phrase brings its Quantum Key with it; any other wallet gets a random one. A random key
 * already on this device stays, because only its own backup file can restore it.
 */
async function ensureQuantumSeed(mnemonic: string | null): Promise<void> {
  const current = seedStore.get();
  if (current && !current.fromPhrase) return;
  const root = mnemonic ? (await keyring()).phraseQuantumRoot(mnemonic) : null;
  if (root) {
    await storeSeed(root, true);
    root.fill(0);
  } else await createSeed();
}

type Save = { mnemonic: string | null; accountIndex: number; key: Hex; password: string; backedUp: boolean; replace: boolean };

async function save(s: Save): Promise<Hex> {
  const kr = await keyring();
  const address = kr.accountAddress(s.key).toLowerCase() as Hex;
  const current = localRecord.get();
  // A different wallet on this device is only replaced after the user confirmed it.
  if (current && current.address !== address && !s.replace) throw new LocalWalletError("has_wallet");
  const envelope = await kr.sealSecrets({ accountKey: s.key, mnemonic: s.mnemonic, accountIndex: s.accountIndex, quantumSeed: null, createdAt: new Date().toISOString() }, s.password);
  localRecord.set({ address, kind: s.mnemonic ? "phrase" : "key", envelope, createdAt: Date.now(), backedUp: s.backedUp });
  setUnlocked({ key: s.key, mnemonic: s.mnemonic, accountIndex: s.accountIndex });
  activate(address);
  await ensureQuantumSeed(s.mnemonic).catch(() => undefined);
  return address;
}

/** A fresh phrase for the create flow; nothing is stored until `createLocal`. */
export async function draftPhrase(): Promise<string> {
  return (await keyring()).newPhrase();
}

export function createLocal(phrase: string, password: string, replace = false): Promise<Hex> {
  return wrap(async () => {
    const kr = await keyring();
    kr.checkPassword(password);
    return save({ mnemonic: kr.normalizePhrase(phrase), accountIndex: 0, key: kr.phraseKey(phrase, 0), password, backedUp: true, replace });
  });
}

/** Addresses of the first accounts on a phrase, for the import picker. */
export function phraseAccounts(phrase: string): Promise<Hex[]> {
  return wrap(async () => {
    const kr = await keyring();
    const out: Hex[] = [];
    for (let i = 0; i < kr.PHRASE_ACCOUNTS; i++) out.push(kr.accountAddress(kr.phraseKey(phrase, i)).toLowerCase() as Hex);
    return out;
  });
}

export function importPhrase(phrase: string, accountIndex: number, password: string, replace = false): Promise<Hex> {
  return wrap(async () => {
    const kr = await keyring();
    kr.checkPassword(password);
    // The user already holds this phrase, so it counts as backed up.
    return save({ mnemonic: kr.normalizePhrase(phrase), accountIndex, key: kr.phraseKey(phrase, accountIndex), password, backedUp: true, replace });
  });
}

/** Accepts 64 hex characters with or without 0x. */
export function normalizeKey(text: string): Hex | null {
  const t = text.trim().replace(/^0x/i, "");
  return /^[0-9a-fA-F]{64}$/.test(t) ? (`0x${t.toLowerCase()}` as Hex) : null;
}

export function importKey(text: string, password: string, replace = false): Promise<Hex> {
  return wrap(async () => {
    const kr = await keyring();
    kr.checkPassword(password);
    const key = normalizeKey(text);
    if (!key || !kr.isAccountKey(key)) throw new LocalWalletError("bad_key");
    return save({ mnemonic: null, accountIndex: 0, key, password, backedUp: true, replace });
  });
}

/**
 * Opens a Qi Wallet backup file. A wallet in it becomes the built-in wallet, sealed with the same
 * password; a Quantum seed in it is restored to this device unless that would replace a different
 * seed that was never backed up. A file with only a Quantum seed throws `seed_only` after restoring
 * it, or `seed_conflict` when it would replace an unbacked seed (Quantum Keys handles that case).
 */
export function restoreLocal(fileText: string, password: string, replace = false): Promise<Hex> {
  return wrap(async () => {
    const kr = await keyring();
    const secrets = await kr.openSecrets(kr.parseBackupFile(fileText), password);
    if (secrets.accountKey) {
      const current = localRecord.get();
      if (current && current.address !== kr.accountAddress(secrets.accountKey).toLowerCase() && !replace) throw new LocalWalletError("has_wallet");
    }
    if (secrets.quantumSeed) {
      const existing = seedStore.get();
      const safe = !existing || existing.backedUp;
      if (safe) await storeSeed(Uint8Array.from(secrets.quantumSeed.match(/../g) ?? [], (b) => parseInt(b, 16)), true);
      else if (!secrets.accountKey) throw new LocalWalletError("seed_conflict");
    }
    if (!secrets.accountKey) throw new LocalWalletError("seed_only");
    return save({ mnemonic: secrets.mnemonic ?? null, accountIndex: secrets.accountIndex ?? 0, key: secrets.accountKey, password, backedUp: true, replace });
  });
}

export function unlockLocal(password: string): Promise<void> {
  return wrap(async () => {
    const record = localRecord.get();
    if (!record) throw new LocalWalletError("no_wallet");
    const secrets = await (await keyring()).openSecrets(record.envelope, password);
    if (!secrets.accountKey) throw new LocalWalletError("bad_backup");
    setUnlocked({ key: secrets.accountKey, mnemonic: secrets.mnemonic ?? null, accountIndex: secrets.accountIndex ?? 0 });
  });
}

export function lockLocal(): void {
  setUnlocked(null);
}

/** The phrase (or the key of an imported key), after the password is checked again. */
export function revealLocal(password: string): Promise<{ kind: "phrase" | "key"; secret: string }> {
  return wrap(async () => {
    const record = localRecord.get();
    if (!record) throw new LocalWalletError("no_wallet");
    const secrets = await (await keyring()).openSecrets(record.envelope, password);
    if (secrets.mnemonic) return { kind: "phrase", secret: secrets.mnemonic };
    if (secrets.accountKey) return { kind: "key", secret: secrets.accountKey };
    throw new LocalWalletError("bad_backup");
  });
}

/** An encrypted backup file with the wallet and this device's Quantum seed, sealed with the wallet password. */
export function backupLocal(password: string): Promise<Blob> {
  return wrap(async () => {
    const record = localRecord.get();
    if (!record) throw new LocalWalletError("no_wallet");
    const kr = await keyring();
    const secrets = await kr.openSecrets(record.envelope, password);
    const seed = await loadSeed().catch(() => null);
    // A key that comes from a 24-word phrase is in the file already, as the phrase.
    const quantumSeed = seed?.length === 32 ? Array.from(seed, (b) => b.toString(16).padStart(2, "0")).join("") : null;
    seed?.fill(0);
    const envelope = await kr.sealSecrets({ ...secrets, quantumSeed, createdAt: new Date(record.createdAt).toISOString() }, password);
    localRecord.set({ ...record, backedUp: true });
    const sealedSeed = seedStore.get();
    if (sealedSeed && quantumSeed) seedStore.set({ ...sealedSeed, backedUp: true });
    return new Blob([JSON.stringify(envelope, null, 2)], { type: "application/json" });
  });
}

/** Wipes the built-in wallet from this device. The Quantum seed stays (Quantum Keys manages it). */
export function removeLocal(): void {
  const record = localRecord.get();
  setUnlocked(null);
  localRecord.set(null);
  if (record && accountStore.get() === record.address) accountStore.set(null);
  chooseWallet(null);
}

// Auto-lock: the key leaves memory after the idle time set in Settings, and when the page is hidden
// for longer than that.
let lastActive = Date.now();

export function touchLocal(): void {
  lastActive = Date.now();
}

if (typeof window !== "undefined") {
  const check = (): void => {
    if (unlocked && Date.now() - lastActive > settings.get().autoLockMinutes * 60_000) lockLocal();
  };
  window.setInterval(check, 10_000);
  window.addEventListener("pointerdown", touchLocal, { passive: true });
  window.addEventListener("keydown", touchLocal);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") check();
  });
}

// ---- Provider -------------------------------------------------------------------------------

type Pending<T> = { resolve: (v: T) => void; reject: (e: unknown) => void };

/** Open while a request waits for the password. */
export const unlockAsk = store<Pending<void> | null>(null);
/** Open while a signature waits for the user. */
export const signAsk = store<(Pending<void> & { review: Review }) | null>(null);

const rejected = async (message: string): Promise<Error> => {
  const { ProviderRpcError, ERR } = await keyring();
  return new ProviderRpcError(ERR.userRejected, message);
};

function askUnlock(): Promise<void> {
  unlockAsk.get()?.reject(new Error("replaced"));
  return new Promise<void>((resolve, reject) => unlockAsk.set({ resolve, reject }));
}

function askSign(review: Review): Promise<void> {
  signAsk.get()?.reject(new Error("replaced"));
  return new Promise<void>((resolve, reject) => signAsk.set({ resolve, reject, review }));
}

/** Called by the unlock sheet. */
export function answerUnlock(ok: boolean): void {
  const p = unlockAsk.get();
  unlockAsk.set(null);
  if (!p) return;
  if (ok) p.resolve();
  else void rejected("Unlock cancelled").then(p.reject);
}

/** Called by the signing sheet. */
export function answerSign(ok: boolean): void {
  const p = signAsk.get();
  signAsk.set(null);
  if (!p) return;
  if (ok) p.resolve();
  else void rejected("Rejected in Qi Wallet").then(p.reject);
}

let chainId: number = CHAIN.id;
const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
const emit = (event: string, ...args: unknown[]): void => listeners.get(event)?.forEach((fn) => fn(...args));

localRecord.subscribe(() => emit("accountsChanged", localRecord.get() ? [localRecord.get()!.address] : []));

let rpcId = 0;

async function rpc(id: number, method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(`/api/rpc/${id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  const body = (await res.json().catch(() => null)) as { result?: unknown; error?: { code?: number; message?: string } } | null;
  if (body && "result" in body) return body.result;
  const { ProviderRpcError, ERR } = await keyring();
  const code = typeof body?.error?.code === "number" ? body.error.code : ERR.internal;
  throw new ProviderRpcError(code, (body?.error?.message ?? `Network error ${res.status}`).slice(0, 200));
}

let handler: ((origin: string, args: { method: string; params?: unknown }) => Promise<unknown>) | null = null;

async function getHandler(): Promise<NonNullable<typeof handler>> {
  if (handler) return handler;
  const kr = await keyring();
  const address = (): ReturnType<typeof getAddress>[] => {
    const r = localRecord.get();
    return r ? [getAddress(r.address)] : [];
  };
  handler = kr.createProvider({
    chains: LOCAL_CHAINS,
    chainId: () => chainId,
    switchChain: (id) => {
      chainId = id;
      emit("chainChanged", `0x${id.toString(16)}`);
    },
    accounts: () => address(),
    connect: async () => {
      const list = address();
      if (list.length === 0) throw await rejected("No wallet on this device");
      return list;
    },
    disconnect: () => undefined,
    signer: (from) => {
      const r = localRecord.get();
      if (!unlocked || !r || r.address !== from.toLowerCase()) return null;
      return kr.signerFor(unlocked.key);
    },
    rpc,
    review: (review) => askSign(review),
  });
  return handler;
}

const NEEDS_KEY = new Set(["eth_sendTransaction", "personal_sign", "eth_signTypedData_v4"]);

/** The built-in wallet as an EIP-1193 provider for the app's own flows. */
export const localProvider: Eip1193 = {
  async request(args) {
    if (NEEDS_KEY.has(args.method) && !unlocked) await askUnlock();
    touchLocal();
    const h = await getHandler();
    try {
      return await h(window.location.origin, args);
    } catch (e) {
      throw (await keyring()).toProviderError(e);
    }
  },
  on(event, fn) {
    let set = listeners.get(event);
    if (!set) listeners.set(event, (set = new Set()));
    set.add(fn);
  },
  removeListener(event, fn) {
    listeners.get(event)?.delete(fn);
  },
};

registerLocalWallet(LOCAL_WALLET_ID, localProvider, () => localRecord.get() !== null);
