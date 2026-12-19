import { ERR, openSecrets, parseBackupFile, ProviderRpcError } from "@qi/keyring";
import { encodeFunctionData, erc20Abi, maxUint256, parseTransaction, recoverTransactionAddress, toHex, type Hex, type TransactionSerializedEIP1559 } from "viem";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { erc2612, permitSingle } from "../../../packages/core/test/samples";
import { APPROVAL_TTL_MS, Wallet, type Platform } from "../src/background/wallet";
import type { DiskState, MemoryState } from "../src/background/state";
import { INTERNAL, MAINNET, TESTNET } from "../src/shared/config";
import type { Draft, Snapshot } from "../src/shared/protocol";

// Each password check runs scrypt at full strength.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const ME = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const PASSWORD = "correct horse battery";
const SITE = "https://dapp.example";
const SPENDER = "0x3fC91A3afd70395Cd496C647d5a6CC9D4B2b7FAD";
const TOKEN = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const FRIEND = "0x5B38Da6a701c568545dCfcB03FcB875f56beddC4";
const draft: Draft = { from: "phrase", phrase: PHRASE, index: 0, password: PASSWORD, replace: false };

type World = { wallet: Wallet; disk: DiskState | null; memory: MemoryState | null; sent: Hex[]; opened: number; released: number; setups: number; clock: number; state: () => Promise<Snapshot>; restart: () => Wallet };

function world(seed: { disk: DiskState; memory: MemoryState | null } | null = null): World {
  const w = { disk: seed?.disk ?? null, memory: seed?.memory ?? null, sent: [] as Hex[], opened: 0, released: 0, setups: 0, clock: seed?.memory?.lastActive ?? 1_797_000_000_000 } as World;
  const platform: Platform = {
    disk: { read: async () => w.disk, write: async (v) => void (w.disk = v) },
    memory: { read: async () => w.memory, write: async (v) => void (w.memory = v) },
    rpc: async (_chain, method, params) => {
      if (method === "eth_getTransactionCount") return "0x5";
      if (method === "eth_estimateGas") return "0x5208";
      if (method === "eth_getBlockByNumber") return { baseFeePerGas: "0x2faf080" };
      if (method === "eth_maxPriorityFeePerGas") return "0x0";
      if (method === "eth_getBalance") return "0x10";
      if (method === "eth_sendRawTransaction") return w.sent.push(params[0] as Hex), `0x${"ab".repeat(32)}`;
      throw new Error(`unexpected ${method}`);
    },
    openApproval: async () => void w.opened++,
    releaseApproval: () => void w.released++,
    openSetup: async () => void w.setups++,
    changed: () => undefined,
    now: () => w.clock,
  };
  w.restart = () => (w.wallet = new Wallet(platform));
  w.restart();
  w.state = () => w.wallet.snapshot();
  return w;
}

// Sealing is slow on purpose, so one wallet is made and each test starts from a copy of it.
let ready: { disk: DiskState; memory: MemoryState | null };
beforeAll(async () => {
  const w = world();
  expect(await w.wallet.run("save", draft)).toBe(ME);
  ready = { disk: w.disk!, memory: w.memory };
});
const fresh = (): World => world(structuredClone(ready));
const locked = (): World => world({ disk: structuredClone(ready.disk), memory: null });

const code = (p: Promise<unknown>): Promise<unknown> => p.then(() => "resolved", (e: unknown) => (e instanceof ProviderRpcError ? e.code : (e as Error).message));

async function waiting(w: World): Promise<Snapshot["pending"][number]> {
  return vi.waitFor(async () => {
    const p = (await w.state()).pending[0];
    if (!p) throw new Error("nothing pending");
    return p;
  });
}
async function answer(w: World, ok = true): Promise<void> {
  await w.wallet.run("answer", { id: (await waiting(w)).id, ok });
}
async function connected(): Promise<World> {
  const w = fresh();
  const asked = w.wallet.request(SITE, { method: "eth_requestAccounts" });
  await answer(w);
  expect(await asked).toEqual([ME]);
  return w;
}
const send = (w: World, tx: Record<string, unknown>, origin = SITE): Promise<unknown> => w.wallet.request(origin, { method: "eth_sendTransaction", params: [{ from: ME, ...tx }] });

