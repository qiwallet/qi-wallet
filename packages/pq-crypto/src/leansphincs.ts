import { hmac } from "@noble/hashes/hmac.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { keccak_256, keccakP, shake256 } from "@noble/hashes/sha3.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * leanSPHINCS v0.1 (commit 8cc0d76), standard profile: a stateless hash-based signature. This file
 * follows the reference signer and is checked byte for byte against its published vectors. The
 * permutation and both sponges come from the hash library; nothing here defines a primitive.
 */

const N = 20;
const LAYERS = [5, 5, 20] as const;
const FORS_TREES = 17;
const FORS_HEIGHT = 10;
const CHAINS = 40;
const CHAIN_LENGTH = 16;
const DIGIT_SUM = 375;
const KEPT_HEIGHT = 10;
const KEPT_LEAVES = 1 << KEPT_HEIGHT;
const SEARCH_LIMIT = 2 ** 32;
const COUNTER_BYTES = 4;
const WOTS_BYTES = COUNTER_BYTES + CHAINS * N;
const RATE = 136;

export const LEAN_SEED_BYTES = 32;
export const LEAN_PUBLIC_KEY_BYTES = 2 * N;
export const LEAN_MESSAGE_BYTES = 40;
export const LEAN_SIGNATURE_BYTES = N + FORS_TREES * (FORS_HEIGHT + 1) * N + LAYERS.reduce((sum, h) => sum + WOTS_BYTES + h * N, 0);
/** Size of the public leaf cache that makes a later start fast. */
export const LEAN_CACHE_BYTES = KEPT_LEAVES * N;
/** Signing requests one key may serve. The scheme's bound counts repeated and failed requests too. */
export const LEAN_SIGNING_LIMIT = 130_687;

const TAG = utf8ToBytes("leanSPHINCS");
const CONTEXT = utf8ToBytes("leanSPHINCS:160-v1");
const FRAME = concatBytes(Uint8Array.of(0, CONTEXT.length), CONTEXT);

const TYPE = { CHAIN: 0, WOTS_PK: 1, TREE: 2, FORS_TREE: 3, FORS_ROOTS: 4, WOTS_PRF: 5, FORS_PRF: 6, ENCODING: 7, SURROGATE: 8, KEYS: 9 } as const;

const ADDRESS_BYTES = 22;
const HEAD = N + ADDRESS_BYTES;

/** layer (1 byte), tree (8), type (1), key pair (4), word 2 (4), word 3 (4), big-endian. Trees stay below 2^25 here. */
function writeAddress(out: Uint8Array, at: number, layer: number, tree: number, type: number, keypair = 0, word2 = 0, word3 = 0): void {
  out.fill(0, at, at + ADDRESS_BYTES);
  out[at] = layer;
  writeU32(out, at + 5, tree);
  out[at + 9] = type;
  writeU32(out, at + 10, keypair);
  writeU32(out, at + 14, word2);
  writeU32(out, at + 18, word3);
}

function writeU32(out: Uint8Array, at: number, value: number): void {
  out[at] = value >>> 24;
  out[at + 1] = value >>> 16;
  out[at + 2] = value >>> 8;
  out[at + 3] = value;
}

const readU32 = (b: Uint8Array, at: number): number => ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;

const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Keccak-256 of inputs under one block without allocating: key creation runs over 600,000 of them. */
class Short {
  private readonly state = new Uint32Array(50);
  private readonly bytes = new Uint8Array(this.state.buffer);

  /** Hashes `input[0..length)` and writes the first `size` bytes of the digest to `out` at `at`. */
  hash(input: Uint8Array, length: number, out: Uint8Array, at: number, size = N): void {
    if (length >= RATE || !littleEndian) {
      out.set(keccak_256(input.subarray(0, length)).subarray(0, size), at);
      return;
    }
    const { state, bytes } = this;
    state.fill(0);
    for (let i = 0; i < length; i++) bytes[i] = input[i]!;
    bytes[length] = 0x01;
    bytes[RATE - 1]! |= 0x80;
    keccakP(state);
    for (let i = 0; i < size; i++) out[at + i] = bytes[i]!;
  }
}

