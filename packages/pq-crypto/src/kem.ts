import { ml_kem768_x25519 } from "@noble/post-quantum/hybrid.js";

/** X-Wing (ML-KEM-768 + X25519) sizes in bytes. */
export const XWING_SIZES = { publicKey: 1216, secretKey: 32, cipherText: 1120, sharedSecret: 32 } as const;

export interface KemKeypair {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
}

export interface Encapsulation {
  cipherText: Uint8Array;
  sharedSecret: Uint8Array;
}

/** X-Wing key pair; a 32-byte seed makes it deterministic. */
export function xwingKeygen(seed?: Uint8Array): KemKeypair {
  const { publicKey, secretKey } = ml_kem768_x25519.keygen(seed);
  return { publicKey: new Uint8Array(publicKey), secretKey: new Uint8Array(secretKey) };
}

/** `randomness` (64 bytes) is for reproducible tests only; leave it out in production. */
export function xwingEncapsulate(publicKey: Uint8Array, randomness?: Uint8Array): Encapsulation {
  const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(publicKey, randomness);
  return { cipherText: new Uint8Array(cipherText), sharedSecret: new Uint8Array(sharedSecret) };
}

export function xwingDecapsulate(cipherText: Uint8Array, secretKey: Uint8Array): Uint8Array {
  return new Uint8Array(ml_kem768_x25519.decapsulate(cipherText, secretKey));
}
