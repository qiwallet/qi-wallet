import { decodeErrorResult, decodeEventLog, decodeFunctionResult, encodeFunctionData, parseEther } from "viem";
import { QUANTUM_VAULT_V3_ABI } from "@qi/core";
import { chainCall, ChainError, chainRead } from "./chain";
import { randomId } from "./format";
import { seedStore } from "./keystore";
import { buildKey, KEY_BUDGET, keyStates, requestsOf, signWith, type KeyState } from "./leanKey";
import { persisted } from "./store";
import { CHAIN, sendTx, type Hex } from "./wallet";

/**
 * The vault in config/contracts/4663.json. With address null the app rehearses.
 * `deposits` false stops new deposits while every open vault stays usable.
 */
export const QUANTUM_VAULT: { address: Hex | null; deposits: boolean; maxVaultBalanceEth: string; exitDelayDays: number } = {
  address: "0x9192B9Eb5336DD8FEeb965a083e7DF2aFd76dfd6",
  deposits: true,
  maxVaultBalanceEth: "0.05",
  exitDelayDays: 7,
};

export const VAULT_CAP = parseEther(QUANTUM_VAULT.maxVaultBalanceEth);
/** EXIT_WINDOW of the contract: after the delay the exit can run for this long. */
const EXIT_WINDOW_MS = 7 * 86_400_000;

export const SIGNATURE_BYTES = 6772;
export const ZERO_ADDRESS: Hex = "0x0000000000000000000000000000000000000000";
export const ACTION = { toVault: 1, withdraw: 2, cancelExit: 3, rotate: 4 } as const;
export type VaultAction = (typeof ACTION)[keyof typeof ACTION];

const pq = (): Promise<typeof import("@qi/pq-crypto")> => import("@qi/pq-crypto");

/** Rehearsals sign with keys of their own account, so practice never touches a vault key or its count. */
const REHEARSAL_ACCOUNT = 0x7fff_ffff;
/** Keys tried, from the first, when the vault's key is not the one this device remembers. */
const SCAN_KEYS = 64;

export type VaultInfo = { exists: boolean; publicKey: Hex; nonce: bigint; balance: bigint; exitTo: Hex; exitAt: bigint };

export class QuantumError extends Error {
  /** `reason`: the contract's error name, or the skip reason it would report as a number. */
  constructor(public code: "no_vault" | "key_mismatch" | "not_verified" | "would_fail" | "rotate_first" | "unreachable", public reason: string | number | null = null) {
    super(code);
  }
}

const REASONS: Record<string, string> = {
  1: "The request expired. Sign it again.",
  2: "The vault balance is too low",
  3: "That address has no open Quantum Vault",
  4: "That vault is being closed",
  5: `That vault would go over its limit of ${QUANTUM_VAULT.maxVaultBalanceEth} ETH`,
  6: "There is no exit to cancel",
  CapExceeded: `That goes over the vault limit of ${QUANTUM_VAULT.maxVaultBalanceEth} ETH`,
  ExitPending: "Cancel the classical exit before you deposit",
  ExitExpired: "The exit window has passed. Request a new exit.",
  ExitNotReady: "The exit is still waiting",
  InsufficientFunds: "Insufficient balance",
};

/** What to tell the user about a refused vault action, or null when the error is not ours. */
export function vaultMessage(e: unknown): string | null {
  if (!(e instanceof QuantumError)) return null;
  if (e.code === "rotate_first") return "Move to your next key first";
  if (e.code === "key_mismatch") return "This device key does not match your vault";
  if (e.code === "unreachable") return "Could not reach the network. Nothing was sent.";
  return (e.reason !== null && REASONS[e.reason]) || "The vault would refuse this. Nothing was sent.";
}

