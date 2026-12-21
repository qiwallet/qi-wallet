import type { CodeRef, RuleCode, Verdict } from "../codes";
import { evaluateRequest } from "./evaluate";
import type { AddressBookInput, DecodeResult, RequestKind } from "./types";

/**
 * Shield rules that stop a signature made with an ordinary account key while Quantum Shield is on.
 * The account-level rules that deny unknown contracts and new recipients are left out: they are
 * written for the Qi account's on-chain policy and are shown as attention here.
 */
export const SIGNING_HARD_RULES: ReadonlySet<RuleCode> = new Set<RuleCode>([
  "rule_unlimited_approval",
  "rule_operator_not_registry",
  "rule_permit_spender_not_allowed",
  "rule_typed_data_permit_like",
  "rule_marketplace_order",
  "rule_transfer_from_self",
  "rule_delegatecall",
  "rule_delegate_unknown",
  "rule_authorization_all_chains",
  "rule_blind_signature",
  "rule_chain_mismatch",
  "rule_malformed_request",
  "rule_recipient_lookalike",
  "rule_vault_exit_foreign",
  "rule_siwe_domain_mismatch",
  "rule_siwe_address_mismatch",
  "rule_siwe_chain_mismatch",
]);

export interface SigningRequest {
  kind: RequestKind;
  payload: unknown;
  chainId: number;
  origin: string;
  from: string;
  addressBook?: AddressBookInput[];
  /** See FirewallContext.seen. */
  seen?: string[];
}

export interface SigningVerdict {
  result: DecodeResult;
  /** What the signing screen shows: blocked only when a hard rule fired. */
  tone: Verdict;
  hard: CodeRef<RuleCode>[];
}

/** The verdict a signing screen shows and enforces for an ordinary account. */
export function assessSigning(request: SigningRequest): SigningVerdict {
  const result = evaluateRequest({
    kind: request.kind,
    payload: request.payload,
    context: { chainId: request.chainId, origin: request.origin, mode: "normal", from: request.from, addressBook: request.addressBook ?? [], seen: request.seen ?? [] },
  });
  const hard = result.reasons.filter((r) => SIGNING_HARD_RULES.has(r.code));
  return { result, hard, tone: hard.length > 0 ? "blocked" : result.verdict === "blocked" ? "attention" : result.verdict };
}
