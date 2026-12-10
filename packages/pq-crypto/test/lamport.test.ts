import { describe, expect, it } from "vitest";
import { bytesToHex, encodeAbiParameters, encodePacked, hexToBytes, keccak256, stringToBytes, type Hex as ViemHex } from "viem";
import {
  lamportKey,
  lamportVerify,
  newVaultSeed,
  vaultMessageHash,
  VAULT_ACTION,
  VAULT_MESSAGE_TAG,
  type Hex,
  type LamportSignature,
  type VaultMessage,
} from "../src";
import fixture from "./fixtures/lamport-vectors.json";

const SEED = new Uint8Array(32).map((_, i) => i);
const ZERO_ADDRESS: Hex = "0x0000000000000000000000000000000000000000";

const BASE_MESSAGE: VaultMessage = {
  chainId: 46630,
  vault: "0x1000000000000000000000000000000000004663",
  owner: "0x2000000000000000000000000000000000000001",
  nonce: 0n,
  action: VAULT_ACTION.WITHDRAW,
  to: "0x3000000000000000000000000000000000000003",
  amount: 10n ** 16n,
  nextCommitment: lamportKey(SEED, 1).commitment,
  expiry: 1_800_003_600n,
};

function hashOf(label: string): Hex {
  return keccak256(stringToBytes(label));
}

/** Independent commitment computed with viem's ABI packing, not with the code under test. */
function referenceCommitment(seed: Uint8Array, keyIndex: number): Hex {
  const seedHex = bytesToHex(seed);
  const parts: ViemHex[] = [];
  for (let i = 0; i < 256; i++) {
    for (let b = 0; b < 2; b++) {
      parts.push(keccak256(keccak256(encodePacked(["bytes32", "uint32", "uint16", "uint8"], [seedHex, keyIndex, i, b]))));
    }
  }
  return keccak256(encodePacked(parts.map(() => "bytes32" as const), parts));
}

/** Independent message hash computed with viem's ABI encoder. */
function referenceMessageHash(p: VaultMessage): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
        { type: "uint8" },
        { type: "address" },
        { type: "uint256" },
        { type: "bytes32" },
        { type: "uint64" },
      ],
      [hashOf("QI_QUANTUM_VAULT_V1"), BigInt(p.chainId), p.vault, p.owner, p.nonce, p.action, p.to, p.amount, p.nextCommitment, p.expiry],
    ),
  );
}

function flipHexBit(value: Hex, bit: number): Hex {
  const n = BigInt(value) ^ (1n << BigInt(255 - bit));
  return `0x${n.toString(16).padStart(64, "0")}`;
}