/** The hashes of one public seed P, with their scratch memory. */
class Tweaked {
  private readonly short = new Short();
  private readonly buf = new Uint8Array(HEAD + 2 * N);
  private readonly wide = new Uint8Array(HEAD + CHAINS * N);

  constructor(private readonly p: Uint8Array) {
    this.buf.set(p, 0);
    this.wide.set(p, 0);
  }

  /** Runs one chain in place from position `start` to `end`. */
  chain(layer: number, tree: number, leaf: number, index: number, value: Uint8Array, at: number, start: number, end: number): void {
    const { buf } = this;
    writeAddress(buf, N, layer, tree, TYPE.CHAIN, leaf, index, start);
    for (let i = 0; i < N; i++) buf[HEAD + i] = value[at + i]!;
    for (let j = start; j < end; j++) {
      buf[HEAD - 1] = j;
      this.short.hash(buf, HEAD + N, buf, HEAD);
    }
    for (let i = 0; i < N; i++) value[at + i] = buf[HEAD + i]!;
  }

  node(layer: number, tree: number, type: number, keypair: number, height: number, index: number, left: Uint8Array, leftAt: number, right: Uint8Array, rightAt: number, out: Uint8Array, at: number): void {
    const { buf } = this;
    writeAddress(buf, N, layer, tree, type, keypair, height, index);
    for (let i = 0; i < N; i++) buf[HEAD + i] = left[leftAt + i]!;
    for (let i = 0; i < N; i++) buf[HEAD + N + i] = right[rightAt + i]!;
    this.short.hash(buf, HEAD + 2 * N, out, at);
  }

  forsLeaf(tree: number, leaf: number, index: number, secret: Uint8Array, at: number, out: Uint8Array, outAt: number): void {
    const { buf } = this;
    writeAddress(buf, N, 0, tree, TYPE.FORS_TREE, leaf, 0, index);
    for (let i = 0; i < N; i++) buf[HEAD + i] = secret[at + i]!;
    this.short.hash(buf, HEAD + N, out, outAt);
  }

  /** Compresses chain ends or FORS roots. */
  compress(layer: number, tree: number, type: number, keypair: number, values: Uint8Array, out: Uint8Array, at: number): void {
    const { wide } = this;
    writeAddress(wide, N, layer, tree, type, keypair);
    wide.set(values, HEAD);
    out.set(keccak_256(wide.subarray(0, HEAD + values.length)).subarray(0, N), at);
  }

  /** Writes the 40 digits that a one-time key signs and returns their sum. */
  digits(layer: number, tree: number, leaf: number, message: Uint8Array, counter: number, digits: Uint8Array): number {
    const { buf } = this;
    writeAddress(buf, N, layer, tree, TYPE.ENCODING, leaf);
    buf.set(message, HEAD);
    writeU32(buf, HEAD + N, counter);
    const code = this.code;
    this.short.hash(buf, HEAD + N + COUNTER_BYTES, code, 0, CHAINS / 2);
    let sum = 0;
    for (let i = 0; i < CHAINS / 2; i++) {
      const high = code[i]! >> 4;
      const low = code[i]! & 15;
      digits[2 * i] = high;
      digits[2 * i + 1] = low;
      sum += high + low;
    }
    return sum;
  }

  private readonly code = new Uint8Array(CHAINS / 2);

  secrets(seed: Uint8Array, count: number, layer: number, tree: number, type: number, keypair = 0, word2 = 0, word3 = 0): Uint8Array {
    const input = new Uint8Array(HEAD + LEAN_SEED_BYTES);
    input.set(this.p, 0);
    writeAddress(input, N, layer, tree, type, keypair, word2, word3);
    input.set(seed, HEAD);
    const out = shake256(input, { dkLen: count * N });
    input.fill(0);
    return out;
  }
}

/** Every level of a tree, leaves first, from 2^height leaves of N bytes. */
function merkle(leaves: Uint8Array, height: number, node: (z: number, i: number, below: Uint8Array, out: Uint8Array) => void): Uint8Array[] {
  const levels = [leaves];
  for (let z = 1; z <= height; z++) {
    const below = levels[z - 1]!;
    const level = new Uint8Array(below.length / 2);
    for (let i = 0; i < level.length / N; i++) node(z, i, below, level);
    levels.push(level);
  }
  return levels;
}

