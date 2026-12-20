import { persisted } from "./store";
import type { LeanJob, LeanReply, LeanResult } from "./leanWorker";
import type { Hex } from "./wallet";

/** After this many signing requests the app asks for the next key. */
export const KEY_BUDGET = 100_000;
/** No request is served past this count. The scheme's own limit is 130,687. */
const KEY_STOP = 130_000;

export type KeyState = {
  index: number;
  publicKey: Hex;
  /** Public tree nodes, base64. They make the next start fast and hold no secret. */
  cache: string;
  /** Signing requests so far, written before each one starts. */
  requests: number;
};

/** One entry per key store, purpose and vault owner. A restored store starts without one, so its count is unknown. */
export const keyStates = persisted<Record<string, KeyState>>("qi-quantum-key", {});

/** Requests served by one key. Two wallets on a device can open their vaults with the same key, so every entry counts. */
export const requestsOf = (publicKey: Hex): number =>
  Object.values(keyStates.get()).reduce((n, s) => (s.publicKey.toLowerCase() === publicKey.toLowerCase() ? n + s.requests : n), 0);

const toHex = (b: Uint8Array): Hex => `0x${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;

function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 4096) s += String.fromCharCode(...b.subarray(i, i + 4096));
  return btoa(s);
}

function fromBase64(s: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

type Waiting = { resolve: (r: LeanResult) => void; reject: (e: Error) => void; onProgress?: ((share: number) => void) | undefined };

let worker: Worker | null = null;
let lastId = 0;
const waiting = new Map<number, Waiting>();

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./leanWorker.ts", import.meta.url), { type: "module" });
  w.onmessage = ({ data }: MessageEvent<LeanReply>) => {
    const job = waiting.get(data.id);
    if (!job) return;
    if ("progress" in data) {
      job.onProgress?.(data.progress);
      return;
    }
    waiting.delete(data.id);
    if ("result" in data) job.resolve(data.result);
    else job.reject(new Error(data.error));
  };
  w.onerror = () => {
    worker = null;
    w.terminate();
    for (const job of waiting.values()) job.reject(new Error("worker_failed"));
    waiting.clear();
  };
  worker = w;
  return w;
}

async function run(job: Omit<LeanJob, "id">, onProgress?: (share: number) => void): Promise<LeanResult> {
  if (typeof Worker === "undefined") return (await import("./leanWorker")).runLean(job, onProgress);
  return new Promise<LeanResult>((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, { resolve, reject, onProgress });
    // The seed moves to the worker, which wipes it; no copy stays here.
    getWorker().postMessage({ id, ...job } satisfies LeanJob, [job.seed.buffer as ArrayBuffer]);
  });
}

export type BuiltKey = { publicKey: Hex; cache: string };

/** The public key of a seed. Takes a moment the first time, so it runs off the main thread. */
export async function buildKey(seed: Uint8Array, onProgress?: (share: number) => void): Promise<BuiltKey> {
  const r = await run({ seed: seed.slice(), cache: null, message: null }, onProgress);
  return { publicKey: toHex(r.publicKey), cache: toBase64(r.cache) };
}

export type LeanSigned = { signature: Hex; verified: boolean; verifyMs: number; requests: number };

/** Signs 40 bytes with the key in `slot`. The request is counted first, so a crash can only over-count. */
export async function signWith(slot: string, seed: Uint8Array, message: Uint8Array): Promise<LeanSigned> {
  const state = keyStates.get()[slot];
  if (!state) throw new Error("no_key");
  const requests = requestsOf(state.publicKey) + 1;
  if (requests > KEY_STOP) throw new Error("key_used_up");
  keyStates.set((all) => ({ ...all, [slot]: { ...state, requests: state.requests + 1 } }));
  const r = await run({ seed: seed.slice(), cache: fromBase64(state.cache), message });
  if (!r.signature || toHex(r.publicKey) !== state.publicKey) throw new Error("key_mismatch");
  return { signature: toHex(r.signature), verified: r.verified, verifyMs: r.verifyMs, requests };
}
