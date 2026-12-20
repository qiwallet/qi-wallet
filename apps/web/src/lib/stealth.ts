import { decodeFunctionResult, encodeFunctionData, hexToBytes, parseAbi, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { contract4663, getChain } from "@qi/core";
import type { StealthKeys } from "@qi/pq-crypto";
import { api } from "./api";
import { chainCall, chainRead } from "./chain";
import { persisted } from "./store";
import { CHAIN, sendTx, type Hex } from "./wallet";

const ANNOUNCER = contract4663("erc5564Announcer");
const REGISTRY = contract4663("erc6538Registry");
const MULTICALL3 = getChain(4663)!.multicall3;
const SCHEME = 3n;

const REGISTRY_ABI = parseAbi([
  "function registerKeys(uint256 schemeId, bytes stealthMetaAddress)",
  "function stealthMetaAddressOf(address registrant, uint256 schemeId) view returns (bytes)",
]);
const ANNOUNCER_ABI = parseAbi(["function announce(uint256 schemeId, address stealthAddress, bytes ephemeralPubKey, bytes metadata)"]);
const BATCH_ABI = parseAbi([
  "struct Call { address target; bool allowFailure; uint256 value; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3Value(Call[] calls) payable returns (Result[] returnData)",
]);

const pq = (): Promise<typeof import("@qi/pq-crypto")> => import("@qi/pq-crypto");

export type StealthFound = { address: Hex; ephemeralPubKey: Hex; hash: Hex };
export type StealthBalance = StealthFound & { balance: bigint };

/** Payments found so far and how far the list was read, for each registered key. Nothing here can spend. */
const scans = persisted<Record<string, { next: number; found: StealthFound[] }>>("qi-stealth", {});

export class StealthError extends Error {
  constructor(public code: "not_registered" | "too_small" | "reading") {
    super(code);
  }
}

const MESSAGES: Record<StealthError["code"], string> = {
  not_registered: "This address has not turned on private receiving",
  too_small: "This payment is smaller than the network fee",
  reading: "Still reading the network. Try again.",
};

export const stealthMessage = (e: unknown): string | null => (e instanceof StealthError ? MESSAGES[e.code] : null);

/** The stealth key an address registered, or null. */
export async function stealthMetaOf(address: Hex): Promise<Hex | null> {
  const data = await chainCall(REGISTRY, encodeFunctionData({ abi: REGISTRY_ABI, functionName: "stealthMetaAddressOf", args: [address, SCHEME] }));
  const meta = decodeFunctionResult({ abi: REGISTRY_ABI, functionName: "stealthMetaAddressOf", data });
  return meta === "0x" ? null : meta;
}

async function keysOf(secret: Uint8Array, account: Hex): Promise<StealthKeys> {
  const m = await pq();
  return m.stealthKeys(m.stealthSeed(secret, account));
}

export async function registerStealth(account: Hex, secret: Uint8Array): Promise<Hex> {
  const { meta } = await keysOf(secret, account);
  return sendTx({ from: account, to: REGISTRY, data: encodeFunctionData({ abi: REGISTRY_ABI, functionName: "registerKeys", args: [SCHEME, toHex(meta)] }) });
}

/** Pays a fresh address of `to` and announces it in the same transaction, so neither happens without the other. */
export async function sendStealth(account: Hex, to: Hex, wei: bigint): Promise<Hex> {
  const meta = await stealthMetaOf(to);
  if (!meta) throw new StealthError("not_registered");
  const pay = (await pq()).stealthPay(hexToBytes(meta));
  const announce = encodeFunctionData({ abi: ANNOUNCER_ABI, functionName: "announce", args: [SCHEME, pay.address, toHex(pay.ephemeralPubKey), toHex(pay.viewTag, { size: 1 })] });
  const calls = [
    { target: pay.address, allowFailure: false, value: wei, callData: "0x" as const },
    { target: ANNOUNCER, allowFailure: false, value: 0n, callData: announce },
  ];
  return sendTx({ from: account, to: MULTICALL3, value: wei, data: encodeFunctionData({ abi: BATCH_ABI, functionName: "aggregate3Value", args: [calls] }) });
}

export type StealthScan = { registered: "none" | "this" | "other"; payments: StealthBalance[] };

/** Pages of announcements read per scan before it asks the user to go on. */
const MAX_PAGES = 50;
/** Empty answers in a row before it gives up: the server reads a quiet stretch of the chain in steps. */
const MAX_EMPTY = 4;
/** Gas a payment must be worth to be listed, so what a move leaves behind is not shown as a payment. */
const MOVE_GAS = 40_000n;

/**
 * Reads every announcement since the last scan and tries this device's keys on each. The list is the
 * same for everyone, so asking for it says nothing about who is asking.
 */
export async function scanStealth(account: Hex, secret: Uint8Array): Promise<StealthScan> {
  const [m, keys, meta] = await Promise.all([pq(), keysOf(secret, account), stealthMetaOf(account)]);
  const id = toHex(keys.spendingPub);
  const saved = scans.get()[id] ?? { next: 0, found: [] };
  const found = new Map(saved.found.map((f) => [f.address.toLowerCase(), f]));
  let next = saved.next;
  let complete = false;
  let empty = 0;
  for (let page = 0; page < MAX_PAGES && !complete; page += 1) {
    const res = await api.stealth(next);
    for (const a of res.items) {
      if (!m.stealthOwns(keys, { address: a.address, ephemeralPubKey: hexToBytes(a.ephemeralPubKey), viewTag: a.viewTag })) continue;
      found.set(a.address.toLowerCase(), { address: a.address, ephemeralPubKey: a.ephemeralPubKey, hash: a.hash });
    }
    empty = res.items.length === 0 ? empty + 1 : 0;
    next = res.next;
    complete = res.complete;
    scans.set((s) => ({ ...s, [id]: { next, found: [...found.values()] } }));
    if (!complete && empty >= MAX_EMPTY) throw new StealthError("reading");
  }
  const floor = BigInt((await chainRead("eth_gasPrice", [])) as Hex) * MOVE_GAS;
  const payments = await Promise.all([...found.values()].map(async (f) => ({ ...f, balance: BigInt((await chainRead("eth_getBalance", [f.address, "latest"])) as Hex) })));
  return { registered: meta === null ? "none" : meta === toHex(keys.meta) ? "this" : "other", payments: payments.filter((p) => p.balance > floor).reverse() };
}

/** Moves everything one payment holds to `to`. The one-time key lives only inside this call. */
export async function moveStealth(account: Hex, secret: Uint8Array, payment: StealthFound, to: Hex): Promise<{ hash: Hex; amount: bigint }> {
  const [m, keys] = await Promise.all([pq(), keysOf(secret, account)]);
  const signer = privateKeyToAccount(toHex(m.stealthSpendingKey(keys, payment.address, hexToBytes(payment.ephemeralPubKey))));
  const read = async (method: string, params: unknown[]): Promise<bigint> => BigInt((await chainRead(method, params)) as Hex);
  const [balance, nonce, price] = await Promise.all([read("eth_getBalance", [payment.address, "latest"]), read("eth_getTransactionCount", [payment.address, "pending"]), read("eth_gasPrice", [])]);
  if (balance < 2n) throw new StealthError("too_small");
  const gas = ((await read("eth_estimateGas", [{ from: payment.address, to, value: toHex(balance / 2n) }])) * 12n) / 10n;
  const maxFeePerGas = (price * 12n) / 10n;
  const amount = balance - gas * maxFeePerGas;
  if (amount <= 0n) throw new StealthError("too_small");
  const raw = await signer.signTransaction({ type: "eip1559", chainId: CHAIN.id, nonce: Number(nonce), to, value: amount, gas, maxFeePerGas, maxPriorityFeePerGas: 0n });
  return { hash: (await chainRead("eth_sendRawTransaction", [raw])) as Hex, amount };
}
