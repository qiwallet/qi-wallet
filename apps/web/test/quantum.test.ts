import { beforeEach, describe, expect, it, vi } from "vitest";
import { hexToBytes } from "viem";

const OWNER = "0x00000000000000000000000000000000000000a1";
const TO = "0x00000000000000000000000000000000000000b2";
const ZERO = "0x0000000000000000000000000000000000000000";
const SLOW = 60_000;

const disk = new Map<string, string>();

vi.stubGlobal("window", { addEventListener: () => undefined, dispatchEvent: () => true, setInterval: () => 0, setTimeout, location: { origin: "http://localhost" } });
vi.stubGlobal("localStorage", {
  getItem: (k: string) => disk.get(k) ?? null,
  setItem: (k: string, v: string) => void disk.set(k, v),
  removeItem: (k: string) => void disk.delete(k),
});

const rehearsal = async () => {
  const q = await import("../src/lib/quantum");
  q.QUANTUM_VAULT.address = null;
  return q;
};

const load = async () => ({
  q: await rehearsal(),
  k: await import("../src/lib/leanKey"),
  s: await import("../src/lib/keystore"),
  pq: await import("@qi/pq-crypto"),
});

const secret = new Uint8Array(32).fill(7);

beforeEach(() => {
  vi.resetModules();
  disk.clear();
});

describe("rehearsal with the Quantum Key", () => {
  it("signs again and again with one key and counts every request", async () => {
    const { q, k, s, pq } = await load();
    s.seedStore.set({ iv: "", ct: "", createdAt: 0, fingerprint: "0xaa", backedUp: true });
    const first = await q.planKey(secret, OWNER);
    expect(first).toMatchObject({ mode: "rehearsal", keyIndex: 0, requests: 0, rotateFirst: false });
    const one = await q.signTransfer(secret, first, OWNER, { action: q.ACTION.withdraw, to: TO, amount: 5n });
    const second = await q.planKey(secret, OWNER);
    const two = await q.signTransfer(secret, second, OWNER, { action: q.ACTION.withdraw, to: TO, amount: 5n });
    expect([one.signatureNo, two.signatureNo]).toEqual([1, 2]);
    expect(second.publicKey).toBe(first.publicKey);
    expect(one.verified && two.verified).toBe(true);
    expect(hexToBytes(one.signature)).toHaveLength(q.SIGNATURE_BYTES);
    expect(pq.leanVerify(hexToBytes(first.publicKey), hexToBytes(one.message), hexToBytes(one.signature))).toBe(true);
    expect(Object.values(k.keyStates.get())[0]!.requests).toBe(2);

    const receipt = q.receiptOf(one, null);
    expect(receipt).toMatchObject({ publicKey: first.publicKey, signatureNo: 1, hash: null, mode: "rehearsal" });
    await expect(q.submitTransfer(one)).rejects.toThrow("no_vault");
  }, SLOW);

  it("binds a rehearsal to no vault and to a key no vault uses", async () => {
    const { q, s, pq } = await load();
    s.seedStore.set({ iv: "", ct: "", createdAt: 0, fingerprint: "0xaa", backedUp: true });
    const plan = await q.planKey(secret, OWNER);
    const signed = await q.signTransfer(secret, plan, OWNER, { action: q.ACTION.withdraw, to: TO, amount: 5n });
    const context = { chainId: 4663, vault: ZERO, owner: OWNER, nonce: 0n } as const;
    const request = { action: 2, to: TO, amount: 5n, newKey: "0x", expiry: signed.expiry } as const;
    expect(hexToBytes(signed.message)).toEqual(pq.vaultV3Message(context, request));
    const vaultKey = pq.leanKey(pq.leanSeedFromQuantumSeed(secret, 0, 0)).publicKey;
    expect(hexToBytes(plan.publicKey)).not.toEqual(vaultKey);
  }, SLOW);

  it("moves to the next key once the budget is used", async () => {
    const { q, k, s } = await load();
    s.seedStore.set({ iv: "", ct: "", createdAt: 0, fingerprint: "0xaa", backedUp: true });
    const plan = await q.planKey(secret, null);
    k.keyStates.set((all) => Object.fromEntries(Object.entries(all).map(([slot, v]) => [slot, { ...v, requests: k.KEY_BUDGET }])));
    const next = await q.planKey(secret, null);
    expect(next.keyIndex).toBe(1);
    expect(next.requests).toBe(0);
    expect(next.publicKey).not.toBe(plan.publicKey);
  }, SLOW);
});

describe("the key of a 24-word phrase", () => {
  it("is the same on every device", async () => {
    const { phraseQuantumRoot } = await import("@qi/keyring");
    const root = phraseQuantumRoot(`${"abandon ".repeat(23)}art`)!;
    const { q, s, pq } = await load();
    s.seedStore.set({ iv: "", ct: "", createdAt: 0, fingerprint: "0xbb", backedUp: true, fromPhrase: true });
    const plan = await q.planKey(root, OWNER);
    disk.clear();
    vi.resetModules();
    const again = await load();
    again.s.seedStore.set({ iv: "", ct: "", createdAt: 0, fingerprint: "0xbb", backedUp: true, fromPhrase: true });
    expect((await again.q.planKey(root, OWNER)).publicKey).toBe(plan.publicKey);
    expect(hexToBytes(plan.publicKey)).toEqual(pq.leanKey(pq.leanSeedFromRoot(root, 0x7fffffff, 0)).publicKey);
  }, SLOW);
});
