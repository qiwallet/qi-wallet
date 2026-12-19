import { leanKey, leanVerify } from "@qi/pq-crypto";

export type LeanJob = { id: number; seed: Uint8Array; cache: Uint8Array | null; message: Uint8Array | null };
export type LeanResult = { publicKey: Uint8Array; cache: Uint8Array; signature: Uint8Array | null; verified: boolean; verifyMs: number };
export type LeanReply = { id: number; progress: number } | { id: number; result: LeanResult } | { id: number; error: string };

/** Builds the key and, with a message, one signature that is checked again from the public key alone. */
export function runLean(job: Omit<LeanJob, "id">, onProgress?: (share: number) => void): LeanResult {
  const key = leanKey(job.seed, { ...(job.cache ? { cache: job.cache } : {}), onProgress: (done, total) => onProgress?.(done / total) });
  if (!job.message) return { publicKey: key.publicKey, cache: key.cache, signature: null, verified: false, verifyMs: 0 };
  const signature = key.sign(job.message);
  const started = performance.now();
  const verified = leanVerify(key.publicKey, job.message, signature);
  return { publicKey: key.publicKey, cache: key.cache, signature, verified, verifyMs: performance.now() - started };
}

type WorkerScope = { postMessage: (m: LeanReply) => void; onmessage: ((e: MessageEvent<LeanJob>) => void) | null };

if ("WorkerGlobalScope" in globalThis) {
  const scope = self as unknown as WorkerScope;
  scope.onmessage = ({ data }) => {
    try {
      scope.postMessage({ id: data.id, result: runLean(data, (progress) => scope.postMessage({ id: data.id, progress })) });
    } catch (e) {
      scope.postMessage({ id: data.id, error: e instanceof Error ? e.message : "failed" });
    } finally {
      data.seed.fill(0);
    }
  };
}
