import { evaluateRequest, type DecodeResult, type RequestKind } from "@qi/core";
import { seenAddresses } from "../lib/seen";
import { addressBook } from "../lib/state";
import { persisted, store } from "../lib/store";
import { CHAIN } from "../lib/wallet";

export type Mode = "strict" | "normal";

export type Classified = { kind: RequestKind; payload: unknown };

export const shieldDraft = store<{ kind: RequestKind; text: string } | null>(null);

export const shieldOn = persisted<boolean>("qi-shield-on", true);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseMaybe(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

function fromRpc(o: Record<string, unknown>): Classified | null {
  const method = typeof o.method === "string" ? o.method : "";
  const params = Array.isArray(o.params) ? o.params : [];
  if (method === "eth_sendTransaction") return { kind: "transaction", payload: params[0] };
  if (method.startsWith("eth_signTypedData")) return { kind: "typedData", payload: parseMaybe(params.find((p) => isObj(parseMaybe(p)))) };
  if (method === "personal_sign") return { kind: "personalSign", payload: params[0] };
  return null;
}

export function classify(input: string): Classified | null {
  const text = input.trim();
  if (!text) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: "personalSign", payload: text };
  }
  if (typeof value === "string") return { kind: "personalSign", payload: value };
  if (!isObj(value)) return null;
  if (typeof value.method === "string") return fromRpc(value);
  if ("types" in value || "primaryType" in value || "domain" in value) return { kind: "typedData", payload: value };
  if ("to" in value || "data" in value) return { kind: "transaction", payload: value };
  if ("address" in value && "chainId" in value) return { kind: "authorization", payload: value };
  return null;
}

export function evaluate(kind: RequestKind, payload: unknown, mode: Mode, from: string | null): DecodeResult {
  return evaluateRequest({
    kind,
    payload,
    context: {
      chainId: CHAIN.id,
      origin: window.location.origin,
      mode,
      from: from ?? undefined,
      addressBook: addressBook.get().map((c) => ({ address: c.address, addedAt: c.addedAt, label: c.label })),
      seen: seenAddresses(),
    },
  });
}
