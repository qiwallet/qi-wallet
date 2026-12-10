import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

export type Hex = `0x${string}`;

/** One revealed secret and one public hash per message bit, most significant bit first. */
export type LamportSignature = { revealed: Hex[]; others: Hex[] };

export interface LamportKey {
  keyIndex: number;
  commitment: Hex;
  /** Signs one message hash. A second, different hash throws: the key is one-time. */
  sign(messageHash: Hex): LamportSignature;
}

export const VAULT_ACTION = { TRANSFER_TO_VAULT: 1, WITHDRAW: 2, CANCEL_EXIT: 3, ROTATE: 4 } as const;

export type VaultMessage = {
  chainId: number;
  vault: Hex;
  owner: Hex;
  nonce: bigint;
  action: 1 | 2 | 3 | 4;
  to: Hex;
  amount: bigint;
  nextCommitment: Hex;
  expiry: bigint;
};

/** keccak256("QI_QUANTUM_VAULT_V1"), the first word of every vault message. */
export const VAULT_MESSAGE_TAG: Hex = toHex(keccak_256(utf8ToBytes("QI_QUANTUM_VAULT_V1")));

const BITS = 256;
const WORD = 32;
const SEED_BYTES = 32;
const MAX_KEY_INDEX = 0xffff_ffff;
const UINT64_MAX = (1n << 64n) - 1n;
const UINT256_MAX = (1n << 256n) - 1n;
const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO_WORD: Hex = `0x${"0".repeat(64)}`;
const ZERO_ADDRESS = `0x${"0".repeat(40)}`;

function toHex(bytes: Uint8Array): Hex {
  return `0x${bytesToHex(bytes)}`;
}

function word32(value: unknown, what: string): Uint8Array {
  if (typeof value !== "string" || !HEX32.test(value)) throw new Error(`${what} must be 32 bytes of hex`);
  return hexToBytes(value.slice(2));
}

function uintWord(value: unknown, max: bigint, what: string): Uint8Array {
  if (typeof value !== "bigint" || value < 0n || value > max) throw new Error(`${what} is out of range`);
  return hexToBytes(value.toString(16).padStart(64, "0"));
}

function addressWord(value: unknown, what: string): Uint8Array {
  if (typeof value !== "string" || !ADDRESS.test(value)) throw new Error(`${what} must be a 20-byte address`);
  const out = new Uint8Array(WORD);
  out.set(hexToBytes(value.slice(2)), WORD - 20);
  return out;
}

/** sk[i][b] = keccak256(abi.encodePacked(bytes32 seed, uint32 keyIndex, uint16 i, uint8 b)). */
function secret(seed: Uint8Array, keyIndex: number, i: number, b: number): Uint8Array {
  const input = new Uint8Array(SEED_BYTES + 4 + 2 + 1);
  input.set(seed, 0);
  const view = new DataView(input.buffer);
  view.setUint32(SEED_BYTES, keyIndex);
  view.setUint16(SEED_BYTES + 4, i);
  input[SEED_BYTES + 6] = b;
  return keccak_256(input);
}

/** Bit i of the digest counted from the most significant bit, as `(uint256(m) >> (255 - i)) & 1`. */
function bitAt(digest: Uint8Array, i: number): 0 | 1 {
  return ((digest[i >> 3]! >> (7 - (i & 7))) & 1) as 0 | 1;
}

/** 32 random bytes from WebCrypto. One seed per vault: keys from a shared seed would repeat. */
export function newVaultSeed(): Uint8Array {
  const c = globalThis.crypto;
  if (!c?.getRandomValues) throw new Error("WebCrypto is not available");
  return c.getRandomValues(new Uint8Array(SEED_BYTES));
}

/**
 * The one-time key `keyIndex` derived from `seed`. Key 0 is the vault's first commitment; each
 * spend signs with key n and commits key n + 1. The one-signature guard covers this object only,
 * so the wallet must also record which key indices have signed.
 */
