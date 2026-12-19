import { decodeFunctionResult, encodeFunctionData } from "viem";
import { QUANTUM_VAULT_V3_ABI } from "@qi/core";
import { randomId } from "./format";
import { seedStore } from "./keystore";
import { buildKey, KEY_BUDGET, keyStates, signWith, type KeyState } from "./leanKey";
import { call, CHAIN, sendTx, type Hex } from "./wallet";

/** Address null: the app rehearses. The vault itself is in config/contracts/4663.json. */
export const QUANTUM_VAULT: { address: Hex | null; maxVaultBalanceEth: string; exitDelayDays: number } = {
  address: null,
  maxVaultBalanceEth: "0.05",
  exitDelayDays: 7,
};

export const SIGNATURE_BYTES = 6772;
export const ZERO_ADDRESS: Hex = "0x0000000000000000000000000000000000000000";
export const ACTION = { toVault: 1, withdraw: 2, cancelExit: 3, rotate: 4 } as const;
export type VaultAction = (typeof ACTION)[keyof typeof ACTION];

const pq = (): Promise<typeof import("@qi/pq-crypto")> => import("@qi/pq-crypto");

/** Rehearsals sign with keys of their own account, so practice never touches a vault key or its count. */
const REHEARSAL_ACCOUNT = 0x7fff_ffff;
/** Keys tried, from the first, when the vault's key is not the one this device remembers. */
const SCAN_KEYS = 16;

export type VaultInfo = { exists: boolean; publicKey: Hex; nonce: bigint; balance: bigint; exitTo: Hex; exitAt: bigint };

export class QuantumError extends Error {
  constructor(public code: "no_vault" | "key_mismatch" | "not_verified" | "would_fail" | "rotate_first") {
    super(code);
  }
}

export async function readVault(owner: Hex): Promise<VaultInfo | null> {
  if (!QUANTUM_VAULT.address) return null;
  const data = encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "vaultOf", args: [owner] });
  const v = decodeFunctionResult({ abi: QUANTUM_VAULT_V3_ABI, functionName: "vaultOf", data: await call(QUANTUM_VAULT.address, data) });
  return { exists: v.publicKey !== "0x", publicKey: v.publicKey, nonce: v.nonce, balance: v.balance, exitTo: v.exitTo, exitAt: v.exitExecutableAt };
}

type Mode = "vault" | "rehearsal";

const accountOf = (mode: Mode): number => (mode === "vault" ? 0 : REHEARSAL_ACCOUNT);

/** Each key store and purpose keeps its own count. */
const slotOf = (mode: Mode): string => `${seedStore.get()?.fingerprint ?? ""}:${mode}`;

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

const remember = (mode: Mode, key: KeyState): KeyState => {
  const slot = slotOf(mode);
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
    const known = keyStates.get()[slotOf("vault")];
    if (known && known.publicKey.toLowerCase() === vault.publicKey.toLowerCase()) {
      return { mode: "vault", keyIndex: known.index, publicKey: known.publicKey, requests: known.requests, rotateFirst: known.requests >= KEY_BUDGET, vault };
    }
    for (let index = 0; index < SCAN_KEYS && BigInt(index) <= vault.nonce; index++) {
      const key = await makeKey(secret, "vault", index, (share) => onProgress?.(share));
      if (key.publicKey.toLowerCase() !== vault.publicKey.toLowerCase()) continue;
      // How often this key has signed is unknown, so it only signs the move to the next one.
      remember("vault", { ...key, requests: KEY_BUDGET });
      return { mode: "vault", keyIndex: index, publicKey: key.publicKey, requests: KEY_BUDGET, rotateFirst: true, vault };
    }
    throw new QuantumError("key_mismatch");
  }
  let key = keyStates.get()[slotOf("rehearsal")];
  if (!key || key.requests >= KEY_BUDGET) key = remember("rehearsal", await makeKey(secret, "rehearsal", key ? key.index + 1 : 0, onProgress));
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
    const signed = await signWith(slotOf(plan.mode), seed, message);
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
  let reason: number;
  try {
    // The vault skips a request that cannot run instead of reverting, so ask for the reason as well.
    const preview = encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "previewSend", args: [signed.owner, request] });
    reason = decodeFunctionResult({ abi: QUANTUM_VAULT_V3_ABI, functionName: "previewSend", data: await call(vault, preview) });
    await call(vault, data, signed.owner);
  } catch {
    throw new QuantumError("would_fail");
  }
  if (reason !== 0) throw new QuantumError("would_fail");
  return sendTx({ from: signed.owner, to: vault, data });
}

/** Moves the vault to the next key of the same seed. The device switches once the vault shows the new key. */
export async function rotateKey(secret: Uint8Array, owner: Hex): Promise<Hex> {
  const plan = await planKey(secret, owner);
  const next = await makeKey(secret, "vault", plan.keyIndex + 1);
  const signed = await signTransfer(secret, plan, owner, { action: ACTION.rotate, to: ZERO_ADDRESS, amount: 0n, newKey: next.publicKey });
  const hash = await submitTransfer(signed);
  nextKeys.set(next.publicKey.toLowerCase(), next);
  return hash;
}

/** Keys sent in a ROTATE that the vault has not shown yet. */
const nextKeys = new Map<string, KeyState>();

/** Takes over the key of a rotation once it is the vault's current one. */
export function settleRotation(vault: VaultInfo | null): void {
  const next = vault ? nextKeys.get(vault.publicKey.toLowerCase()) : undefined;
  if (!next) return;
  nextKeys.clear();
  remember("vault", next);
}

async function vaultCall(owner: Hex, data: Hex, value = 0n): Promise<Hex> {
  if (!QUANTUM_VAULT.address) throw new QuantumError("no_vault");
  try {
    await call(QUANTUM_VAULT.address, data, owner, value);
  } catch {
    throw new QuantumError("would_fail");
  }
  return sendTx({ from: owner, to: QUANTUM_VAULT.address, data, value });
}

export async function openVault(owner: Hex, secret: Uint8Array, value: bigint): Promise<Hex> {
  // A vault opens with a key that has never signed. Every key change and every exit raises the nonce,
  // so no earlier key of this seed has an index at or above it.
  const known = keyStates.get()[slotOf("vault")];
  const index = known ? known.index + 1 : Number((await readVault(owner))?.nonce ?? 0n);
  const key = known && known.requests === 0 ? known : remember("vault", await makeKey(secret, "vault", index));
  return vaultCall(owner, encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "open", args: [key.publicKey] }), value);
}

export const depositVault = (owner: Hex, value: bigint): Promise<Hex> =>
  vaultCall(owner, encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "deposit", args: [] }), value);

export const requestExit = (owner: Hex, to: Hex): Promise<Hex> =>
  vaultCall(owner, encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "requestClassicalExit", args: [to] }));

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
  QUANTUM_VAULT.address ? `ethereum:${QUANTUM_VAULT.address}@${CHAIN.id}/depositTo?address=${owner}` : null;
