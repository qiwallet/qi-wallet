import { persisted } from "./store";
import type { Hex } from "./wallet";

export type SealedSeed = {
  iv: string;
  ct: string;
  createdAt: number;
  fingerprint: Hex;
  backedUp: boolean;
  /** Set when the key comes from a 24-word phrase, which brings it back without a file. */
  fromPhrase?: boolean;
};

export const seedStore = persisted<SealedSeed | null>("qi-qseed", null);

const DB = "qi-keystore";
const TABLE = "keys";
const WRAP = "device";

const hex = (u: Uint8Array): string => Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (h: string): Uint8Array<ArrayBuffer> => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(TABLE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function deviceKey(create: boolean): Promise<CryptoKey | null> {
  const db = await openDb();
  try {
    const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
      const req = db.transaction(TABLE).objectStore(TABLE).get(WRAP);
      req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
      req.onerror = () => reject(req.error);
    });
    if (existing || !create) return existing ?? null;
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(TABLE, "readwrite");
      tx.objectStore(TABLE).put(key, WRAP);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return key;
  } finally {
    db.close();
  }
}

const pq = (): Promise<typeof import("@qi/pq-crypto")> => import("@qi/pq-crypto");

/** Names a key store without showing it: the first one-time commitment of a random seed or of a phrase's key root. */
async function fingerprintOf(secret: Uint8Array): Promise<Hex> {
  const m = await pq();
  return m.lamportKey(secret.length === m.LEAN_ROOT_BYTES ? m.leanSeedFromRoot(secret, FINGERPRINT_ACCOUNT) : secret, 0).commitment;
}

/** An account of the phrase's key tree that only serves the fingerprint. */
const FINGERPRINT_ACCOUNT = 0x7fff_fffe;

/** Keeps the secret every Quantum Key comes from: 32 random bytes, or the 64-byte key root of a 24-word phrase. */
export async function storeSeed(seed: Uint8Array, backedUp: boolean): Promise<void> {
  const key = await deviceKey(true);
  if (!key) throw new Error("keystore_unavailable");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new Uint8Array(seed)));
  seedStore.set({ iv: hex(iv), ct: hex(ct), createdAt: Date.now(), fingerprint: await fingerprintOf(seed), backedUp, fromPhrase: seed.length === 64 });
}

export async function loadSeed(): Promise<Uint8Array | null> {
  const sealed = seedStore.get();
  if (!sealed) return null;
  const key = await deviceKey(false);
  if (!key) return null;
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unhex(sealed.iv) }, key, unhex(sealed.ct));
  return new Uint8Array(plain);
}

export async function createSeed(): Promise<Uint8Array> {
  const seed = (await pq()).newVaultSeed();
  await storeSeed(seed, false);
  return seed;
}

export async function forgetSeed(): Promise<void> {
  seedStore.set(null);
  const db = await openDb();
  await new Promise<void>((resolve) => {
    const tx = db.transaction(TABLE, "readwrite");
    tx.objectStore(TABLE).delete(WRAP);
    tx.oncomplete = tx.onerror = () => resolve();
  });
  db.close();
}

export async function backupFile(seed: Uint8Array, password: string): Promise<Blob> {
  const m = await pq();
  const env = await m.encryptBackup(JSON.stringify({ v: 1, kind: "qi-quantum-vault-seed", seed: hex(seed), createdAt: new Date().toISOString() }), password);
  const sealed = seedStore.get();
  if (sealed) seedStore.set({ ...sealed, backedUp: true });
  return new Blob([JSON.stringify(env, null, 2)], { type: "application/json" });
}

/** Thrown instead of replacing a different key on this device that was never backed up. */
export class UnbackedKeyError extends Error {
  constructor() {
    super("unbacked_key");
  }
}

/**
 * Restores a backup. A different key on this device that was never backed up is replaced only
 * with `replaceUnbacked`, which the caller sets after the user confirmed.
 */
export async function restoreFile(file: File, password: string, replaceUnbacked = false): Promise<Uint8Array> {
  const m = await pq();
  const env: unknown = JSON.parse(await file.text());
  const plain = new TextDecoder().decode(await m.decryptBackup(env as Parameters<typeof m.decryptBackup>[0], password));
  const body = JSON.parse(plain) as { kind?: string; seed?: string };
  if (body.kind !== "qi-quantum-vault-seed" || !body.seed || !/^([0-9a-f]{64}|[0-9a-f]{128})$/i.test(body.seed)) throw new Error("bad_backup");
  const seed = unhex(body.seed);
  const current = seedStore.get();
  if (current && !current.backedUp && !replaceUnbacked && current.fingerprint !== (await fingerprintOf(seed))) throw new UnbackedKeyError();
  await storeSeed(seed, true);
  return seed;
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