function treeLevels(h: Tweaked, layer: number, tree: number, leaves: Uint8Array, height: number): Uint8Array[] {
  return merkle(leaves, height, (z, i, below, out) => h.node(layer, tree, TYPE.TREE, 0, z, i, below, 2 * i * N, below, (2 * i + 1) * N, out, i * N));
}

/** The root from a leaf and its siblings. */
function climb(h: Tweaked, value: Uint8Array, index: number, path: Uint8Array, height: number, layer: number, tree: number, type: number, keypair: number, offset: (z: number) => number): Uint8Array {
  let current = value;
  for (let z = 1; z <= height; z++) {
    const next = new Uint8Array(N);
    const at = (z - 1) * N;
    const position = offset(z) + Math.floor(index / 2 ** z);
    if (((index >>> (z - 1)) & 1) === 0) h.node(layer, tree, type, keypair, z, position, current, 0, path, at, next, 0);
    else h.node(layer, tree, type, keypair, z, position, path, at, current, 0, next, 0);
    current = next;
  }
  return current;
}

function wotsPublicKey(h: Tweaked, seed: Uint8Array, layer: number, tree: number, leaf: number, out: Uint8Array, at: number): void {
  const values = h.secrets(seed, CHAINS, layer, tree, TYPE.WOTS_PRF, leaf);
  for (let i = 0; i < CHAINS; i++) h.chain(layer, tree, leaf, i, values, i * N, 0, CHAIN_LENGTH - 1);
  h.compress(layer, tree, TYPE.WOTS_PK, leaf, values, out, at);
}

function wotsSign(h: Tweaked, seed: Uint8Array, layer: number, tree: number, leaf: number, message: Uint8Array, out: Uint8Array, at: number): void {
  const digits = new Uint8Array(CHAINS);
  let counter = 0;
  while (h.digits(layer, tree, leaf, message, counter, digits) !== DIGIT_SUM) {
    if (++counter >= SEARCH_LIMIT) throw new Error("signing search exhausted");
  }
  const values = h.secrets(seed, CHAINS, layer, tree, TYPE.WOTS_PRF, leaf);
  for (let i = 0; i < CHAINS; i++) h.chain(layer, tree, leaf, i, values, i * N, 0, digits[i]!);
  writeU32(out, at, counter);
  out.set(values, at + COUNTER_BYTES);
}

function wotsRecover(h: Tweaked, layer: number, tree: number, leaf: number, message: Uint8Array, signature: Uint8Array): Uint8Array | null {
  const digits = new Uint8Array(CHAINS);
  if (h.digits(layer, tree, leaf, message, readU32(signature, 0), digits) !== DIGIT_SUM) return null;
  const values = signature.slice(COUNTER_BYTES, WOTS_BYTES);
  for (let i = 0; i < CHAINS; i++) h.chain(layer, tree, leaf, i, values, i * N, digits[i]!, CHAIN_LENGTH - 1);
  const out = new Uint8Array(N);
  h.compress(layer, tree, TYPE.WOTS_PK, leaf, values, out, 0);
  return out;
}

const forsOffset = (c: number) => (z: number): number => c << (FORS_HEIGHT - z);

type Selection = { index: number; fors: number[] };

/** The hypertree leaf and the FORS secrets that a message selects. */
function select(h: Short, digest: Uint8Array, input: Uint8Array): Selection {
  h.hash(input, input.length, digest, 0, 32);
  const fors: number[] = [];
  for (let c = 0; c < FORS_TREES; c++) {
    // 176 bits hold 17 indices of 10 bits, most significant first.
    const bit = c * FORS_HEIGHT;
    const at = bit >> 3;
    const window = ((digest[at]! << 16) | (digest[at + 1]! << 8) | digest[at + 2]!) >>> 0;
    fors.push((window >>> (24 - FORS_HEIGHT - (bit & 7))) & ((1 << FORS_HEIGHT) - 1));
  }
  const high = readU32(digest, 22) & 0x1ff_ffff;
  return { index: high * 32 + (digest[26]! & 31), fors };
}

