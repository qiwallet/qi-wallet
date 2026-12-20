import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeErrorResult, encodeEventTopics, encodeFunctionResult, type Hex } from "viem";
import { assessSigning, QUANTUM_VAULT_V3_ABI } from "@qi/core";

const VAULT = "0x9192B9Eb5336DD8FEeb965a083e7DF2aFd76dfd6";
const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const ZERO = "0x0000000000000000000000000000000000000000";
const HASH = `0x${"1".repeat(64)}` as Hex;
const SLOW = 60_000;
const secret = new Uint8Array(32).fill(7);

const disk = new Map<string, string>();
type Rpc = (method: string, params: unknown[]) => unknown;
let rpc: Rpc = () => null;

vi.stubGlobal("window", { addEventListener: () => undefined, dispatchEvent: () => true, setInterval: () => 0, setTimeout, location: { origin: "http://localhost" } });
vi.stubGlobal("localStorage", {
  getItem: (k: string) => disk.get(k) ?? null,
  setItem: (k: string, v: string) => void disk.set(k, v),
  removeItem: (k: string) => void disk.delete(k),
});
vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
  expect(url).toBe("/api/rpc/4663");
  const { method, params } = JSON.parse(init.body) as { method: string; params: unknown[] };
  return { ok: true, json: async () => rpc(method, params) };
});

const load = async () => {
  const q = await import("../src/lib/quantum");
  q.QUANTUM_VAULT.address = VAULT;
  const s = await import("../src/lib/keystore");
  s.seedStore.set({ iv: "", ct: "", createdAt: 0, fingerprint: "0xaa", backedUp: true });
  return { q, k: await import("../src/lib/leanKey"), pq: await import("@qi/pq-crypto") };
};

const vaultOf = (publicKey: Hex, nonce = 0n, exit = 0n) => ({
  result: encodeFunctionResult({ abi: QUANTUM_VAULT_V3_ABI, functionName: "vaultOf", result: { publicKey, nonce, balance: 5n, exitTo: exit ? A : ZERO, exitExecutableAt: exit } }),
});

beforeEach(() => {
  vi.resetModules();
  disk.clear();
});

describe("vault keys", () => {
  it("finds the key of a vault again, for each owner, and asks a restored device to move on", async () => {
    const { q, k, pq } = await load();
    const key = (index: number): Hex => `0x${Buffer.from(pq.leanKey(pq.leanSeedFromQuantumSeed(secret, 0, index)).publicKey).toString("hex")}`;
    rpc = () => vaultOf(key(1), 1n);
    const a = await q.planKey(secret, A);
    expect(a).toMatchObject({ mode: "vault", keyIndex: 1, rotateFirst: true });
    await expect(q.signTransfer(secret, a, A, { action: q.ACTION.withdraw, to: B, amount: 1n })).rejects.toMatchObject({ code: "rotate_first" });

    rpc = () => vaultOf(key(0), 0n);
    expect((await q.planKey(secret, B)).keyIndex).toBe(0);
    const states = k.keyStates.get();
    expect(states[`0xaa:vault:${A}`]!.index).toBe(1);
    expect(states[`0xaa:vault:${B}`]!.index).toBe(0);
  }, SLOW);

  it("takes over a rotated key after the page was closed, as a new key", async () => {
    let { q, k } = await load();
    const next = { index: 1, publicKey: `0x${"ab".repeat(40)}` as Hex, cache: "", requests: 0 };
    disk.set("qi-quantum-next", JSON.stringify({ v: 1, data: { [`0xaa:vault:${A}`]: next } }));
    vi.resetModules();
    ({ q, k } = await load());
    rpc = () => vaultOf(`0x${"cd".repeat(40)}`, 0n);
    await q.readVault(A);
    expect(k.keyStates.get()).toEqual({});
    rpc = () => vaultOf(next.publicKey, 1n);
    expect(await q.planKey(secret, A)).toMatchObject({ keyIndex: 1, requests: 0, rotateFirst: false });
  }, SLOW);

  it("counts one key across two owners", async () => {
    const { k } = await load();
    const state = { index: 0, publicKey: "0xAB" as Hex, cache: "", requests: 3 };
    k.keyStates.set({ a: state, b: { ...state, publicKey: "0xab", requests: 4 }, c: { ...state, publicKey: "0xcd" } });
    expect(k.requestsOf("0xab")).toBe(7);
  });
});

describe("vault answers", () => {
  it("gives the contract's reason, and tells a refusal from a dead network", async () => {
    const { q } = await load();
    rpc = () => ({ error: { message: "execution reverted", data: encodeErrorResult({ abi: QUANTUM_VAULT_V3_ABI, errorName: "CapExceeded", args: [6n, 5n] }) } });
    const capped = await q.depositVault(A, 1n).catch((e: unknown) => e);
    expect(capped).toMatchObject({ code: "would_fail", reason: "CapExceeded" });
    expect(q.vaultMessage(capped)).toContain("0.05 ETH");
    rpc = () => null;
    await expect(q.readVault(A)).rejects.toMatchObject({ code: "unreachable" });
    expect(q.vaultMessage(new Error("other"))).toBeNull();
  });

  it("follows the exit from request to expiry", async () => {
    const { q } = await load();
    const at = 1_000_000;
    const vault = { exists: true, publicKey: "0xab" as Hex, nonce: 0n, balance: 1n, exitTo: A as Hex, exitAt: BigInt(at) };
    const week = 7 * 86_400;
    expect([at - 1, at, at + week, at + week + 1].map((t) => q.exitStateOf(vault, t * 1000))).toEqual(["waiting", "ready", "ready", "expired"]);
    expect(q.exitStateOf({ ...vault, exitAt: 0n }, 0)).toBe("none");
    expect(q.exitStateOf(null, 0)).toBe("none");
  });

  it("does not call a mined but skipped spend confirmed", async () => {
    const { q } = await load();
    const skipped = {
      address: VAULT.toLowerCase(),
      topics: encodeEventTopics({ abi: QUANTUM_VAULT_V3_ABI, eventName: "SpendSkipped", args: { owner: A } }),
      data: encodeAbiParameters([{ type: "uint256" }, { type: "uint8" }], [0n, 1]),
    };
    rpc = () => ({ result: { logs: [skipped] } });
    expect(await q.spendRan(HASH)).toBe(false);
    rpc = () => ({ result: { logs: [{ ...skipped, address: B }] } });
    expect(await q.spendRan(HASH)).toBe(true);
    rpc = () => ({ result: null });
    await expect(q.spendRan(HASH)).rejects.toThrow("no_receipt");
  });
});

describe("Quantum Shield and the vault", () => {
  it("lets the user sign a deposit", () => {
    const verdict = assessSigning({ kind: "transaction", payload: { from: A, to: VAULT, value: "0xb1a2bc2ec50000", data: "0xd0e30db0" }, chainId: 4663, origin: "http://localhost", from: A, addressBook: [] });
    expect(verdict.tone).not.toBe("blocked");
  });
});