describe("Lamport one-time keys", () => {
  it("derives the documented commitment, matching an independent computation", () => {
    const key = lamportKey(SEED, 0);
    expect(key.keyIndex).toBe(0);
    expect(key.commitment).toBe(referenceCommitment(SEED, 0));
    expect(key.commitment).toBe("0x2c372551f8836ed1ab25c494852430f61dab07b0d4aeb9d15ac766fd3f5cebd2");
    expect(lamportKey(SEED, 7).commitment).toBe(referenceCommitment(SEED, 7));
    expect(lamportKey(SEED, 1).commitment).not.toBe(key.commitment);
  });

  it("signs and verifies round trips for random seeds and messages", () => {
    for (let n = 0; n < 4; n++) {
      const seed = newVaultSeed();
      const key = lamportKey(seed, n);
      const message = keccak256(seed);
      const sig = key.sign(message);
      expect(sig.revealed).toHaveLength(256);
      expect(sig.others).toHaveLength(256);
      expect(lamportVerify(key.commitment, message, sig)).toBe(true);
      expect(lamportVerify(key.commitment.toUpperCase().replace("0X", "0x") as Hex, message, sig)).toBe(true);
    }
  });

  it("rejects a flipped message bit, tampered halves, swapped halves and the wrong commitment", () => {
    const key = lamportKey(SEED, 0);
    const message = hashOf("message");
    const sig = key.sign(message);
    for (const bit of [0, 1, 128, 255]) expect(lamportVerify(key.commitment, flipHexBit(message, bit), sig)).toBe(false);

    const tamperedRevealed: LamportSignature = { revealed: [...sig.revealed], others: sig.others };
    tamperedRevealed.revealed[10] = hashOf("guess");
    expect(lamportVerify(key.commitment, message, tamperedRevealed)).toBe(false);

    const tamperedOthers: LamportSignature = { revealed: sig.revealed, others: [...sig.others] };
    tamperedOthers.others[255] = flipHexBit(sig.others[255]!, 255);
    expect(lamportVerify(key.commitment, message, tamperedOthers)).toBe(false);

    const swapped: LamportSignature = { revealed: [...sig.revealed], others: [...sig.others] };
    swapped.revealed[3] = sig.others[3]!;
    swapped.others[3] = sig.revealed[3]!;
    expect(lamportVerify(key.commitment, message, swapped)).toBe(false);

    expect(lamportVerify(lamportKey(SEED, 1).commitment, message, sig)).toBe(false);
    expect(lamportVerify(lamportKey(newVaultSeed(), 0).commitment, message, sig)).toBe(false);
  });

  it("returns false for malformed input instead of throwing", () => {
    const key = lamportKey(SEED, 0);
    const message = hashOf("message");
    const sig = key.sign(message);
    const bad: unknown[] = [
      null,
      {},
      { revealed: sig.revealed.slice(1), others: sig.others },
      { revealed: sig.revealed, others: [...sig.others, sig.others[0]] },
      { revealed: sig.revealed.map((v, i) => (i === 5 ? v.slice(0, 40) : v)), others: sig.others },
      { revealed: sig.revealed, others: sig.others.map((v, i) => (i === 9 ? 42 : v)) },
    ];
    for (const s of bad) expect(lamportVerify(key.commitment, message, s as LamportSignature)).toBe(false);
    expect(lamportVerify("0x1234" as Hex, message, sig)).toBe(false);
    expect(lamportVerify(key.commitment, "0xzz" as Hex, sig)).toBe(false);
  });

  it("is one-time: the same hash signs again identically, a different hash throws", () => {
    const key = lamportKey(SEED, 3);
    const first = key.sign(hashOf("one"));
    expect(key.sign(hashOf("one"))).toEqual(first);
    expect(key.sign(hashOf("one").toUpperCase().replace("0X", "0x") as Hex)).toEqual(first);
    expect(() => key.sign(hashOf("two"))).toThrow(/already signed/);
  });

  it("validates the seed, the key index and the message hash", () => {
    expect(() => lamportKey(new Uint8Array(31), 0)).toThrow(/32 bytes/);
    expect(() => lamportKey(new Uint8Array(33), 0)).toThrow(/32 bytes/);
    expect(() => lamportKey(SEED, -1)).toThrow(/uint32/);
    expect(() => lamportKey(SEED, 2 ** 32)).toThrow(/uint32/);
    expect(() => lamportKey(SEED, 1.5)).toThrow(/uint32/);
    expect(lamportKey(SEED, 2 ** 32 - 1).keyIndex).toBe(2 ** 32 - 1);
    expect(() => lamportKey(SEED, 0).sign("0x12" as Hex)).toThrow(/32 bytes/);
  });

  it("does not depend on later changes to the caller's seed buffer", () => {
    const seed = SEED.slice();
    const key = lamportKey(seed, 0);
    seed.fill(0xff);
    const message = hashOf("message");
    expect(lamportVerify(key.commitment, message, key.sign(message))).toBe(true);
  });

  it("makes a fresh 32-byte seed each time", () => {
    const a = newVaultSeed();
    const b = newVaultSeed();
    expect(a).toHaveLength(32);
    expect(b).toHaveLength(32);
    expect(bytesToHex(a)).not.toBe(bytesToHex(b));
  });
});