/** Runs a call the vault may refuse and turns the refusal into its reason. */
async function checked(data: Hex, from?: Hex, value = 0n): Promise<Hex> {
  if (!QUANTUM_VAULT.address) throw new QuantumError("no_vault");
  try {
    return await chainCall(QUANTUM_VAULT.address, data, from, value);
  } catch (e) {
    if (!(e instanceof ChainError) || !e.reverted) throw new QuantumError("unreachable");
    let reason: string | null = /insufficient funds/i.test(e.message) ? "InsufficientFunds" : null;
    try {
      if (e.data) reason = decodeErrorResult({ abi: QUANTUM_VAULT_V3_ABI, data: e.data }).errorName;
    } catch {
      // An unknown error keeps the general message.
    }
    throw new QuantumError("would_fail", reason);
  }
}

export async function readVault(owner: Hex): Promise<VaultInfo | null> {
  if (!QUANTUM_VAULT.address) return null;
  const data = encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "vaultOf", args: [owner] });
  const v = decodeFunctionResult({ abi: QUANTUM_VAULT_V3_ABI, functionName: "vaultOf", data: await checked(data) });
  settleRotation(owner, v.publicKey);
  return { exists: v.publicKey !== "0x", publicKey: v.publicKey, nonce: v.nonce, balance: v.balance, exitTo: v.exitTo, exitAt: v.exitExecutableAt };
}

export type ExitState = "none" | "waiting" | "ready" | "expired";

export function exitStateOf(vault: VaultInfo | null, now: number): ExitState {
  if (!vault || vault.exitAt === 0n) return "none";
  const at = Number(vault.exitAt) * 1000;
  if (now < at) return "waiting";
  return now <= at + EXIT_WINDOW_MS ? "ready" : "expired";
}

type Mode = "vault" | "rehearsal";

const accountOf = (mode: Mode): number => (mode === "vault" ? 0 : REHEARSAL_ACCOUNT);

/** Each key store, purpose and vault owner has its own current key. */
const slotOf = (mode: Mode, owner: Hex | null): string =>
  `${seedStore.get()?.fingerprint ?? ""}:${mode}${mode === "vault" && owner ? `:${owner.toLowerCase()}` : ""}`;

async function seedAt(secret: Uint8Array, mode: Mode, index: number): Promise<Uint8Array> {
  const m = await pq();
  return secret.length === m.LEAN_ROOT_BYTES ? m.leanSeedFromRoot(secret, accountOf(mode), index) : m.leanSeedFromQuantumSeed(secret, accountOf(mode), index);
}

async function makeKey(secret: Uint8Array, mode: Mode, index: number, onProgress?: (share: number) => void): Promise<KeyState> {
  const seed = await seedAt(secret, mode, index);
  try {
    return { index, requests: 0, ...(await buildKey(seed, onProgress)) };
  } finally {
    seed.fill(0);
  }
}

const remember = (mode: Mode, owner: Hex | null, key: KeyState): KeyState => {
  const slot = slotOf(mode, owner);
  keyStates.set((all) => ({ ...all, [slot]: key }));
  return key;
};

export type KeyPlan = {
  mode: Mode;
  keyIndex: number;
  publicKey: Hex;
  /** Signing requests this key has served. */
  requests: number;
  /** The count is unknown after a restore, or close to the limit: the next signature moves to a new key. */
  rotateFirst: boolean;
  vault: VaultInfo | null;
};

export async function planKey(secret: Uint8Array, owner: Hex | null, onProgress?: (share: number) => void): Promise<KeyPlan> {
  if (QUANTUM_VAULT.address && owner) {
    const vault = await readVault(owner);
    if (!vault?.exists) throw new QuantumError("no_vault");
    const known = keyStates.get()[slotOf("vault", owner)];
    if (known && known.publicKey.toLowerCase() === vault.publicKey.toLowerCase()) {
      const requests = requestsOf(known.publicKey);
      return { mode: "vault", keyIndex: known.index, publicKey: known.publicKey, requests, rotateFirst: requests >= KEY_BUDGET, vault };
    }
    for (let index = 0; index < SCAN_KEYS && BigInt(index) <= vault.nonce; index++) {
      const key = await makeKey(secret, "vault", index, (share) => onProgress?.(share));
      if (key.publicKey.toLowerCase() !== vault.publicKey.toLowerCase()) continue;
      // How often this key has signed is unknown, so it only signs the move to the next one.
      remember("vault", owner, { ...key, requests: KEY_BUDGET });
      return { mode: "vault", keyIndex: index, publicKey: key.publicKey, requests: KEY_BUDGET, rotateFirst: true, vault };
    }
    throw new QuantumError("key_mismatch");
  }
  let key = keyStates.get()[slotOf("rehearsal", null)];
  if (!key || key.requests >= KEY_BUDGET) key = remember("rehearsal", null, await makeKey(secret, "rehearsal", key ? key.index + 1 : 0, onProgress));
  return { mode: "rehearsal", keyIndex: key.index, publicKey: key.publicKey, requests: key.requests, rotateFirst: false, vault: null };
}