function position(index: number, layer: number): { tree: number; leaf: number } {
  const below = LAYERS.slice(0, layer).reduce((a, b) => a + b, 0);
  const at = Math.floor(index / 2 ** below);
  const size = 2 ** LAYERS[layer]!;
  return { tree: Math.floor(at / size), leaf: at % size };
}

const digestInput = (randomizer: Uint8Array, publicKey: Uint8Array, message: Uint8Array): Uint8Array => concatBytes(randomizer, publicKey, FRAME, message);

function increment(value: Uint8Array): void {
  for (let i = N - 1; i >= 0; i--) {
    value[i] = (value[i]! + 1) & 0xff;
    if (value[i] !== 0) return;
  }
}

export interface LeanKey {
  /** P || root, 40 bytes. */
  readonly publicKey: Uint8Array;
  /** The public leaves of the kept subtree. Storing them makes the next start fast; they hold no secret. */
  readonly cache: Uint8Array;
  /**
   * Signs 40 bytes and checks the signature before returning it. Deterministic. The caller counts
   * every call against LEAN_SIGNING_LIMIT.
   */
  sign(message: Uint8Array): Uint8Array;
}

export type LeanKeyOptions = {
  /** The `cache` of an earlier run. With a wrong one the public key differs, so compare it with the known key. */
  cache?: Uint8Array;
  onProgress?: (done: number, total: number) => void;
};

/** The key of a 32-byte seed. Without a cache this takes seconds: run it in a worker. */
export function leanKey(seed: Uint8Array, options: LeanKeyOptions = {}): LeanKey {
  if (!(seed instanceof Uint8Array) || seed.length !== LEAN_SEED_BYTES) throw new Error("seed must be 32 bytes");
  if (options.cache && options.cache.length !== LEAN_CACHE_BYTES) throw new Error("the key cache has the wrong size");
  const own = seed.slice();

  const address = new Uint8Array(ADDRESS_BYTES);
  writeAddress(address, 0, 0, 0, TYPE.KEYS);
  const derived = shake256(concatBytes(TAG, new Uint8Array(N - 12), Uint8Array.of(KEPT_HEIGHT), address, own), { dkLen: N + 32 });
  const p = derived.slice(0, N);
  const prf = derived.slice(N);
  const h = new Tweaked(p);

  const leaves = options.cache?.slice() ?? new Uint8Array(LEAN_CACHE_BYTES);
  if (!options.cache) {
    for (let leaf = 0; leaf < KEPT_LEAVES; leaf++) {
      wotsPublicKey(h, own, 2, 0, leaf, leaves, leaf * N);
      if (options.onProgress && (leaf & 15) === 15) options.onProgress(leaf + 1, KEPT_LEAVES);
    }
  }
  const kept = treeLevels(h, 2, 0, leaves, KEPT_HEIGHT);
  const top = LAYERS[2];
  const surrogates = h.secrets(own, top - KEPT_HEIGHT, 2, 0, TYPE.SURROGATE);
  let root = kept[KEPT_HEIGHT]!;
  for (let z = KEPT_HEIGHT + 1; z <= top; z++) {
    const next = new Uint8Array(N);
    h.node(2, 0, TYPE.TREE, 0, z, 0, root, 0, surrogates, (z - KEPT_HEIGHT - 1) * N, next, 0);
    root = next;
  }
  const publicKey = concatBytes(p, root);

  const sign = (message: Uint8Array): Uint8Array => {
    if (!(message instanceof Uint8Array) || message.length !== LEAN_MESSAGE_BYTES) throw new Error("message must be 40 bytes");
    const randomizer = keccak_256(concatBytes(prf, p, FRAME, message)).slice(0, N);
    const short = new Short();
    const digest = new Uint8Array(32);
    const input = digestInput(randomizer, publicKey, message);
    let chosen = select(short, digest, input);
    for (let tries = 1; position(chosen.index, 2).leaf >= KEPT_LEAVES; tries++) {
      if (tries >= SEARCH_LIMIT) throw new Error("signing search exhausted");
      increment(randomizer);
      input.set(randomizer, 0);
      chosen = select(short, digest, input);
    }

    const out = new Uint8Array(LEAN_SIGNATURE_BYTES);
    out.set(randomizer, 0);
    let at = N;

    const bottom = position(chosen.index, 0);
    const roots = new Uint8Array(FORS_TREES * N);
    chosen.fors.forEach((secretIndex, c) => {
      const base = c << FORS_HEIGHT;
      const secrets = h.secrets(own, 1 << FORS_HEIGHT, 0, bottom.tree, TYPE.FORS_PRF, bottom.leaf, 0, base);
      const forsLeaves = new Uint8Array(secrets.length);
      for (let j = 0; j < 1 << FORS_HEIGHT; j++) h.forsLeaf(bottom.tree, bottom.leaf, base + j, secrets, j * N, forsLeaves, j * N);
      const offset = forsOffset(c);
      const levels = merkle(forsLeaves, FORS_HEIGHT, (z, i, below, level) =>
        h.node(0, bottom.tree, TYPE.FORS_TREE, bottom.leaf, z, offset(z) + i, below, 2 * i * N, below, (2 * i + 1) * N, level, i * N),
      );
      roots.set(levels[FORS_HEIGHT]!, c * N);
      out.set(secrets.subarray(secretIndex * N, (secretIndex + 1) * N), at);
      at += N;
      for (let z = 0; z < FORS_HEIGHT; z++, at += N) {
        const sibling = (secretIndex >> z) ^ 1;
        out.set(levels[z]!.subarray(sibling * N, (sibling + 1) * N), at);
      }
      secrets.fill(0);
    });
    let signed: Uint8Array = new Uint8Array(N);
    h.compress(0, bottom.tree, TYPE.FORS_ROOTS, bottom.leaf, roots, signed, 0);

    LAYERS.forEach((height, layer) => {
      const { tree, leaf } = position(chosen.index, layer);
      wotsSign(h, own, layer, tree, leaf, signed, out, at);
      at += WOTS_BYTES;
      let levels = kept;
      if (layer < 2) {
        const lower = new Uint8Array(2 ** height * N);
        for (let j = 0; j < 2 ** height; j++) wotsPublicKey(h, own, layer, tree, j, lower, j * N);
        levels = treeLevels(h, layer, tree, lower, height);
        signed = levels[height]!;
      }
      const stored = layer < 2 ? height : KEPT_HEIGHT;
      for (let z = 0; z < stored; z++, at += N) {
        const sibling = (leaf >> z) ^ 1;
        out.set(levels[z]!.subarray(sibling * N, (sibling + 1) * N), at);
      }
    });
    out.set(surrogates, at);

    if (!leanVerify(publicKey, message, out)) throw new Error("the new signature failed its own check");
    return out;
  };

  return { publicKey, cache: leaves.slice(), sign };
}

