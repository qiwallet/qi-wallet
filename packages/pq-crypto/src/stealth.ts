import { secp256k1 } from "@noble/curves/secp256k1.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256, sha3_256 } from "@noble/hashes/sha3.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { getAddress, hexToBytes, toHex, type Address } from "viem";

/** ERC-8441: stealth addresses whose announcements are encrypted with ML-KEM-768 and secp256k1 together. */
export const STEALTH_SCHEME_ID = 3n;
export const STEALTH_SIZES = { seed: 128, meta: 1250, ephemeral: 1121 } as const;

const POINT = 33;
const N = secp256k1.Point.Fn.ORDER;
const DS_PAYMENT = utf8ToBytes("pq-stealth/hybrid-payment/v1");
const DS_OFFSET = utf8ToBytes("pq-stealth/offset/v1");
const DS_TAG = utf8ToBytes("pq-stealth/view-tag/v1");
const SALT = utf8ToBytes("qi-wallet/stealth/v1");

export interface StealthMeta {
  spendingPub: Uint8Array;
  viewingPub: Uint8Array;
  /** ML-KEM-768 encapsulation key. */
  kemPub: Uint8Array;
}

export interface StealthKeys extends StealthMeta {
  /** What the owner registers: spendingPub, viewingPub and kemPub, 1250 bytes. */
  meta: Uint8Array;
  spendingKey: Uint8Array;
  viewingKey: Uint8Array;
  kemKey: Uint8Array;
}

export interface StealthPayment {
  address: Address;
  ephemeralPubKey: Uint8Array;
  viewTag: number;
}

const toInt = (b: Uint8Array): bigint => BigInt(toHex(b));
const toScalar = (n: bigint): Uint8Array => hexToBytes(toHex(n, { size: 32 }));
const isScalar = (n: bigint): boolean => n > 0n && n < N;
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** A point in 33-byte compressed form. Other encodings the curve library would read are refused. */
function point(bytes: Uint8Array): InstanceType<typeof secp256k1.Point> {
  if (bytes.length !== POINT || (bytes[0] !== 2 && bytes[0] !== 3)) throw new Error("bad point");
  return secp256k1.Point.fromBytes(bytes);
}

const ecdhX = (secret: Uint8Array, pub: Uint8Array): Uint8Array => point(pub).multiply(toInt(secret)).toBytes(true).slice(1);

const addressOf = (p: InstanceType<typeof secp256k1.Point>): Address => getAddress(toHex(keccak_256(p.toBytes(false).slice(1)).slice(12)));

/** The range check of the standard: never reduced, null when it fails. */
export function stealthOffset(base: Uint8Array): bigint | null {
  const n = toInt(base);
  return isScalar(n) ? n : null;
}

export const stealthOffsetBase = (secret: Uint8Array): Uint8Array => sha256(concatBytes(DS_OFFSET, secret));
export const stealthViewTag = (secret: Uint8Array): number => sha256(concatBytes(DS_TAG, secret))[0]!;

export function stealthSecret(ecdh: Uint8Array, kem: Uint8Array, ephemeral: Uint8Array, cipherText: Uint8Array, viewingPub: Uint8Array, kemPub: Uint8Array): Uint8Array {
  return sha3_256(concatBytes(DS_PAYMENT, ecdh, kem, ephemeral, cipherText, viewingPub, kemPub));
}

/**
 * The 128-byte key seed of one wallet address: three independent outputs of the Quantum Key secret,
 * so the same words or backup bring the keys back on another device.
 */
export function stealthSeed(quantumSecret: Uint8Array, owner: Address): Uint8Array {
  if (quantumSecret.length !== 32 && quantumSecret.length !== 64) throw new Error("bad secret");
  const account = hexToBytes(owner.toLowerCase() as Address);
  const part = (label: string, length: number): Uint8Array => hkdf(sha256, quantumSecret, SALT, concatBytes(utf8ToBytes(label), account), length);
  const scalar = (label: string): Uint8Array => toScalar((toInt(part(label, 48)) % (N - 1n)) + 1n);
  return concatBytes(scalar("spending"), scalar("viewing"), part("kem", 64));
}

