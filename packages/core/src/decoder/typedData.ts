import { getAddress, isAddress, type Address } from "viem";
import { formatAmount, type Amount, type Intent } from "./types";

export interface DecodedTypedData {
  intent: Intent;
  domainChainId: number | null;
  verifyingContract: Address | null;
}

type Json = Record<string, unknown>;

const PERMIT_LIKE_FIELDS = ["spender", "operator", "approved", "allowed", "allowance"] as const;

const PERMIT2_TRANSFER_TYPES = new Set([
  "PermitTransferFrom",
  "PermitWitnessTransferFrom",
  "PermitBatchTransferFrom",
  "PermitBatchWitnessTransferFrom",
]);

const UINT160_MAX = 2n ** 160n - 1n;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toBig(value: unknown): bigint | null {
  if (typeof value === "bigint") return value >= 0n ? value : null;
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  if (typeof value === "string" && /^(0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) return BigInt(value);
  return null;
}

function toAddress(value: unknown): Address | null {
  return typeof value === "string" && isAddress(value, { strict: false }) ? getAddress(value) : null;
}

function amountOf(value: unknown, permit2: boolean): Amount {
  const big = toBig(value);
  if (big === null) return "unlimited";
  if (permit2 && big === UINT160_MAX) return "unlimited";
  return formatAmount(big);
}

function chainIdOf(domain: Json): number | null {
  const big = toBig(domain.chainId);
  return big === null || big > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(big);
}

function stringOf(value: unknown): string | null {
  const big = toBig(value);
  return big === null ? null : big.toString();
}

function collectPermitLike(message: Json, depth = 0, prefix = ""): string[] {
  if (depth > 3) return [];
  const found: string[] = [];
  for (const [key, value] of Object.entries(message)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if ((PERMIT_LIKE_FIELDS as readonly string[]).includes(key)) found.push(path);
    if (isObject(value)) found.push(...collectPermitLike(value, depth + 1, path));
  }
  return found;
}

function marketplaceSignals(primaryType: string, message: Json): string[] {
  const keys = new Set(Object.keys(message));
  const signals: string[] = [];
  if (keys.has("offer") && keys.has("consideration")) signals.push("offer_consideration");
  if (keys.has("offerer") && keys.has("zone")) signals.push("offerer_zone");
  if (keys.has("maker") && (keys.has("makerAsset") || keys.has("makerAssetData") || keys.has("makerAmount") || keys.has("makingAmount"))) {
    signals.push("maker_asset");
  }
  if (keys.has("listingTime") && keys.has("expirationTime")) signals.push("listing_window");
  if (keys.has("taker") && (keys.has("takerAsset") || keys.has("takerAmount") || keys.has("takingAmount"))) signals.push("taker_asset");
  if (/order/i.test(primaryType) && (keys.has("maker") || keys.has("offerer") || keys.has("trader") || keys.has("signer"))) {
    signals.push("order_type");
  }
  return signals;
}

function permit2Detail(detail: unknown): { token: Address; amount: Amount; expiration: string } | null {
  if (!isObject(detail)) return null;
  const token = toAddress(detail.token);
  if (!token) return null;
  return { token, amount: amountOf(detail.amount, true), expiration: stringOf(detail.expiration) ?? "0" };
}

function permitted(entry: unknown): { token: Address; amount: Amount } | null {
  if (!isObject(entry)) return null;
  const token = toAddress(entry.token);
  if (!token) return null;
  return { token, amount: amountOf(entry.amount, false) };
}

function parseInput(input: unknown): Json | null {
  if (typeof input === "string") {
    try {
      const parsed: unknown = JSON.parse(input);
      return isObject(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return isObject(input) ? input : null;
}

/** Decodes an `eth_signTypedData_v4` payload (object or JSON string). Never throws. */
export function decodeTypedData(input: unknown): DecodedTypedData {
  const data = parseInput(input);
  if (!data || !isObject(data.message) || typeof data.primaryType !== "string") {
    return { intent: { type: "malformed", reason: "typed_data" }, domainChainId: null, verifyingContract: null };
  }
  const domain = isObject(data.domain) ? data.domain : {};
  const message = data.message;
  const primaryType = data.primaryType;
  const verifyingContract = toAddress(domain.verifyingContract);
  const domainChainId = chainIdOf(domain);
  const base = { domainChainId, verifyingContract };

  if (primaryType === "Permit" || (toAddress(message.spender) && ("value" in message || "allowed" in message) && "deadline" in message)) {
    const spender = toAddress(message.spender);
    if (spender) {
      if (typeof message.allowed === "boolean") {
        return {
          ...base,
          intent: {
            type: "permit",
            standard: "allowed_flag",
            token: verifyingContract,
            owner: toAddress(message.holder),
            spender,
            amount: message.allowed ? "unlimited" : "0",
            deadline: stringOf(message.expiry),
          },
        };
      }
      return {
        ...base,
        intent: {
          type: "permit",
          standard: "eip2612",
          token: verifyingContract,
          owner: toAddress(message.owner),
          spender,
          amount: amountOf(message.value, false),
          deadline: stringOf(message.deadline),
        },
      };
    }
  }

  const spender = toAddress(message.spender);
  if (spender && (primaryType === "PermitSingle" || primaryType === "PermitBatch" || "details" in message)) {
    const rawDetails = Array.isArray(message.details) ? message.details : [message.details];
    const details = rawDetails.map(permit2Detail);
    if (details.length > 0 && details.every((d) => d !== null)) {
      return {
        ...base,
        intent: {
          type: "signed_allowance",
          verifyingContract,
          spender,
          details: details as { token: Address; amount: Amount; expiration: string }[],
          sigDeadline: stringOf(message.sigDeadline),
        },
      };
    }
  }

  if (spender && (PERMIT2_TRANSFER_TYPES.has(primaryType) || "permitted" in message)) {
    const raw = Array.isArray(message.permitted) ? message.permitted : [message.permitted];
    const entries = raw.map(permitted);
    if (entries.length > 0 && entries.every((e) => e !== null)) {
      return {
        ...base,
        intent: {
          type: "signed_transfer",
          verifyingContract,
          spender,
          permitted: entries as { token: Address; amount: Amount }[],
          deadline: stringOf(message.deadline),
          witness: primaryType.includes("Witness") || "witness" in message,
        },
      };
    }
  }

  const signals = marketplaceSignals(primaryType, message);
  if (signals.length > 0) {
    return { ...base, intent: { type: "marketplace_order", verifyingContract, primaryType, signals } };
  }

  return {
    ...base,
    intent: { type: "typed_data", primaryType, verifyingContract, permitLikeFields: collectPermitLike(message) },
  };
}
