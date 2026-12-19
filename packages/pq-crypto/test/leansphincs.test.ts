import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { describe, expect, it } from "vitest";
import {
  LEAN_CACHE_BYTES,
  LEAN_SIGNATURE_BYTES,
  leanKey,
  leanMessage,
  leanRootFromBip39,
  leanSeedFromBip39,
  leanSeedFromQuantumSeed,
  leanSeedFromRoot,
  leanVerify,
  type LeanKey,
} from "../src";
import vectors from "./fixtures/leansphincs-vectors.json";

const keys = new Map<string, LeanKey>();
const keyOf = (seed: string): LeanKey => {
  let key = keys.get(seed);
  if (!key) keys.set(seed, (key = leanKey(hexToBytes(seed))));
  return key;
};

const SLOW = 120_000;

describe("reference vectors", () => {
  it.each(vectors.signing.map((v, i) => [i, v] as const))("signature %i matches byte for byte", (_, v) => {
    const key = keyOf(v.seed);
    expect(bytesToHex(key.publicKey)).toBe(v.publicKey);
    expect(bytesToHex(key.sign(hexToBytes(v.message)))).toBe(v.signature);
  }, SLOW);

  it.each(vectors.accepted.map((v) => [v.name, v] as const))("accepts %s", (_, v) => {
    expect(leanVerify(hexToBytes(v.publicKey), hexToBytes(v.message), hexToBytes(v.signature))).toBe(true);
  });

  it.each(vectors.rejected.map((v) => [v.name, v] as const))("rejects %s", (_, v) => {
    expect(leanVerify(hexToBytes(v.publicKey), hexToBytes(v.message), hexToBytes(v.signature))).toBe(false);
  });

  it.each(vectors.derivation.map((v, i) => [i, v] as const))("public key of phrase %i", (_, v) => {
    expect(bytesToHex(keyOf(v.seed).publicKey)).toBe(v.publicKey);
  }, SLOW);

  it("derives the same seeds from the key root", () => {
    const first = vectors.derivation[0]!;
    const root = leanRootFromBip39(hexToBytes(first.bip39Seed!));
    expect(bytesToHex(leanSeedFromRoot(root))).toBe(first.seed);
    expect(bytesToHex(leanSeedFromRoot(root, 1, 0))).toBe(first.account1);
    expect(bytesToHex(leanSeedFromRoot(root, 0, 1))).toBe(first.index1);
    expect(() => leanSeedFromRoot(root.subarray(1))).toThrow();
    expect(() => leanSeedFromRoot(root, 2 ** 31)).toThrow();
  });

  it("derives the documented seeds", () => {
    for (const v of vectors.derivation) if ("bip39Seed" in v && v.bip39Seed) expect(bytesToHex(leanSeedFromBip39(hexToBytes(v.bip39Seed)))).toBe(v.seed);
    const first = vectors.derivation[0]!;
    expect(bytesToHex(leanSeedFromBip39(hexToBytes(first.bip39Seed!), 1, 0))).toBe(first.account1);
    expect(bytesToHex(leanSeedFromBip39(hexToBytes(first.bip39Seed!), 0, 1))).toBe(first.index1);
  });
});

describe("key handling", () => {
  const v = vectors.signing[0]!;

  it("restores the same key from the cache", () => {
    const key = keyOf(v.seed);
    expect(key.cache.length).toBe(LEAN_CACHE_BYTES);
    const again = leanKey(hexToBytes(v.seed), { cache: key.cache });
    expect(bytesToHex(again.publicKey)).toBe(v.publicKey);
    expect(bytesToHex(again.sign(hexToBytes(v.message)))).toBe(v.signature);
  }, SLOW);

  it("shows a damaged cache as a different public key", () => {
    const cache = keyOf(v.seed).cache.slice();
    cache[0]! ^= 1;
    expect(bytesToHex(leanKey(hexToBytes(v.seed), { cache }).publicKey)).not.toBe(v.publicKey);
  }, SLOW);

  it("keeps its own copy of the seed and the cache", () => {
    const seed = hexToBytes(v.seed);
    const cache = keyOf(v.seed).cache.slice();
    const key = leanKey(seed, { cache });
    seed.fill(0);
    cache.fill(0);
    expect(bytesToHex(key.sign(hexToBytes(v.message)))).toBe(v.signature);
  }, SLOW);

  it("refuses wrong sizes", () => {
    expect(() => leanKey(new Uint8Array(31))).toThrow();
    expect(() => leanKey(new Uint8Array(32), { cache: new Uint8Array(20) })).toThrow();
    expect(() => keyOf(v.seed).sign(new Uint8Array(32))).toThrow();
    expect(() => leanSeedFromBip39(new Uint8Array(32))).toThrow();
    expect(() => leanSeedFromQuantumSeed(new Uint8Array(64))).toThrow();
    expect(() => leanSeedFromQuantumSeed(new Uint8Array(32), -1)).toThrow();
    expect(() => leanSeedFromQuantumSeed(new Uint8Array(32), 0, 2 ** 31)).toThrow();
  });

  it("separates the two derivations, accounts and indices", () => {
    const seed = new Uint8Array(32).fill(5);
    const all = [leanSeedFromQuantumSeed(seed), leanSeedFromQuantumSeed(seed, 1), leanSeedFromQuantumSeed(seed, 0, 1), leanSeedFromBip39(new Uint8Array(64).fill(5))].map(bytesToHex);
    expect(new Set(all).size).toBe(4);
  });
});

describe("verification", () => {
  const v = vectors.signing[1]!;
  const pk = hexToBytes(v.publicKey);
  const message = hexToBytes(v.message);
  const signature = hexToBytes(v.signature);

  it("refuses any changed bit of the key, the message and the signature", () => {
    for (const [name, bytes] of [["key", pk], ["message", message]] as const) {
      for (let bit = 0; bit < bytes.length * 8; bit += 7) {
        bytes[bit >> 3]! ^= 1 << (bit & 7);
        expect(leanVerify(pk, message, signature), `${name} bit ${bit}`).toBe(false);
        bytes[bit >> 3]! ^= 1 << (bit & 7);
      }
    }
    for (let i = 0; i < signature.length; i += 13) {
      signature[i]! ^= 1 << (i & 7);
      expect(leanVerify(pk, message, signature), `signature byte ${i}`).toBe(false);
      signature[i]! ^= 1 << (i & 7);
    }
    expect(leanVerify(pk, message, signature)).toBe(true);
  }, SLOW);

  it("refuses wrong sizes and wrong types without throwing", () => {
    expect(signature.length).toBe(LEAN_SIGNATURE_BYTES);
    expect(leanVerify(pk.subarray(1), message, signature)).toBe(false);
    expect(leanVerify(pk, message.subarray(1), signature)).toBe(false);
    expect(leanVerify(pk, message, signature.subarray(1))).toBe(false);
    expect(leanVerify(pk, message, new Uint8Array(LEAN_SIGNATURE_BYTES))).toBe(false);
    expect(leanVerify(null as never, message, signature)).toBe(false);
  });
});

it("builds the 40-byte message from two domain-separated hashes", () => {
  const data = new Uint8Array([1, 2, 3]);
  const out = leanMessage(data);
  expect(out.length).toBe(40);
  expect(bytesToHex(out.subarray(0, 32))).toBe(bytesToHex(keccak_256(Uint8Array.of(0, 1, 2, 3))));
  expect(bytesToHex(out.subarray(32))).toBe(bytesToHex(keccak_256(Uint8Array.of(1, 1, 2, 3)).subarray(0, 8)));
});
