import { decodeFunctionResult, encodeFunctionData } from "viem";
import { QUANTUM_VAULT_ABI } from "@qi/core";
import type { LamportSignature } from "@qi/pq-crypto";
import { randomId } from "./format";
import { persisted } from "./store";
import { call, CHAIN, sendTx, type Hex } from "./wallet";

export const QUANTUM_VAULT: { address: Hex | null; maxVaultBalanceEth: string; exitDelayDays: number } = {
  address: null,
  maxVaultBalanceEth: "0.05",
  exitDelayDays: 7,
};

export const SIGNATURE_BYTES = 512 * 32;
export const REHEARSAL_BASE = 0x8000_0000;
export const ZERO_ADDRESS: Hex = "0x0000000000000000000000000000000000000000";
export const ACTION = { toVault: 1, withdraw: 2, cancelExit: 3 } as const;
export type VaultAction = (typeof ACTION)[keyof typeof ACTION];

const pq = (): Promise<typeof import("@qi/pq-crypto")> => import("@qi/pq-crypto");

export type VaultInfo = { exists: boolean; commitment: Hex; nonce: bigint; balance: bigint; exitTo: Hex; exitAt: bigint };

export type KeyUse = {
  messageHash: Hex;
  expiry: number;
  broadcast: boolean;
  hash: Hex | null;
  request: { action: VaultAction; to: Hex; amount: string; nextCommitment: Hex };
};

const usedKeys = persisted<Record<string, KeyUse>>("qi-qkeys", {});
export const rehearsals = persisted<number>("qi-rehearsal", 0);

export class QuantumError extends Error {
  constructor(public code: "no_vault" | "key_mismatch" | "key_busy" | "key_spent" | "not_verified" | "would_fail", public use?: KeyUse) {
    super(code);
  }
}

export const keyLabel = (index: number): string => (index >= REHEARSAL_BASE ? `R${index - REHEARSAL_BASE + 1}` : String(index));

export async function readVault(owner: Hex): Promise<VaultInfo | null> {
  if (!QUANTUM_VAULT.address) return null;
  const data = encodeFunctionData({ abi: QUANTUM_VAULT_ABI, functionName: "vaultOf", args: [owner] });
  const v = decodeFunctionResult({ abi: QUANTUM_VAULT_ABI, functionName: "vaultOf", data: await call(QUANTUM_VAULT.address, data) });
  return {
    exists: !/^0x0*$/.test(v.commitment),
    commitment: v.commitment,
    nonce: v.nonce,
    balance: v.balance,
    exitTo: v.exitTo,
    exitAt: v.exitExecutableAt,
  };
}

export type KeyPlan = { mode: "vault" | "rehearsal"; keyIndex: number; commitment: Hex; nextCommitment: Hex; vault: VaultInfo | null };

export async function planKey(seed: Uint8Array, owner: Hex | null): Promise<KeyPlan> {
  const m = await pq();
  if (QUANTUM_VAULT.address && owner) {
    const vault = await readVault(owner);
    if (!vault?.exists) throw new QuantumError("no_vault");
    const keyIndex = Number(vault.nonce);
    const current = m.lamportKey(seed, keyIndex);
    if (current.commitment.toLowerCase() !== vault.commitment.toLowerCase()) throw new QuantumError("key_mismatch");
    return { mode: "vault", keyIndex, commitment: current.commitment, nextCommitment: m.lamportKey(seed, keyIndex + 1).commitment, vault };
  }
  const keyIndex = REHEARSAL_BASE + rehearsals.get();
  return { mode: "rehearsal", keyIndex, commitment: m.lamportKey(seed, keyIndex).commitment, nextCommitment: m.lamportKey(seed, keyIndex + 1).commitment, vault: null };
}

export type TransferRequest = { action: VaultAction; to: Hex; amount: bigint };

export type SignedTransfer = {
  plan: KeyPlan;
  owner: Hex;
  request: TransferRequest;
  expiry: bigint;
  messageHash: Hex;
  signature: LamportSignature;
  verified: boolean;
  verifyMs: number;
};

