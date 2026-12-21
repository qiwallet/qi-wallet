import { decodeEventLog, decodeFunctionData, hexToBytes, toHex } from "viem";
import { api } from "./api";
import { QUANTUM_VAULT_V3_ABI } from "@qi/core";
import { chainRead } from "./chain";
import { QUANTUM_VAULT } from "./quantum";
import { CHAIN, type Hex } from "./wallet";

/** A version 3 spend on chain 4663, checked with nothing but chain data and code on this device. */
export type Verification = {
  block: number;
  owner: Hex;
  nonce: bigint;
  action: number;
  to: Hex;
  amount: bigint;
  publicKey: Hex;
  message: Hex;
  signatureBytes: number;
  /** Which bit was flipped on purpose, to show that the check is real. */
  flipped: number | null;
  valid: boolean;
  ms: number;
};

export class VerifyError extends Error {
  constructor(public code: "not_found" | "not_vault" | "reverted" | "not_spend" | "no_key" | "reading") {
    super(code);
  }
}

const MESSAGES: Record<VerifyError["code"], string> = {
  not_found: "No transaction with this hash on chain 4663",
  not_vault: "This transaction was not sent to the Quantum Vault",
  reverted: "This transaction failed on chain, so nothing was signed off",
  not_spend: "This transaction is not a Quantum Transfer",
  no_key: "The vault had no key before this transaction",
  reading: "Still reading the vault history. Try again.",
};

export const verifyMessage = (e: unknown): string | null => (e instanceof VerifyError ? MESSAGES[e.code] : null);

type Tx = { to: Hex | null; from: Hex; input: Hex; blockNumber: Hex | null };
type Receipt = { status: Hex; blockNumber: Hex; logs: { address: Hex; topics: [Hex, ...Hex[]]; data: Hex; logIndex: Hex }[] };

/**
 * Rebuilds the 40-byte message a Quantum Transfer signed and checks its leanSPHINCS signature
 * against the key the vault's own events say was in force. `flipBit` changes one bit of the signature first.
 */
export async function verifySpend(hash: Hex, flipBit: number | null = null): Promise<Verification> {
  const vault = QUANTUM_VAULT.address;
  const tx = (await chainRead("eth_getTransactionByHash", [hash])) as Tx | null;
  if (!tx || !tx.blockNumber) throw new VerifyError("not_found");
  if (!vault || tx.to?.toLowerCase() !== vault.toLowerCase()) throw new VerifyError("not_vault");
  const receipt = (await chainRead("eth_getTransactionReceipt", [hash])) as Receipt | null;
  if (!receipt) throw new VerifyError("not_found");
  if (receipt.status !== "0x1") throw new VerifyError("reverted");

  let call;
  try {
    call = decodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, data: tx.input });
  } catch {
    throw new VerifyError("not_spend");
  }
  if (call.functionName !== "quantumSend" && call.functionName !== "quantumSendFor") throw new VerifyError("not_spend");
  const [request, signature] = call.functionName === "quantumSend" ? [call.args[0], call.args[1]] : [call.args[1], call.args[2]];
  const owner = (call.functionName === "quantumSend" ? tx.from : call.args[0]).toLowerCase() as Hex;

  // The nonce the vault used is in its own event, so nothing here is taken on trust from the caller.
  const verified = receipt.logs.flatMap((log) => {
    if (log.address.toLowerCase() !== vault.toLowerCase()) return [];
    try {
      const e = decodeEventLog({ abi: QUANTUM_VAULT_V3_ABI, ...log });
      return e.eventName === "SpendVerified" ? [{ ...e.args, logIndex: Number(BigInt(log.logIndex)) }] : [];
    } catch {
      return [];
    }
  })[0];
  if (!verified) throw new VerifyError("not_spend");

  // The key in force is the last one opened or rotated to before this spend; a rotation in the same
  // transaction comes after SpendVerified, so it is the next key, not this one.
  const block = Number(BigInt(receipt.blockNumber));
  let history;
  for (let i = 0; i < 4 && !history?.complete; i += 1) history = await api.vaultKeys(owner);
  if (!history?.complete) throw new VerifyError("reading");
  const key = history.keys.filter((k) => k.block < block || (k.block === block && k.logIndex < verified.logIndex)).at(-1);
  if (!key) throw new VerifyError("no_key");
  const info = { publicKey: key.publicKey };

  const pq = await import("@qi/pq-crypto");
  const message = pq.vaultV3Message({ chainId: CHAIN.id, vault, owner, nonce: BigInt(verified.nonce) }, { action: request.action as 1 | 2 | 3 | 4, to: request.to, amount: request.amount, newKey: request.newKey, expiry: request.expiry });
  const sig = hexToBytes(signature);
  if (flipBit !== null) sig[Math.floor(flipBit / 8) % sig.length]! ^= 1 << flipBit % 8;
  const started = performance.now();
  const valid = pq.leanVerify(hexToBytes(info.publicKey), message, sig);
  return {
    block,
    owner,
    nonce: BigInt(verified.nonce),
    action: request.action,
    to: request.to.toLowerCase() as Hex,
    amount: request.amount,
    publicKey: info.publicKey,
    message: toHex(message),
    signatureBytes: sig.length,
    flipped: flipBit,
    valid,
    ms: performance.now() - started,
  };
}
