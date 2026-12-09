import { getAddress, isAddress, zeroAddress } from "viem";
import type { Intent } from "./types";

export interface AuthorizationPayload {
  address?: unknown;
  chainId?: unknown;
  nonce?: unknown;
}

function toInteger(value: unknown): bigint | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  if (typeof value === "string" && /^(0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) return BigInt(value);
  if (typeof value === "bigint") return value >= 0n ? value : null;
  return null;
}

/** Decodes an EIP-7702 authorization tuple `{ address, chainId, nonce }`. Never throws. */
export function decodeAuthorization(payload: unknown): Intent {
  if (typeof payload !== "object" || payload === null) return { type: "malformed", reason: "authorization" };
  const p = payload as AuthorizationPayload;
  if (typeof p.address !== "string" || !isAddress(p.address, { strict: false })) {
    return { type: "malformed", reason: "authorization_address" };
  }
  const chainId = toInteger(p.chainId);
  const nonce = toInteger(p.nonce ?? 0);
  if (chainId === null || chainId > BigInt(Number.MAX_SAFE_INTEGER) || nonce === null) {
    return { type: "malformed", reason: "authorization_fields" };
  }
  const delegate = getAddress(p.address);
  return {
    type: "delegation_7702",
    delegate,
    chainId: Number(chainId),
    nonce: nonce.toString(),
    revoke: delegate === zeroAddress,
  };
}