describe("vault message hash", () => {
  it("uses the documented tag and encoding, matching an independent ABI encoder", () => {
    expect(VAULT_MESSAGE_TAG).toBe(hashOf("QI_QUANTUM_VAULT_V1"));
    expect(VAULT_MESSAGE_TAG).toBe("0xaf4ce5255f159b84666450113460309ff031d87e07909882aa2d4b6f563549f6");
    expect(VAULT_ACTION).toEqual({ TRANSFER_TO_VAULT: 1, WITHDRAW: 2, CANCEL_EXIT: 3, ROTATE: 4 });
    const messages: VaultMessage[] = [
      BASE_MESSAGE,
      { ...BASE_MESSAGE, action: 1, to: "0x2000000000000000000000000000000000000002", nonce: 5n },
      { ...BASE_MESSAGE, action: 3, to: ZERO_ADDRESS, amount: 0n, expiry: 2n ** 64n - 1n },
      { ...BASE_MESSAGE, action: 4, to: ZERO_ADDRESS, amount: 0n, nonce: 7n },
      { ...BASE_MESSAGE, chainId: 4663, amount: 2n ** 256n - 1n, nonce: 2n ** 256n - 1n },
    ];
    for (const m of messages) expect(vaultMessageHash(m)).toBe(referenceMessageHash(m));
  });

  it("binds every field", () => {
    const base = vaultMessageHash(BASE_MESSAGE);
    const variants: VaultMessage[] = [
      { ...BASE_MESSAGE, chainId: 4663 },
      { ...BASE_MESSAGE, vault: "0x1000000000000000000000000000000000004664" },
      { ...BASE_MESSAGE, owner: "0x2000000000000000000000000000000000000002" },
      { ...BASE_MESSAGE, nonce: 1n },
      { ...BASE_MESSAGE, action: 1 },
      { ...BASE_MESSAGE, to: "0x3000000000000000000000000000000000000004" },
      { ...BASE_MESSAGE, amount: BASE_MESSAGE.amount + 1n },
      { ...BASE_MESSAGE, nextCommitment: lamportKey(SEED, 2).commitment },
      { ...BASE_MESSAGE, expiry: BASE_MESSAGE.expiry + 1n },
    ];
    for (const v of variants) expect(vaultMessageHash(v)).not.toBe(base);
  });

  it("refuses requests the contract would refuse, so no signature is spent on them", () => {
    const invalid: Array<[Partial<VaultMessage>, RegExp]> = [
      [{ nextCommitment: `0x${"0".repeat(64)}` }, /non-zero/],
      [{ nextCommitment: "0x1234" }, /32 bytes/],
      [{ action: 0 as unknown as 1 }, /unknown vault action/],
      [{ action: 5 as unknown as 1 }, /unknown vault action/],
      [{ action: VAULT_ACTION.CANCEL_EXIT }, /CANCEL_EXIT/],
      [{ action: VAULT_ACTION.CANCEL_EXIT, to: ZERO_ADDRESS, amount: 1n }, /CANCEL_EXIT/],
      [{ action: VAULT_ACTION.ROTATE }, /ROTATE/],
      [{ action: VAULT_ACTION.ROTATE, to: ZERO_ADDRESS, amount: 1n }, /ROTATE/],
      [{ action: VAULT_ACTION.ROTATE, amount: 0n }, /ROTATE/],
      [{ to: BASE_MESSAGE.vault }, /vault itself/],
      [{ vault: "0xabcdef0000000000000000000000000000004663", to: "0xABCDEF0000000000000000000000000000004663" }, /vault itself/],
      [{ amount: 0n }, /non-zero amount/],
      [{ to: ZERO_ADDRESS }, /recipient/],
      [{ chainId: 0 }, /chainId/],
      [{ chainId: 1.5 }, /chainId/],
      [{ vault: "0x1234" }, /vault/],
      [{ owner: "0x2000000000000000000000000000000000000001aa" }, /owner/],
      [{ nonce: -1n }, /nonce/],
      [{ amount: 2n ** 256n }, /amount/],
      [{ expiry: 2n ** 64n }, /expiry/],
      [{ expiry: 5 as unknown as bigint }, /expiry/],
    ];
    for (const [patch, error] of invalid) expect(() => vaultMessageHash({ ...BASE_MESSAGE, ...patch })).toThrow(error);
  });
});

describe("shared vectors with the contract tests", () => {
  it("reproduces every committed vector exactly", () => {
    expect(fixture.tag).toBe(VAULT_MESSAGE_TAG);
    expect(fixture.vectors.length).toBeGreaterThanOrEqual(3);
    for (const v of fixture.vectors) {
      const seed = hexToBytes(v.seed as ViemHex);
      const key = lamportKey(seed, v.keyIndex);
      expect(lamportKey(seed, 0).commitment).toBe(v.firstCommitment);
      expect(key.commitment).toBe(v.commitment);
      expect(lamportKey(seed, v.keyIndex + 1).commitment).toBe(v.message.nextCommitment);
      const message: VaultMessage = {
        chainId: v.message.chainId,
        vault: v.message.vault as Hex,
        owner: v.message.owner as Hex,
        nonce: BigInt(v.message.nonce),
        action: v.message.action as VaultMessage["action"],
        to: v.message.to as Hex,
        amount: BigInt(v.message.amount),
        nextCommitment: v.message.nextCommitment as Hex,
        expiry: BigInt(v.message.expiry),
      };
      expect(vaultMessageHash(message)).toBe(v.messageHash);
      expect(referenceMessageHash(message)).toBe(v.messageHash);
      const sig = key.sign(v.messageHash as Hex);
      expect(sig.revealed).toEqual(v.revealed);
      expect(sig.others).toEqual(v.others);
      expect(lamportVerify(v.commitment as Hex, v.messageHash as Hex, { revealed: v.revealed as Hex[], others: v.others as Hex[] })).toBe(true);
    }
  });
});