export function stealthKeys(seed: Uint8Array): StealthKeys {
  if (seed.length !== STEALTH_SIZES.seed) throw new Error("bad seed");
  const spendingKey = seed.slice(0, 32);
  const viewingKey = seed.slice(32, 64);
  if (!isScalar(toInt(spendingKey)) || !isScalar(toInt(viewingKey))) throw new Error("bad seed");
  for (const at of [32, 64, 96]) if (same(spendingKey, seed.slice(at, at + 32))) throw new Error("bad seed");
  const spendingPub = secp256k1.getPublicKey(spendingKey, true);
  const viewingPub = secp256k1.getPublicKey(viewingKey, true);
  const kem = ml_kem768.keygen(seed.slice(64));
  return { spendingKey, viewingKey, kemKey: kem.secretKey, spendingPub, viewingPub, kemPub: kem.publicKey, meta: concatBytes(spendingPub, viewingPub, kem.publicKey) };
}

export function parseStealthMeta(meta: Uint8Array): StealthMeta {
  if (meta.length !== STEALTH_SIZES.meta) throw new Error("bad meta-address");
  const parts = { spendingPub: meta.slice(0, POINT), viewingPub: meta.slice(POINT, 2 * POINT), kemPub: meta.slice(2 * POINT) };
  point(parts.spendingPub);
  point(parts.viewingPub);
  return parts;
}

/** A fresh one-time address for the owner of `meta`, with the announcement that lets them find it. */
export function stealthPay(meta: Uint8Array): StealthPayment {
  const { spendingPub, viewingPub, kemPub } = parseStealthMeta(meta);
  for (;;) {
    const ephemeralKey = secp256k1.utils.randomSecretKey();
    const ephemeral = secp256k1.getPublicKey(ephemeralKey, true);
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(kemPub);
    const secret = stealthSecret(ecdhX(ephemeralKey, viewingPub), sharedSecret, ephemeral, cipherText, viewingPub, kemPub);
    const offset = stealthOffset(stealthOffsetBase(secret));
    if (offset === null) continue;
    const target = point(spendingPub).add(secp256k1.Point.BASE.multiply(offset));
    if (target.is0()) continue;
    return { address: addressOf(target), ephemeralPubKey: concatBytes(ephemeral, cipherText), viewTag: stealthViewTag(secret) };
  }
}

/** The offset of a payment that belongs to `keys`, or null. Malformed input is never an error here. */
function match(keys: Omit<StealthKeys, "spendingKey" | "meta">, address: string, ephemeralPubKey: Uint8Array, viewTag: number | null): bigint | null {
  if (ephemeralPubKey.length !== STEALTH_SIZES.ephemeral) return null;
  const ephemeral = ephemeralPubKey.slice(0, POINT);
  const cipherText = ephemeralPubKey.slice(POINT);
  let ecdh: Uint8Array;
  try {
    ecdh = ecdhX(keys.viewingKey, ephemeral);
  } catch {
    return null;
  }
  const secret = stealthSecret(ecdh, ml_kem768.decapsulate(cipherText, keys.kemKey), ephemeral, cipherText, keys.viewingPub, keys.kemPub);
  if (viewTag !== null && stealthViewTag(secret) !== viewTag) return null;
  const offset = stealthOffset(stealthOffsetBase(secret));
  if (offset === null) return null;
  const target = point(keys.spendingPub).add(secp256k1.Point.BASE.multiply(offset));
  return !target.is0() && addressOf(target).toLowerCase() === address.toLowerCase() ? offset : null;
}

/** Whether an announced payment belongs to `keys`. The derived address decides, not the one-byte tag. */
export function stealthOwns(keys: Omit<StealthKeys, "spendingKey" | "meta">, announced: { address: string; ephemeralPubKey: Uint8Array; viewTag: number }): boolean {
  return match(keys, announced.address, announced.ephemeralPubKey, announced.viewTag) !== null;
}

/**
 * The private key of one payment. Never store or show it: together with the payment's secret it
 * gives away the master spending key.
 */
export function stealthSpendingKey(keys: StealthKeys, address: string, ephemeralPubKey: Uint8Array): Uint8Array {
  const offset = match(keys, address, ephemeralPubKey, null);
  if (offset === null) throw new Error("not ours");
  const key = toScalar((toInt(keys.spendingKey) + offset) % N);
  if (addressOf(point(secp256k1.getPublicKey(key, true))).toLowerCase() !== address.toLowerCase()) throw new Error("not ours");
  return key;
}
