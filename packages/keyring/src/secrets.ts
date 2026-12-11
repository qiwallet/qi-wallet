import { BackupError, decryptBackup, encryptBackup, type BackupEnvelope, type EncryptOptions } from "@qi/pq-crypto";
import type { Hex } from "viem";
import { isAccountKey } from "./account";
import { KeyringError } from "./errors";
import { isPhrase, normalizePhrase, phraseKey } from "./phrase";

/** Body kind of a version 2 backup: the account key and the Quantum seed in one file. */
export const BACKUP_KIND = "qi-wallet-backup";
/** Body kind of the version 1 backup the web app wrote before accounts existed: the Quantum seed only. */
export const LEGACY_SEED_KIND = "qi-quantum-vault-seed";

/** Minimum password length for a backup or the extension's lock. */
export const PASSWORD_MIN_LENGTH = 12;

export interface WalletSecrets {
  /** secp256k1 account key, or null in a version 1 file. Derived from the phrase when there is one. */
  accountKey: Hex | null;
  /** Recovery phrase the account key comes from (version 3), or absent for a key-only wallet. */
  mnemonic?: string | null;
  /** Account number on the phrase's standard path (version 3). */
  accountIndex?: number;
  /** Quantum seed as 64 lowercase hex characters without 0x (the version 1 encoding), or null. */
  quantumSeed: string | null;
  /** ISO 8601 time the secrets were first created on a device. */
  createdAt: string;
}

const SEED = /^[0-9a-fA-F]{64}$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const isIndex = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 2 ** 31;

export function encodeSecrets(s: WalletSecrets): string {
  if (s.mnemonic) {
    const index = s.accountIndex ?? 0;
    if (!isPhrase(s.mnemonic) || !isIndex(index)) throw new KeyringError("bad_phrase");
    if (s.accountKey !== null && s.accountKey.toLowerCase() !== phraseKey(s.mnemonic, index).toLowerCase()) throw new KeyringError("bad_key");
    if (s.quantumSeed !== null && !SEED.test(s.quantumSeed)) throw new KeyringError("bad_key");
    return JSON.stringify({ v: 3, kind: BACKUP_KIND, mnemonic: normalizePhrase(s.mnemonic), accountIndex: index, quantumSeed: s.quantumSeed?.toLowerCase() ?? null, createdAt: s.createdAt });
  }
  if (s.accountKey !== null && !isAccountKey(s.accountKey)) throw new KeyringError("bad_key");
  if (s.quantumSeed !== null && !SEED.test(s.quantumSeed)) throw new KeyringError("bad_key");
  if (s.accountKey === null && s.quantumSeed === null) throw new KeyringError("bad_key");
  return JSON.stringify({ v: 2, kind: BACKUP_KIND, accountKey: s.accountKey, quantumSeed: s.quantumSeed?.toLowerCase() ?? null, createdAt: s.createdAt });
}

/** Reads a decrypted backup body: version 3 (phrase), version 2 (key), or the version 1 Quantum-seed-only file. */
export function decodeSecrets(text: string): WalletSecrets {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new KeyringError("bad_backup");
  }
  if (!isObj(body)) throw new KeyringError("bad_backup");
  const createdAt = typeof body.createdAt === "string" ? body.createdAt : new Date(0).toISOString();
  if (body.kind === LEGACY_SEED_KIND) {
    if (typeof body.seed !== "string" || !SEED.test(body.seed)) throw new KeyringError("bad_backup");
    return { accountKey: null, quantumSeed: body.seed.toLowerCase(), createdAt };
  }
  if (body.kind === BACKUP_KIND && body.v === 3) {
    const quantumSeed = body.quantumSeed ?? null;
    if (typeof body.mnemonic !== "string" || !isPhrase(body.mnemonic) || !isIndex(body.accountIndex)) throw new KeyringError("bad_backup");
    if (quantumSeed !== null && (typeof quantumSeed !== "string" || !SEED.test(quantumSeed))) throw new KeyringError("bad_backup");
    const mnemonic = normalizePhrase(body.mnemonic);
    return { accountKey: phraseKey(mnemonic, body.accountIndex), mnemonic, accountIndex: body.accountIndex, quantumSeed: quantumSeed?.toLowerCase() ?? null, createdAt };
  }
  if (body.kind === BACKUP_KIND && body.v === 2) {
    const accountKey = body.accountKey ?? null;
    const quantumSeed = body.quantumSeed ?? null;
    if (accountKey !== null && !isAccountKey(accountKey)) throw new KeyringError("bad_backup");
    if (quantumSeed !== null && (typeof quantumSeed !== "string" || !SEED.test(quantumSeed))) throw new KeyringError("bad_backup");
    if (accountKey === null && quantumSeed === null) throw new KeyringError("bad_backup");
    return { accountKey, quantumSeed: quantumSeed?.toLowerCase() ?? null, createdAt };
  }
  throw new KeyringError("bad_backup");
}

export function checkPassword(password: string): void {
  if (password.length < PASSWORD_MIN_LENGTH) throw new KeyringError("weak_password");
}

/** Encrypts the secrets into the shared backup envelope (scrypt and AES-256-GCM, see @qi/pq-crypto). */
export async function sealSecrets(s: WalletSecrets, password: string, options?: EncryptOptions): Promise<BackupEnvelope> {
  checkPassword(password);
  return encryptBackup(encodeSecrets(s), password, options);
}

function looksLikeEnvelope(v: unknown): v is BackupEnvelope {
  return isObj(v) && v.v === 1 && typeof v.kdf === "string" && typeof v.ct === "string" && typeof v.iv === "string" && typeof v.salt === "string";
}

/** Opens an envelope from storage or from a backup file. */
export async function openSecrets(envelope: unknown, password: string): Promise<WalletSecrets> {
  if (!looksLikeEnvelope(envelope)) throw new KeyringError("bad_backup");
  let plain: Uint8Array;
  try {
    plain = await decryptBackup(envelope, password);
  } catch (e) {
    if (e instanceof BackupError) throw new KeyringError(/wrong password/.test(e.message) ? "wrong_password" : "bad_backup");
    throw e;
  }
  try {
    return decodeSecrets(new TextDecoder("utf-8", { fatal: true }).decode(plain));
  } finally {
    plain.fill(0);
  }
}

/** Parses the text of a backup file into an envelope, or throws bad_backup. */
export function parseBackupFile(text: string): BackupEnvelope {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new KeyringError("bad_backup");
  }
  if (!looksLikeEnvelope(value)) throw new KeyringError("bad_backup");
  return value;
}
