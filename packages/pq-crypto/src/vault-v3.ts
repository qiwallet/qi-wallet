import { keccak_256 } from "@noble/hashes/sha3.js";
import { concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { VAULT_ACTION, type Hex } from "./lamport";
import { LEAN_PUBLIC_KEY_BYTES, leanMessage } from "./leansphincs";

export type VaultV3Request = {
  action: 1 | 2 | 3 | 4;
  to: Hex;
  amount: bigint;
  /** The 40-byte key that ROTATE installs, "0x" for every other action. */
  newKey: Hex;
  expiry: bigint;
};

export type VaultV3Context = { chainId: number; vault: Hex; owner: Hex; nonce: bigint };

/** keccak256("QI_QUANTUM_VAULT_V3"), the first word of every version 3 message. */
export const VAULT_V3_MESSAGE_TAG = keccak_256(utf8ToBytes("QI_QUANTUM_VAULT_V3"));

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = `0x${"0".repeat(40)}`;
const UINT64_MAX = (1n << 64n) - 1n;
const UINT256_MAX = (1n << 256n) - 1n;

function uintWord(value: bigint, max: bigint, what: string): Uint8Array {
  if (typeof value !== "bigint" || value < 0n || value > max) throw new Error(`${what} is out of range`);
  return hexToBytes(value.toString(16).padStart(64, "0"));
}

function addressWord(value: string, what: string): Uint8Array {
  if (typeof value !== "string" || !ADDRESS.test(value)) throw new Error(`${what} must be a 20-byte address`);
  return hexToBytes(value.slice(2).padStart(64, "0"));
}

/**
 * The 40 bytes a Quantum Key signs for a version 3 spend, the same as `messageOf` in the contract.
 * Requests the contract would refuse throw here, and so does a withdrawal to the vault itself, which
 * the vault would skip.
 */
export function vaultV3Message(context: VaultV3Context, request: VaultV3Request): Uint8Array {
  if (!Number.isSafeInteger(context.chainId) || context.chainId <= 0) throw new Error("chainId must be a positive safe integer");
  const to = addressWord(request.to, "to");
  const toIsZero = request.to.toLowerCase() === ZERO;
  if (!/^0x([0-9a-fA-F]{2})*$/.test(request.newKey)) throw new Error("newKey must be hex");
  const newKey = hexToBytes(request.newKey.slice(2));
  switch (request.action) {
    case VAULT_ACTION.TRANSFER_TO_VAULT:
    case VAULT_ACTION.WITHDRAW:
      if (toIsZero || request.amount === 0n) throw new Error("transfers and withdrawals need a recipient and a non-zero amount");
      if (request.action === VAULT_ACTION.WITHDRAW && request.to.toLowerCase() === context.vault.toLowerCase()) throw new Error("a withdrawal cannot pay the vault itself");
      break;
    case VAULT_ACTION.CANCEL_EXIT:
    case VAULT_ACTION.ROTATE:
      if (!toIsZero || request.amount !== 0n) throw new Error("CANCEL_EXIT and ROTATE need a zero recipient and amount");
      break;
    default:
      throw new Error("unknown vault action");
  }
  if (newKey.length !== (request.action === VAULT_ACTION.ROTATE ? LEAN_PUBLIC_KEY_BYTES : 0)) throw new Error("only ROTATE carries a new 40-byte key");
  return leanMessage(
    concatBytes(
      VAULT_V3_MESSAGE_TAG,
      uintWord(BigInt(context.chainId), UINT256_MAX, "chainId"),
      addressWord(context.vault, "vault"),
      addressWord(context.owner, "owner"),
      uintWord(context.nonce, UINT64_MAX, "nonce"),
      uintWord(BigInt(request.action), 0xffn, "action"),
      to,
      uintWord(request.amount, UINT256_MAX, "amount"),
      keccak_256(newKey),
      uintWord(request.expiry, UINT64_MAX, "expiry"),
    ),
  );
}