describe("storage", () => {
  it("keeps only sealed data on disk and shows no secret to a screen", async () => {
    const w = fresh();
    const disk = JSON.stringify(w.disk);
    expect(disk).not.toContain("abandon");
    expect(disk).not.toContain(w.memory!.key.slice(2));
    const shown = JSON.stringify(await w.state());
    expect(shown).not.toContain(w.memory!.key.slice(2));
    expect(shown).not.toContain("envelope");
  });

  it("opens with the password only and gives a backup file that restores the same wallet and Quantum seed", async () => {
    const w = locked();
    expect(await code(w.wallet.run("unlock", { password: "wrong password 1" }))).toBe("wrong_password");
    expect((await w.state()).locked).toBe(true);
    await w.wallet.run("unlock", { password: PASSWORD });
    expect((await w.state()).locked).toBe(false);
    const file = await w.wallet.run("backup", { password: PASSWORD });
    const secrets = await openSecrets(parseBackupFile(file), PASSWORD);
    expect(secrets.mnemonic).toBe(PHRASE);
    expect(secrets.quantumSeed).toMatch(/^[0-9a-f]{64}$/);
    const other = world();
    expect(await other.wallet.run("save", { from: "file", text: file, password: PASSWORD, replace: false })).toBe(ME);
    expect((await openSecrets(other.disk!.record!.envelope, PASSWORD)).quantumSeed).toBe(secrets.quantumSeed);
  });

  it("never replaces another wallet without being told to", async () => {
    const w = await connected();
    const key = `0x${"0".repeat(63)}7`;
    expect(await code(w.wallet.run("save", { from: "key", key, password: PASSWORD, replace: false }))).toBe("has_wallet");
    expect((await w.state()).address).toBe(ME);
    await w.wallet.run("save", { from: "key", key, password: PASSWORD, replace: true });
    const s = await w.state();
    expect(s.address).not.toBe(ME);
    expect(s.sites).toEqual([]);
  });

  it("stores no separate Quantum seed for a 24-word phrase, which brings its own key", async () => {
    const w = world();
    const phrase = `${"abandon ".repeat(23)}art`;
    await w.wallet.run("save", { ...draft, phrase });
    const secrets = await openSecrets(w.disk!.record!.envelope, PASSWORD);
    expect(secrets.mnemonic).toBe(phrase);
    expect(secrets.quantumSeed).toBeNull();
  });

  it("refuses a short password, a bad phrase and a bad key", async () => {
    const w = world();
    expect(await code(w.wallet.run("save", { ...draft, password: "short" }))).toBe("weak_password");
    expect(await code(w.wallet.run("save", { ...draft, phrase: PHRASE.replace("about", "above") }))).toBe("bad_phrase");
    expect(await code(w.wallet.run("save", { from: "key", key: "0", password: PASSWORD, replace: false }))).toBe("bad_key");
    expect(w.disk).toBeNull();
  });
});

describe("lock", () => {
  it("clears the key after the idle time and survives a worker restart before it", async () => {
    const w = fresh();
    w.restart();
    expect((await w.state()).locked).toBe(false);
    w.clock += 15 * 60_000;
    await w.wallet.tick();
    expect((await w.state()).locked).toBe(true);
    expect(w.memory).toBeNull();
  });

  it("does not let page reads keep the wallet open", async () => {
    const w = await connected();
    for (let i = 0; i < 4; i++) {
      w.clock += 4 * 60_000;
      await w.wallet.request(SITE, { method: "eth_getBalance", params: [ME, "latest"] });
    }
    expect((await w.state()).locked).toBe(true);
    expect(await w.wallet.request(SITE, { method: "eth_accounts" })).toEqual([]);
  });

  it("asks a connected site's signature for the password first, then for the signature", async () => {
    const w = await connected();
    await w.wallet.run("lock", null);
    const signed = w.wallet.request(SITE, { method: "personal_sign", params: [toHex("hello"), ME] });
    expect((await waiting(w)).kind).toBe("unlock");
    expect(await code(w.wallet.run("answer", { id: (await waiting(w)).id, ok: true }))).toBe("locked");
    await w.wallet.run("unlock", { password: PASSWORD });
    expect((await waiting(w)).kind).toBe("review");
    await answer(w);
    expect(await signed).toMatch(/^0x[0-9a-f]{130}$/);
  });
});

