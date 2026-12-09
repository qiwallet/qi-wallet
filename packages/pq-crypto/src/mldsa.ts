import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { ML_DSA_SIZES, type PqAlg } from "./algorithms";

export interface PqKeypair {
  alg: PqAlg;
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export interface SignOptions {
  /** FIPS 204 context string (at most 255 bytes); verification must pass the same bytes. */
  context?: Uint8Array;
  /** Deterministic signing when false; hedged (randomized) signing otherwise. */
  randomized?: boolean;
}

const SEED_BYTES = 32;

function scheme(alg: PqAlg): typeof ml_dsa44 {
  return alg === "ML_DSA_44" ? ml_dsa44 : ml_dsa65;
}

/** ML-DSA key pair. A 32-byte seed makes it deterministic; without one it is random. */
export function generateKeypair(alg: PqAlg, seed?: Uint8Array): PqKeypair {
  if (seed !== undefined && seed.length !== SEED_BYTES) throw new Error(`seed must be ${SEED_BYTES} bytes`);
  const { publicKey, secretKey } = scheme(alg).keygen(seed);
  return { alg, publicKey: new Uint8Array(publicKey), secretKey: new Uint8Array(secretKey) };
}

export function sign(alg: PqAlg, message: Uint8Array, secretKey: Uint8Array, options: SignOptions = {}): Uint8Array {
  if (secretKey.length !== ML_DSA_SIZES[alg].secretKey) throw new Error("secret key length does not match the algorithm");
  const signature = scheme(alg).sign(message, secretKey, {
    ...(options.context ? { context: options.context } : {}),
    ...(options.randomized === false ? { extraEntropy: false as const } : {}),
  });
  return new Uint8Array(signature);
}

/** Returns false for any malformed input instead of throwing. */
export function verify(alg: PqAlg, signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array, options: Pick<SignOptions, "context"> = {}): boolean {
  if (publicKey.length !== ML_DSA_SIZES[alg].publicKey || signature.length !== ML_DSA_SIZES[alg].signature) return false;
  try {
    return scheme(alg).verify(signature, message, publicKey, options.context ? { context: options.context } : {});
  } catch {
    return false;
  }
}