export async function signTransfer(seed: Uint8Array, plan: KeyPlan, owner: Hex | null, request: TransferRequest, expiryAt?: bigint): Promise<SignedTransfer> {
  const m = await pq();
  const signer = owner ?? ZERO_ADDRESS;
  const expiry = expiryAt ?? BigInt(Math.floor(Date.now() / 1000) + 600);
  const messageHash = m.vaultMessageHash({
    chainId: CHAIN.id,
    vault: plan.mode === "vault" && QUANTUM_VAULT.address ? QUANTUM_VAULT.address : ZERO_ADDRESS,
    owner: signer,
    nonce: BigInt(plan.keyIndex),
    action: request.action,
    to: request.to,
    amount: request.amount,
    nextCommitment: plan.nextCommitment,
    expiry,
  });
  const slot = String(plan.keyIndex);
  const prior = plan.mode === "vault" ? usedKeys.get()[slot] : undefined;
  if (prior && prior.broadcast && prior.messageHash !== messageHash) {
    throw new QuantumError(prior.expiry * 1000 > Date.now() ? "key_busy" : "key_spent", prior);
  }
  const signature = m.lamportKey(seed, plan.keyIndex).sign(messageHash);
  const t0 = performance.now();
  const verified = m.lamportVerify(plan.commitment, messageHash, signature);
  const verifyMs = performance.now() - t0;
  if (plan.mode === "vault") {
    usedKeys.set((all) => ({
      ...all,
      [slot]: {
        messageHash,
        expiry: Number(expiry),
        broadcast: prior?.broadcast ?? false,
        hash: prior?.hash ?? null,
        request: { action: request.action, to: request.to, amount: request.amount.toString(), nextCommitment: plan.nextCommitment },
      },
    }));
  } else {
    rehearsals.set((n) => n + 1);
  }
  return { plan, owner: signer, request, expiry, messageHash, signature, verified, verifyMs };
}

export async function submitTransfer(signed: SignedTransfer): Promise<Hex> {
  const vault = QUANTUM_VAULT.address;
  if (!vault || signed.plan.mode !== "vault") throw new QuantumError("no_vault");
  if (!signed.verified) throw new QuantumError("not_verified");
  const { action, to, amount } = signed.request;
  const data = encodeFunctionData({
    abi: QUANTUM_VAULT_ABI,
    functionName: "quantumSend",
    args: [action, to, amount, signed.plan.nextCommitment, signed.expiry, signed.signature.revealed as never, signed.signature.others as never],
  });
  try {
    await call(vault, data, signed.owner);
  } catch {
    throw new QuantumError("would_fail");
  }
  const hash = await sendTx({ from: signed.owner, to: vault, data });
  const slot = String(signed.plan.keyIndex);
  usedKeys.set((all) => (all[slot] ? { ...all, [slot]: { ...all[slot]!, broadcast: true, hash } } : all));
  return hash;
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

export async function openVault(owner: Hex, seed: Uint8Array, value: bigint): Promise<Hex> {
  const commitment = (await pq()).lamportKey(seed, 0).commitment;
  return vaultCall(owner, encodeFunctionData({ abi: QUANTUM_VAULT_ABI, functionName: "open", args: [commitment] }), value);
}

export const depositVault = (owner: Hex, value: bigint): Promise<Hex> =>
  vaultCall(owner, encodeFunctionData({ abi: QUANTUM_VAULT_ABI, functionName: "deposit", args: [] }), value);

export const requestExit = (owner: Hex, to: Hex): Promise<Hex> =>
  vaultCall(owner, encodeFunctionData({ abi: QUANTUM_VAULT_ABI, functionName: "requestClassicalExit", args: [to] }));

export type QuantumReceipt = {
  id: string;
  mode: "vault" | "rehearsal";
  at: number;
  owner: Hex | null;
  action: VaultAction;
  to: Hex;
  amountWei: string;
  keyIndex: number;
  commitmentBefore: Hex;
  commitmentAfter: Hex;
  messageHash: Hex;
  expiry: number;
  verified: boolean;
  verifyMs: number;
  hash: Hex | null;
};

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
    commitmentBefore: signed.plan.commitment,
    commitmentAfter: signed.plan.nextCommitment,
    messageHash: signed.messageHash,
    expiry: Number(signed.expiry),
    verified: signed.verified,
    verifyMs: signed.verifyMs,
    hash,
  };
}

export const vaultDepositUri = (owner: Hex): string | null =>
  QUANTUM_VAULT.address ? `ethereum:${QUANTUM_VAULT.address}@${CHAIN.id}/depositTo?address=${owner}` : null;