export type TransferRequest = { action: VaultAction; to: Hex; amount: bigint; newKey?: Hex };

export type SignedTransfer = {
  plan: KeyPlan;
  owner: Hex;
  request: Required<TransferRequest>;
  expiry: bigint;
  /** The 40 bytes the key signed. */
  message: Hex;
  signature: Hex;
  verified: boolean;
  verifyMs: number;
  /** Which signature of this key it is, from 1. */
  signatureNo: number;
};

export async function signTransfer(secret: Uint8Array, plan: KeyPlan, owner: Hex | null, request: TransferRequest): Promise<SignedTransfer> {
  if (plan.rotateFirst && request.action !== ACTION.rotate) throw new QuantumError("rotate_first");
  const m = await pq();
  const signer = owner ?? ZERO_ADDRESS;
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 600);
  const full = { action: request.action, to: request.to, amount: request.amount, newKey: request.newKey ?? ("0x" as Hex) };
  // A rehearsal names no vault, so its signature fits none.
  const vault = plan.mode === "vault" && QUANTUM_VAULT.address ? QUANTUM_VAULT.address : ZERO_ADDRESS;
  const nonce = plan.vault?.nonce ?? BigInt(plan.requests);
  const message = m.vaultV3Message({ chainId: CHAIN.id, vault, owner: signer, nonce }, { ...full, expiry });
  const seed = await seedAt(secret, plan.mode, plan.keyIndex);
  try {
    const signed = await signWith(slotOf(plan.mode, owner), seed, message);
    const hex = `0x${Array.from(message, (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
    return { plan, owner: signer, request: full, expiry, message: hex, signature: signed.signature, verified: signed.verified, verifyMs: signed.verifyMs, signatureNo: signed.requests };
  } finally {
    seed.fill(0);
  }
}

export async function submitTransfer(signed: SignedTransfer): Promise<Hex> {
  const vault = QUANTUM_VAULT.address;
  if (!vault || signed.plan.mode !== "vault") throw new QuantumError("no_vault");
  if (!signed.verified) throw new QuantumError("not_verified");
  const request = { ...signed.request, expiry: signed.expiry };
  const data = encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "quantumSend", args: [request, signed.signature] });
  // The vault skips a request that cannot run instead of reverting, so ask for the reason as well.
  const preview = encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "previewSend", args: [signed.owner, request] });
  const reason = decodeFunctionResult({ abi: QUANTUM_VAULT_V3_ABI, functionName: "previewSend", data: await checked(preview) });
  if (reason !== 0) throw new QuantumError("would_fail", reason);
  await checked(data, signed.owner);
  return sendTx({ from: signed.owner, to: vault, data });
}

/** False when the mined transaction used up its signature but the vault skipped the action. Throws while that cannot be read. */
export async function spendRan(hash: Hex): Promise<boolean> {
  const receipt = (await chainRead("eth_getTransactionReceipt", [hash])) as { logs?: { address: string; data: Hex; topics: [Hex, ...Hex[]] }[] } | null;
  if (!receipt?.logs) throw new ChainError("no_receipt", false);
  return !receipt.logs.some((log) => {
    if (log.address.toLowerCase() !== QUANTUM_VAULT.address?.toLowerCase()) return false;
    try {
      return decodeEventLog({ abi: QUANTUM_VAULT_V3_ABI, data: log.data, topics: log.topics }).eventName === "SpendSkipped";
    } catch {
      return false;
    }
  });
}

/** Moves the vault to the next key of the same seed. The device switches once the vault shows the new key. */
export async function rotateKey(secret: Uint8Array, owner: Hex): Promise<Hex> {
  const plan = await planKey(secret, owner);
  const next = await makeKey(secret, "vault", plan.keyIndex + 1);
  const signed = await signTransfer(secret, plan, owner, { action: ACTION.rotate, to: ZERO_ADDRESS, amount: 0n, newKey: next.publicKey });
  // Stored before it is sent: a page closed in between must still know the key is new.
  nextKeys.set((all) => ({ ...all, [slotOf("vault", owner)]: next }));
  return submitTransfer(signed);
}

/** Keys sent in a ROTATE that the vault has not shown yet. Public data only, like `keyStates`. */
const nextKeys = persisted<Record<string, KeyState>>("qi-quantum-next", {});

/** Takes over the key of a rotation once it is the vault's current one. */
function settleRotation(owner: Hex, publicKey: Hex): void {
  const slot = slotOf("vault", owner);
  const next = nextKeys.get()[slot];
  if (!next || next.publicKey.toLowerCase() !== publicKey.toLowerCase()) return;
  remember("vault", owner, next);
  nextKeys.set((all) => Object.fromEntries(Object.entries(all).filter(([s]) => s !== slot)));
}

async function vaultCall(owner: Hex, data: Hex, value = 0n): Promise<Hex> {
  await checked(data, owner, value);
  return sendTx({ from: owner, to: QUANTUM_VAULT.address!, data, value });
}

export async function openVault(owner: Hex, secret: Uint8Array, value: bigint): Promise<Hex> {
  // A vault opens with a key that has never signed. Every key change and every exit raises the nonce,
  // so no earlier key of this seed has an index at or above it.
  const known = keyStates.get()[slotOf("vault", owner)];
  const index = known ? known.index + 1 : Number((await readVault(owner))?.nonce ?? 0n);
  const key = known && known.requests === 0 ? known : remember("vault", owner, await makeKey(secret, "vault", index));
  return vaultCall(owner, encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "open", args: [key.publicKey] }), value);
}

export const depositVault = (owner: Hex, value: bigint): Promise<Hex> =>
  vaultCall(owner, encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "deposit", args: [] }), value);

export const requestExit = (owner: Hex, to: Hex): Promise<Hex> =>
  vaultCall(owner, encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "requestClassicalExit", args: [to] }));

/** Pays the whole balance to the exit address and closes the vault. */
export const executeExit = (owner: Hex): Promise<Hex> =>
  vaultCall(owner, encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "executeClassicalExit", args: [] }));

type ReceiptBase = {
  id: string;
  mode: Mode;
  at: number;
  owner: Hex | null;
  action: VaultAction;
  to: Hex;
  amountWei: string;
  keyIndex: number;
  messageHash: Hex;
  expiry: number;
  verified: boolean;
  verifyMs: number;
  hash: Hex | null;
};

/** A receipt from the one-time keys the app used before; it stays readable in the history. */
export type OneTimeReceipt = ReceiptBase & { commitmentBefore: Hex; commitmentAfter: Hex };
export type QuantumReceipt = OneTimeReceipt | (ReceiptBase & { publicKey: Hex; signatureNo: number });

export function receiptOf(signed: SignedTransfer, hash: Hex | null): QuantumReceipt {
  return {
    id: randomId(),
    mode: signed.plan.mode,
    at: Date.now(),
    owner: signed.owner === ZERO_ADDRESS ? null : signed.owner,
    action: signed.request.action,
    to: signed.request.to,
    amountWei: signed.request.amount.toString(),
    keyIndex: signed.plan.keyIndex,
    publicKey: signed.plan.publicKey,
    signatureNo: signed.signatureNo,
    messageHash: signed.message,
    expiry: Number(signed.expiry),
    verified: signed.verified,
    verifyMs: signed.verifyMs,
    hash,
  };
}

export const vaultDepositUri = (owner: Hex): string | null =>
  QUANTUM_VAULT.address && QUANTUM_VAULT.deposits ? `ethereum:${QUANTUM_VAULT.address}@${CHAIN.id}/depositTo?address=${owner}` : null;