/** Checks a signature the way the on-chain verifier does. Never throws. */
export function leanVerify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== LEAN_PUBLIC_KEY_BYTES) return false;
  if (!(message instanceof Uint8Array) || message.length !== LEAN_MESSAGE_BYTES) return false;
  if (!(signature instanceof Uint8Array) || signature.length !== LEAN_SIGNATURE_BYTES) return false;
  const h = new Tweaked(publicKey.subarray(0, N));
  const { index, fors } = select(new Short(), new Uint8Array(32), digestInput(signature.subarray(0, N), publicKey, message));

  let at = N;
  const bottom = position(index, 0);
  const roots = new Uint8Array(FORS_TREES * N);
  fors.forEach((secretIndex, c) => {
    const leaf = new Uint8Array(N);
    h.forsLeaf(bottom.tree, bottom.leaf, (c << FORS_HEIGHT) + secretIndex, signature, at, leaf, 0);
    const path = signature.subarray(at + N, at + (FORS_HEIGHT + 1) * N);
    roots.set(climb(h, leaf, secretIndex, path, FORS_HEIGHT, 0, bottom.tree, TYPE.FORS_TREE, bottom.leaf, forsOffset(c)), c * N);
    at += (FORS_HEIGHT + 1) * N;
  });
  let current: Uint8Array = new Uint8Array(N);
  h.compress(0, bottom.tree, TYPE.FORS_ROOTS, bottom.leaf, roots, current, 0);

  for (let layer = 0; layer < LAYERS.length; layer++) {
    const height = LAYERS[layer]!;
    const { tree, leaf } = position(index, layer);
    const recovered = wotsRecover(h, layer, tree, leaf, current, signature.subarray(at, at + WOTS_BYTES));
    if (!recovered) return false;
    at += WOTS_BYTES;
    current = climb(h, recovered, leaf, signature.subarray(at, at + height * N), height, layer, tree, TYPE.TREE, 0, () => 0);
    at += height * N;
  }
  return current.every((byte, i) => byte === publicKey[N + i]);
}