export function lamportKey(seed: Uint8Array, keyIndex: number): LamportKey {
  if (!(seed instanceof Uint8Array) || seed.length !== SEED_BYTES) throw new Error("seed must be 32 bytes");
  if (!Number.isInteger(keyIndex) || keyIndex < 0 || keyIndex > MAX_KEY_INDEX) throw new Error("keyIndex must be a uint32");
  const ownSeed = seed.slice();
  const publicKey = new Uint8Array(BITS * 2 * WORD);
  for (let i = 0; i < BITS; i++) {
    for (let b = 0; b < 2; b++) {
      const sk = secret(ownSeed, keyIndex, i, b);
      publicKey.set(keccak_256(sk), (2 * i + b) * WORD);
      sk.fill(0);
    }
  }
  const commitment = toHex(keccak_256(publicKey));
  let signedHash: Hex | undefined;

  return {
    keyIndex,
    commitment,
    sign(messageHash: Hex): LamportSignature {
      const digest = word32(messageHash, "messageHash");
      const normalized = toHex(digest);
      if (signedHash !== undefined && signedHash !== normalized) throw new Error("this one-time key already signed a different message");
      signedHash = normalized;
      const revealed: Hex[] = [];
      const others: Hex[] = [];
      for (let i = 0; i < BITS; i++) {
        const bit = bitAt(digest, i);
        revealed.push(toHex(secret(ownSeed, keyIndex, i, bit)));
        const other = (2 * i + 1 - bit) * WORD;
        others.push(toHex(publicKey.subarray(other, other + WORD)));
      }
      return { revealed, others };
    },
  };
}

/** Rebuilds the 512 public hashes from the signature and compares their hash with the commitment. Never throws. */
export function lamportVerify(commitment: Hex, messageHash: Hex, sig: LamportSignature): boolean {
  if (typeof commitment !== "string" || !HEX32.test(commitment)) return false;
  if (typeof messageHash !== "string" || !HEX32.test(messageHash)) return false;
  if (typeof sig !== "object" || sig === null || !Array.isArray(sig.revealed) || !Array.isArray(sig.others)) return false;
  if (sig.revealed.length !== BITS || sig.others.length !== BITS) return false;
  const digest = hexToBytes(messageHash.slice(2));
  const publicKey = new Uint8Array(BITS * 2 * WORD);
  for (let i = 0; i < BITS; i++) {
    const shown: unknown = sig.revealed[i];
    const other: unknown = sig.others[i];
    if (typeof shown !== "string" || !HEX32.test(shown) || typeof other !== "string" || !HEX32.test(other)) return false;
    const bit = bitAt(digest, i);
    publicKey.set(keccak_256(hexToBytes(shown.slice(2))), (2 * i + bit) * WORD);
    publicKey.set(hexToBytes(other.slice(2)), (2 * i + 1 - bit) * WORD);
  }
  return toHex(keccak_256(publicKey)) === commitment.toLowerCase();
}

/**
 * keccak256(abi.encode(tag, uint256 chainId, address vault, address owner, uint256 nonce, uint8 action,
 * address to, uint256 amount, bytes32 nextCommitment, uint64 expiry)).
 * Requests the contract would refuse throw here instead, because a request that reverts on chain
 * publishes its one-time signature. A withdrawal to the vault itself throws too: the vault refuses
 * plain ETH, so the spend would only consume the key.
 */
export function vaultMessageHash(p: VaultMessage): Hex {
  if (!Number.isSafeInteger(p.chainId) || p.chainId <= 0) throw new Error("chainId must be a positive safe integer");
  if (p.action !== 1 && p.action !== 2 && p.action !== 3 && p.action !== 4) throw new Error("unknown vault action");
  const next = word32(p.nextCommitment, "nextCommitment");
  if (toHex(next) === ZERO_WORD) throw new Error("nextCommitment must be non-zero");
  const to = typeof p.to === "string" ? p.to.toLowerCase() : "";
  const toIsZero = to === ZERO_ADDRESS;
  if (p.action === VAULT_ACTION.CANCEL_EXIT || p.action === VAULT_ACTION.ROTATE) {
    if (!toIsZero || p.amount !== 0n) throw new Error("CANCEL_EXIT and ROTATE need a zero recipient and amount");
  } else if (toIsZero || p.amount === 0n) {
    throw new Error("transfers and withdrawals need a recipient and a non-zero amount");
  } else if (p.action === VAULT_ACTION.WITHDRAW && typeof p.vault === "string" && to === p.vault.toLowerCase()) {
    throw new Error("a withdrawal cannot pay the vault itself");
  }
  return toHex(
    keccak_256(
      concatBytes(
        hexToBytes(VAULT_MESSAGE_TAG.slice(2)),
        uintWord(BigInt(p.chainId), UINT256_MAX, "chainId"),
        addressWord(p.vault, "vault"),
        addressWord(p.owner, "owner"),
        uintWord(p.nonce, UINT256_MAX, "nonce"),
        uintWord(BigInt(p.action), 0xffn, "action"),
        addressWord(p.to, "to"),
        uintWord(p.amount, UINT256_MAX, "amount"),
        next,
        uintWord(p.expiry, UINT64_MAX, "expiry"),
      ),
    ),
  );
}