describe("sites", () => {
  it("shows an address only to a site the user connected", async () => {
    const w = await connected();
    expect(await w.wallet.request("https://other.example", { method: "eth_accounts" })).toEqual([]);
    expect(await code(w.wallet.request("https://other.example", { method: "personal_sign", params: [toHex("hi"), ME] }))).toBe(ERR.unauthorized);
    await w.wallet.run("forget", { origin: SITE });
    expect(await w.wallet.request(SITE, { method: "eth_accounts" })).toEqual([]);
  });

  it("passes a refusal through, allows one waiting request per site and lets old ones expire", async () => {
    const w = fresh();
    const first = code(w.wallet.request(SITE, { method: "eth_requestAccounts" }));
    await waiting(w);
    expect(await code(w.wallet.request(SITE, { method: "eth_requestAccounts" }))).toBe(-32002);
    w.wallet.rejectAll();
    expect(await first).toBe(ERR.userRejected);

    vi.useFakeTimers();
    try {
      const late = code(w.wallet.request(SITE, { method: "eth_requestAccounts" }));
      await vi.advanceTimersByTimeAsync(APPROVAL_TTL_MS + 1);
      expect(await late).toBe(ERR.userRejected);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the approval window while another request waits and lets it close after the last one", async () => {
    const w = await connected();
    const signing = w.wallet.request(SITE, { method: "personal_sign", params: ["hello", ME] });
    await waiting(w);
    expect(await w.wallet.run("done", null)).toBe(false);
    expect(w.released).toBe(0);
    await answer(w, false);
    expect(await code(signing)).toBe(4001);
    expect(await w.wallet.run("done", null)).toBe(true);
    expect(w.released).toBe(1);
  });

  it("keeps the network per site and refuses networks it does not serve", async () => {
    const w = await connected();
    const go = (chainId: number, origin = SITE): Promise<unknown> => code(w.wallet.request(origin, { method: "wallet_switchEthereumChain", params: [{ chainId: toHex(chainId) }] }));
    expect(await go(TESTNET)).toBe("resolved");
    expect(await w.wallet.request(SITE, { method: "eth_chainId" })).toBe(toHex(TESTNET));
    expect((await w.state()).chainId).toBe(MAINNET);
    expect(await go(1)).toBe(ERR.chainDisconnected);
    expect(await go(TESTNET, "https://other.example")).toBe(ERR.unauthorized);
  });

  it("refuses a site that imitates ours and opens setup when there is no wallet", async () => {
    const w = fresh();
    const asked = code(w.wallet.request("https://qiwa11et.tech", { method: "eth_requestAccounts" }));
    const p = await waiting(w);
    expect(p.imitates).toBe("qiwallet.tech");
    expect(await code(w.wallet.run("answer", { id: p.id, ok: true }))).toBe("blocked");
    await w.wallet.run("answer", { id: p.id, ok: false });
    expect(await asked).toBe(ERR.userRejected);

    const empty = world();
    expect(await code(empty.wallet.request(SITE, { method: "eth_requestAccounts" }))).toBe(ERR.unauthorized);
    expect(empty.setups).toBe(1);
  });
});

describe("signing", () => {
  it("signs what was shown, for the right chain, and remembers it", async () => {
    const w = await connected();
    const done = send(w, { to: FRIEND, value: toHex(10n ** 15n) });
    expect((await waiting(w)).verdict?.tone).toBe("attention");
    await answer(w);
    expect(await done).toBe(`0x${"ab".repeat(32)}`);
    const raw = w.sent[0] as TransactionSerializedEIP1559;
    const tx = parseTransaction(raw);
    expect(await recoverTransactionAddress({ serializedTransaction: raw })).toBe(ME);
    expect([tx.chainId, tx.nonce, tx.value]).toEqual([MAINNET, 5, 10n ** 15n]);
    expect((await w.state()).history[0]).toMatchObject({ to: FRIEND, origin: SITE, code: "intent_native_transfer" });
  });

  it("signs nothing when the user refuses", async () => {
    const w = await connected();
    const done = code(send(w, { to: FRIEND, value: "0x1" }));
    await answer(w, false);
    expect(await done).toBe(ERR.userRejected);
    expect(w.sent).toEqual([]);
  });

  it("stops an address that imitates an earlier recipient", async () => {
    const w = await connected();
    const first = send(w, { to: FRIEND, value: "0x1" }, INTERNAL);
    await answer(w);
    await first;
    const fake = `${FRIEND.slice(0, 8)}${"0".repeat(28)}${FRIEND.slice(-6)}`.toLowerCase();
    const done = code(send(w, { to: fake, value: "0x1" }));
    const p = await waiting(w);
    expect(p.verdict?.hard.map((r) => r.code)).toContain("rule_recipient_lookalike");
    expect(await code(w.wallet.run("answer", { id: p.id, ok: true }))).toBe("blocked");
    w.wallet.rejectAll();
    expect(await done).toBe(ERR.userRejected);
    expect(w.sent).toHaveLength(1);
  });

  const approve = (amount: bigint): Hex => encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [SPENDER, amount] });
  const approveAll = encodeFunctionData({
    abi: [{ type: "function", name: "setApprovalForAll", stateMutability: "nonpayable", inputs: [{ name: "operator", type: "address" }, { name: "approved", type: "bool" }], outputs: [] }],
    args: [SPENDER, true],
  });
  const siwe = [`bank.example wants you to sign in with your Ethereum account:`, ME, "", "Sign in.", "", "URI: https://bank.example", "Version: 1", `Chain ID: ${MAINNET}`, "Nonce: 32891756", "Issued At: 2026-12-19T10:00:00Z"].join("\n");

  const attacks: [string, string, unknown[]][] = [
    ["unlimited approval", "eth_sendTransaction", [{ from: ME, to: TOKEN, data: approve(maxUint256) }]],
    ["approval for every NFT", "eth_sendTransaction", [{ from: ME, to: TOKEN, data: approveAll }]],
    ["EIP-2612 permit to an unknown spender", "eth_signTypedData_v4", [ME, JSON.stringify(erc2612(SPENDER, "1000"))]],
    ["signed allowance to an unknown spender", "eth_signTypedData_v4", [ME, JSON.stringify(permitSingle(SPENDER, "1000"))]],
    ["sign-in for another site", "personal_sign", [toHex(siwe), ME]],
  ];
  it.each(attacks)("blocks: %s", async (_name, method, params) => {
    const w = await connected();
    const done = code(w.wallet.request(SITE, { method, params }));
    const p = await waiting(w);
    expect(p.verdict?.tone).toBe("blocked");
    // Enforced in the wallet, whatever the screen sends.
    expect(await code(w.wallet.run("answer", { id: p.id, ok: true }))).toBe("blocked");
    expect((await w.state()).pending).toHaveLength(1);
    w.wallet.rejectAll();
    expect(await done).toBe(ERR.userRejected);
    expect(w.sent).toEqual([]);
  });

  it("refuses blind signatures, EIP-7702 and raw sends without asking", async () => {
    const w = await connected();
    const opened = w.opened;
    expect(await code(w.wallet.request(SITE, { method: "personal_sign", params: [`0x${"fe".repeat(32)}`, ME] }))).toBe(ERR.unauthorized);
    expect(await code(send(w, { to: ME, authorizationList: [] }))).toBe(ERR.unauthorized);
    for (const method of ["eth_sign", "eth_sendRawTransaction", "eth_signAuthorization", "wallet_sendCalls"]) expect(await code(w.wallet.request(SITE, { method, params: [] }))).toBe(ERR.unsupported);
    expect(w.opened).toBe(opened);
  });

  it("lets an exact approval and a plain message through", async () => {
    const w = await connected();
    const done = send(w, { to: TOKEN, data: approve(1000n) });
    expect((await waiting(w)).verdict?.tone).toBe("attention");
    await answer(w);
    await done;
    const signed = w.wallet.request(SITE, { method: "personal_sign", params: [toHex("Welcome"), ME] });
    expect((await waiting(w)).verdict?.tone).toBe("safe");
    await answer(w);
    expect(await signed).toMatch(/^0x/);
  });
});
