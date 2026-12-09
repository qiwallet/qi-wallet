import { pbkdf2Async } from "@noble/hashes/pbkdf2.js";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { fromBase64Url, toBase64Url } from "./encoding";

export type BackupKdf = "scrypt" | "pbkdf2-sha256";

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

export interface Pbkdf2Params {
  iterations: number;
}

/** Versioned, JSON-serialisable encrypted backup. Every header field is bound as AES-GCM associated data. */
export interface BackupEnvelope {
  v: 1;
  kdf: BackupKdf;
  kdfParams: ScryptParams | Pbkdf2Params;
  salt: string;
  cipher: "aes-256-gcm";
  iv: string;
  ct: string;
}

export interface EncryptOptions {
  kdf?: BackupKdf;
  scrypt?: ScryptParams;
  pbkdf2Iterations?: number;
}

export const DEFAULT_SCRYPT: ScryptParams = { N: 2 ** 17, r: 8, p: 1 };
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;

// Upper bounds stop a crafted envelope from forcing an unbounded key derivation on the device.
const MAX_SCRYPT_N = 2 ** 20;
const MAX_SCRYPT_R = 16;
const MAX_SCRYPT_P = 4;
const MAX_PBKDF2_ITERATIONS = 10_000_000;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;

export class BackupError extends Error {
  override readonly name = "BackupError";
}

function subtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c?.subtle) throw new BackupError("WebCrypto is not available");
  return c.subtle;
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

function isPowerOfTwo(n: number): boolean {
  return Number.isInteger(n) && n > 1 && (n & (n - 1)) === 0;
}

function checkScrypt(params: ScryptParams): void {
  const { N, r, p } = params;
  if (!isPowerOfTwo(N) || N > MAX_SCRYPT_N) throw new BackupError("scrypt N out of range");
  if (!Number.isInteger(r) || r < 1 || r > MAX_SCRYPT_R) throw new BackupError("scrypt r out of range");
  if (!Number.isInteger(p) || p < 1 || p > MAX_SCRYPT_P) throw new BackupError("scrypt p out of range");
}

function checkPbkdf2(params: Pbkdf2Params): void {
  if (!Number.isInteger(params.iterations) || params.iterations < 1 || params.iterations > MAX_PBKDF2_ITERATIONS) {
    throw new BackupError("pbkdf2 iterations out of range");
  }
}

async function deriveKey(password: string, salt: Uint8Array, kdf: BackupKdf, params: ScryptParams | Pbkdf2Params): Promise<Uint8Array<ArrayBuffer>> {
  const secret = password.normalize("NFKC");
  if (kdf === "scrypt") {
    const p = params as ScryptParams;
    checkScrypt(p);
    return new Uint8Array(await scryptAsync(secret, salt, { N: p.N, r: p.r, p: p.p, dkLen: KEY_BYTES, maxmem: 2 ** 31 }));
  }
  const p = params as Pbkdf2Params;
  checkPbkdf2(p);
  return new Uint8Array(await pbkdf2Async(sha256, secret, salt, { c: p.iterations, dkLen: KEY_BYTES }));
}

function header(env: Omit<BackupEnvelope, "ct">): Uint8Array<ArrayBuffer> {
  const params =
    env.kdf === "scrypt"
      ? { N: (env.kdfParams as ScryptParams).N, r: (env.kdfParams as ScryptParams).r, p: (env.kdfParams as ScryptParams).p }
      : { iterations: (env.kdfParams as Pbkdf2Params).iterations };
  const canonical = JSON.stringify([env.v, env.kdf, params, env.salt, env.cipher, env.iv]);
  return new Uint8Array(new TextEncoder().encode(canonical));
}

async function aesKey(raw: Uint8Array<ArrayBuffer>, usage: KeyUsage): Promise<CryptoKey> {
  return subtle().importKey("raw", raw, { name: "AES-GCM" }, false, [usage]);
}

export async function encryptBackup(plaintext: Uint8Array | string, password: string, options: EncryptOptions = {}): Promise<BackupEnvelope> {
  if (password.length === 0) throw new BackupError("empty password");
  const kdf = options.kdf ?? "scrypt";
  const kdfParams: ScryptParams | Pbkdf2Params =
    kdf === "scrypt" ? { ...(options.scrypt ?? DEFAULT_SCRYPT) } : { iterations: options.pbkdf2Iterations ?? DEFAULT_PBKDF2_ITERATIONS };
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const body: Omit<BackupEnvelope, "ct"> = { v: 1, kdf, kdfParams, salt: toBase64Url(salt), cipher: "aes-256-gcm", iv: toBase64Url(iv) };

  const raw = await deriveKey(password, salt, kdf, kdfParams);
  const key = await aesKey(raw, "encrypt");
  raw.fill(0);
  const data = typeof plaintext === "string" ? new TextEncoder().encode(plaintext) : new Uint8Array(plaintext);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: header(body), tagLength: 128 }, key, data);
  return { ...body, ct: toBase64Url(new Uint8Array(ct)) };
}

function parseEnvelope(env: unknown): BackupEnvelope {
  if (typeof env !== "object" || env === null) throw new BackupError("not an envelope");
  const e = env as Partial<BackupEnvelope>;
  if (e.v !== 1) throw new BackupError("unsupported envelope version");
  if (e.cipher !== "aes-256-gcm") throw new BackupError("unsupported cipher");
  if (e.kdf !== "scrypt" && e.kdf !== "pbkdf2-sha256") throw new BackupError("unsupported kdf");
  if (typeof e.salt !== "string" || typeof e.iv !== "string" || typeof e.ct !== "string" || typeof e.kdfParams !== "object" || e.kdfParams === null) {
    throw new BackupError("missing envelope fields");
  }
  return e as BackupEnvelope;
}

/** Throws BackupError on a wrong password or any tampering with the envelope. */
export async function decryptBackup(envelope: BackupEnvelope, password: string): Promise<Uint8Array> {
  const env = parseEnvelope(envelope);
  const salt = fromBase64Url(env.salt);
  const iv = fromBase64Url(env.iv);
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES) throw new BackupError("bad salt or iv length");
  const raw = await deriveKey(password, salt, env.kdf, env.kdfParams);
  const key = await aesKey(raw, "decrypt");
  raw.fill(0);
  const { ct, ...body } = env;
  try {
    const plain = await subtle().decrypt({ name: "AES-GCM", iv, additionalData: header(body), tagLength: 128 }, key, fromBase64Url(ct));
    return new Uint8Array(plain);
  } catch {
    throw new BackupError("wrong password or corrupted backup");
  }
}