const HARDENED = 0x8000_0000;
const PURPOSE = 44;
/** CRC-32 of "leanSPHINCS", the scheme's level in the derivation path. */
const SCHEME = 1_272_979_177;

/** Hardened children only, so a node reveals nothing about the levels above it. Returns a new node; the input is kept. */
function descend(from: Uint8Array, levels: readonly number[]): Uint8Array {
  let node = from.slice();
  for (const level of levels) {
    if (!Number.isInteger(level) || level < 0 || level >= HARDENED) throw new Error("account and index must be below 2^31");
    const data = new Uint8Array(37);
    data.set(node.subarray(0, 32), 1);
    writeU32(data, 33, HARDENED + level);
    const next = hmac(sha512, node.subarray(32), data);
    node.fill(0);
    data.fill(0);
    node = next;
  }
  return node;
}

function rootOf(label: string, secret: Uint8Array): Uint8Array {
  const master = hmac(sha512, utf8ToBytes(label), secret);
  const root = descend(master, [PURPOSE, SCHEME]);
  master.fill(0);
  return root;
}

function seedOf(root: Uint8Array, account: number, index: number): Uint8Array {
  const node = descend(root, [account, 0, index]);
  const seed = node.slice(0, 32);
  node.fill(0);
  return seed;
}

function deriveSeed(label: string, secret: Uint8Array, account: number, index: number): Uint8Array {
  const root = rootOf(label, secret);
  const seed = seedOf(root, account, index);
  root.fill(0);
  return seed;
}

/** Size of the node every key of a phrase descends from. */
export const LEAN_ROOT_BYTES = 64;

/**
 * The node m/44'/1272979177' of a 24-word phrase. A device keeps this instead of the phrase: it gives
 * every Quantum Key and nothing about the phrase or the account keys.
 */
export function leanRootFromBip39(bip39Seed: Uint8Array): Uint8Array {
  if (!(bip39Seed instanceof Uint8Array) || bip39Seed.length !== 64) throw new Error("the BIP-39 seed must be 64 bytes");
  return rootOf("leanSPHINCS seed", bip39Seed);
}

/** The key seed at account and index below a root, equal to `leanSeedFromBip39` for the same phrase. */
export function leanSeedFromRoot(root: Uint8Array, account = 0, index = 0): Uint8Array {
  if (!(root instanceof Uint8Array) || root.length !== LEAN_ROOT_BYTES) throw new Error("the key root must be 64 bytes");
  return seedOf(root, account, index);
}

/** The scheme's own derivation, from the 64-byte BIP-39 seed of a 24-word phrase. `@qi/keyring` enforces the word count. */
export function leanSeedFromBip39(bip39Seed: Uint8Array, account = 0, index = 0): Uint8Array {
  if (!(bip39Seed instanceof Uint8Array) || bip39Seed.length !== 64) throw new Error("the BIP-39 seed must be 64 bytes");
  return deriveSeed("leanSPHINCS seed", bip39Seed, account, index);
}

/** For wallets without a 24-word phrase: the same tree under a label of its own, from the device's random 32-byte Quantum seed. */
export function leanSeedFromQuantumSeed(quantumSeed: Uint8Array, account = 0, index = 0): Uint8Array {
  if (!(quantumSeed instanceof Uint8Array) || quantumSeed.length !== 32) throw new Error("the Quantum seed must be 32 bytes");
  return deriveSeed("Qi Quantum Key seed", quantumSeed, account, index);
}

/** The 40 bytes signed for arbitrary data: keccak256(0x00 || data), then 8 bytes of keccak256(0x01 || data). */
export function leanMessage(data: Uint8Array): Uint8Array {
  return concatBytes(keccak_256(concatBytes(Uint8Array.of(0), data)), keccak_256(concatBytes(Uint8Array.of(1), data)).subarray(0, 8));
}
