import type { Address } from "viem";
import type { CodeParams, NextStepCode, RuleCode, SummaryCode, Verdict } from "../codes";
import type { DecodedPersonalSign } from "../decoder/personalSign";
import type { DecodedTypedData } from "../decoder/typedData";
import type { Amount, BatchIntent, Intent, StealthIntent, VaultIntent } from "../decoder/types";
import { findLookAlike } from "../poisoning";
import { bookEntry, isMature, isSafeSwap, MATURITY_SECONDS, registryEntry } from "./context";
import type { Assessment, Finding, PolicyContext } from "./types";

const LOOKALIKE_MIN_CHARS = 4;

function finding(verdict: Verdict, code: RuleCode, next: NextStepCode, params: CodeParams = {}): Finding {
  return { verdict, reason: { code, params }, next };
}

function summary(code: SummaryCode, params: CodeParams = {}): Assessment["summary"] {
  return { code, params };
}

function amountValue(amount: Amount): bigint | "unlimited" {
  return amount === "unlimited" ? "unlimited" : BigInt(amount);
}

function isAllowedSpender(ctx: PolicyContext, spender: Address): boolean {
  return isSafeSwap(ctx, spender) || registryEntry(ctx, spender, ["spender", "contract"]) !== undefined;
}

/** Transfer recipients: self, matured address book entries, or (normal mode only) small amounts. */
function recipientFindings(ctx: PolicyContext, to: Address, nativeValue: bigint | null, tokenAmount: bigint | "unlimited" | null): Finding[] {
  if (nativeValue === 0n || tokenAmount === 0n) return [finding("safe", "rule_zero_value", "next_review_and_sign")];
  if (ctx.from !== null && to === ctx.from) return [finding("safe", "rule_recipient_self", "next_review_and_sign")];

  const known = [...ctx.book.map((e) => e.address), ...(ctx.from ? [ctx.from] : []), ...ctx.seen];
  const look = findLookAlike(to, known, LOOKALIKE_MIN_CHARS);
  if (look) {
    return [finding("blocked", "rule_recipient_lookalike", "next_check_address", { recipient: to, imitates: look.target })];
  }

  const overLimit = nativeValue !== null && nativeValue > ctx.normalLimitWei;
  const entry = bookEntry(ctx, to);
  if (entry && isMature(ctx, entry)) return [finding("safe", "rule_recipient_mature", "next_review_and_sign", { recipient: to })];
  if (entry) {
    const maturesAt = entry.addedAt + MATURITY_SECONDS;
    if (ctx.mode === "strict") return [finding("blocked", "rule_recipient_not_mature", "next_wait_maturity", { recipient: to, maturesAt })];
    if (overLimit) return [finding("blocked", "rule_normal_limit_exceeded", "next_wait_maturity", { recipient: to, limitWei: ctx.normalLimitWei.toString() })];
    return [finding("attention", "rule_recipient_not_mature", "next_wait_maturity", { recipient: to, maturesAt })];
  }
  if (ctx.mode === "strict") return [finding("blocked", "rule_recipient_unknown", "next_add_to_address_book", { recipient: to })];
  if (overLimit) return [finding("blocked", "rule_normal_limit_exceeded", "next_add_to_address_book", { recipient: to, limitWei: ctx.normalLimitWei.toString() })];
  return [finding("attention", "rule_recipient_unknown", "next_add_to_address_book", { recipient: to })];
}

/** Calls the policy has no specific rule for: only registry, SafeSwap or matured user contracts. */
function contractFindings(ctx: PolicyContext, to: Address): Finding[] {
  if (isSafeSwap(ctx, to) || registryEntry(ctx, to, ["contract"])) return [finding("safe", "rule_contract_allowed", "next_review_and_sign", { contract: to })];
  const entry = bookEntry(ctx, to);
  if (entry && entry.kind === "contract") {
    if (isMature(ctx, entry)) return [finding("safe", "rule_contract_allowed", "next_review_and_sign", { contract: to })];
    return [finding("blocked", "rule_contract_not_mature", "next_wait_maturity", { contract: to, maturesAt: entry.addedAt + MATURITY_SECONDS })];
  }
  return [finding("blocked", "rule_contract_not_allowed", "next_reject", { contract: to })];
}

function approvalFindings(ctx: PolicyContext, spender: Address, amount: Amount): Finding[] {
  const value = amountValue(amount);
  if (value === 0n) return [finding("safe", "rule_approve_zero", "next_review_and_sign")];
  const out: Finding[] = [];
  if (value === "unlimited") out.push(finding("blocked", "rule_unlimited_approval", "next_approve_exact"));
  if (!isAllowedSpender(ctx, spender)) out.push(finding("blocked", "rule_spender_not_allowed", "next_use_safeswap", { spender }));
  if (out.length === 0) out.push(finding("safe", "rule_spender_allowed", "next_review_and_sign", { spender }));
  return out;
}

function permitFindings(ctx: PolicyContext, spender: Address, amounts: readonly Amount[]): Finding[] {
  if (amounts.every((a) => a === "0")) return [finding("safe", "rule_revoke", "next_review_and_sign")];
  const out: Finding[] = [];
  if (amounts.some((a) => a === "unlimited")) out.push(finding("blocked", "rule_unlimited_approval", "next_approve_exact"));
  if (!isAllowedSpender(ctx, spender)) out.push(finding("blocked", "rule_permit_spender_not_allowed", "next_reject", { spender }));
  if (out.length === 0) out.push(finding("safe", "rule_spender_allowed", "next_review_and_sign", { spender }));
  return out;
}

const ACCOUNT_CONTAINERS = new Set(["erc7579_single", "erc7579_batch", "account_execute", "account_execute_batch"]);

function batchAssessment(ctx: PolicyContext, intent: BatchIntent): Assessment {
  const findings: Finding[] = [];
  if (intent.container !== null) {
    if (ACCOUNT_CONTAINERS.has(intent.via) && ctx.from !== null && intent.container === ctx.from) {
      findings.push(finding("safe", "rule_batch_container_self", "next_review_and_sign"));
    } else {
      findings.push(...contractFindings(ctx, intent.container));
    }
  }
  for (const call of intent.calls) findings.push(...assessIntent(ctx, call.intent).findings);
  return { summary: summary("intent_batch", { count: intent.calls.length, via: intent.via }), findings };
}

/**
 * A classical exit empties the whole vault on the wallet's signature alone, so it may only go back to
 * this wallet or to a matured address book entry.
 */
function vaultAssessment(ctx: PolicyContext, intent: VaultIntent): Assessment {
  const { action, to, amount } = intent;
  const s = summary(action === "open" && amount === "0" ? "intent_vault_open_empty" : `intent_vault_${action}`, { vault: intent.vault, value: amount, ...(to ? { to } : {}) });
  switch (action) {
    case "open":
    case "deposit":
    case "cancel_exit":
    case "rotate":
      return { summary: s, findings: [finding("safe", "rule_vault_own", "next_review_and_sign")] };
    case "deposit_to":
    case "send":
    case "to_vault":
      return { summary: s, findings: to === null ? [] : recipientFindings(ctx, to, BigInt(amount), null) };
    case "exit_request": {
      if (to !== null && to === ctx.from) return { summary: s, findings: [finding("safe", "rule_vault_exit_self", "next_review_and_sign")] };
      const entry = to === null ? undefined : bookEntry(ctx, to);
      if (to !== null && entry && isMature(ctx, entry)) return { summary: s, findings: [finding("safe", "rule_recipient_mature", "next_review_and_sign", { recipient: to })] };
      return { summary: s, findings: [finding("blocked", "rule_vault_exit_foreign", "next_reject", to ? { recipient: to } : {})] };
    }
    case "exit_finish":
      return { summary: s, findings: [finding("attention", "rule_vault_exit_finish", "next_check_address")] };
  }
}

/**
 * The fresh address is new by design, so an address book says nothing about it: limits and
 * look-alikes still apply. A registered key decides who can find later payments, so it never passes as safe.
 */
function stealthAssessment(ctx: PolicyContext, intent: StealthIntent): Assessment {
  if (intent.action === "register" || intent.to === null) return { summary: summary("intent_stealth_register"), findings: [finding("attention", "rule_stealth_register", "next_review_and_sign")] };
  const findings = recipientFindings(ctx, intent.to, BigInt(intent.amount), null).map((f) =>
    f.verdict === "attention" && f.reason.code === "rule_recipient_unknown" ? finding("attention", "rule_stealth_fresh", "next_review_and_sign", f.reason.params) : f);
  return { summary: summary("intent_stealth_send", { to: intent.to, value: intent.amount }), findings };
}

export function assessIntent(ctx: PolicyContext, intent: Intent): Assessment {
  switch (intent.type) {
    case "native_transfer": {
      const value = BigInt(intent.value);
      const code = value === 0n ? "intent_native_transfer_zero" : "intent_native_transfer";
      return { summary: summary(code, { to: intent.to, value: intent.value }), findings: recipientFindings(ctx, intent.to, value, null) };
    }
    case "erc20_approve": {
      const code =
        intent.amount === "0" ? "intent_erc20_revoke" : intent.amount === "unlimited" ? "intent_erc20_approve_unlimited" : "intent_erc20_approve";
      return {
        summary: summary(code, { token: intent.token, spender: intent.spender, amount: intent.amount }),
        findings: approvalFindings(ctx, intent.spender, intent.amount),
      };
    }
    case "erc20_increase_allowance": {
      const code = intent.amount === "unlimited" ? "intent_erc20_increase_allowance_unlimited" : "intent_erc20_increase_allowance";
      return {
        summary: summary(code, { token: intent.token, spender: intent.spender, amount: intent.amount }),
        findings: approvalFindings(ctx, intent.spender, intent.amount),
      };
    }
    case "erc20_transfer":
      return {
        summary: summary("intent_erc20_transfer", { token: intent.token, to: intent.to, amount: intent.amount }),
        findings: recipientFindings(ctx, intent.to, null, amountValue(intent.amount)),
      };
    case "transfer_from": {
      const params = { token: intent.token, from: intent.from, to: intent.to, amountOrId: intent.amountOrId };
      if (ctx.from !== null && intent.from === ctx.from) {
        return { summary: summary("intent_transfer_from", params), findings: [finding("blocked", "rule_transfer_from_self", "next_reject")] };
      }
      return { summary: summary("intent_transfer_from", params), findings: recipientFindings(ctx, intent.to, null, null) };
    }
    case "nft_set_approval_for_all": {
      if (!intent.approved) {
        return {
          summary: summary("intent_nft_revoke_all", { token: intent.token, operator: intent.operator }),
          findings: [finding("safe", "rule_revoke", "next_review_and_sign")],
        };
      }
      const allowed = registryEntry(ctx, intent.operator, ["operator"]) !== undefined;
      return {
        summary: summary("intent_nft_approve_all", { token: intent.token, operator: intent.operator }),
        findings: [
          allowed
            ? finding("attention", "rule_operator_registry_timelock", "next_wait_maturity", { operator: intent.operator })
            : finding("blocked", "rule_operator_not_registry", "next_use_registry_operator", { operator: intent.operator }),
        ],
      };
    }
    case "nft_safe_transfer_from":
      return {
        summary: summary("intent_nft_transfer", { token: intent.token, to: intent.to, tokenId: intent.tokenId }),
        findings: recipientFindings(ctx, intent.to, null, null),
      };
    case "allowance_approve": {
      const code =
        intent.amount === "0" ? "intent_allowance_revoke" : intent.amount === "unlimited" ? "intent_allowance_approve_unlimited" : "intent_allowance_approve";
      return {
        summary: summary(code, { token: intent.token, spender: intent.spender, amount: intent.amount }),
        findings: approvalFindings(ctx, intent.spender, intent.amount),
      };
    }
    case "allowance_lockdown":
      return { summary: summary("intent_allowance_revoke", { count: intent.pairs.length }), findings: [finding("safe", "rule_revoke", "next_review_and_sign")] };
    case "batch":
      return batchAssessment(ctx, intent);
    case "contract_call":
      return {
        summary: summary("intent_contract_call", { to: intent.to, value: intent.value, ...(intent.selector ? { selector: intent.selector } : {}) }),
        findings: contractFindings(ctx, intent.to),
      };
    case "vault":
      return vaultAssessment(ctx, intent);
    case "stealth":
      return stealthAssessment(ctx, intent);
    case "contract_deploy":
      return { summary: summary("intent_contract_deploy", { value: intent.value }), findings: [finding("blocked", "rule_contract_deploy", "next_reject")] };
    case "delegatecall":
      return { summary: summary("intent_delegatecall", { target: intent.target }), findings: [finding("blocked", "rule_delegatecall", "next_reject", { target: intent.target })] };
    case "permit": {
      const code = intent.amount === "0" ? "intent_permit_revoke" : intent.amount === "unlimited" ? "intent_permit_unlimited" : "intent_permit";
      return {
        summary: summary(code, { spender: intent.spender, amount: intent.amount, ...(intent.token ? { token: intent.token } : {}) }),
        findings: permitFindings(ctx, intent.spender, [intent.amount]),
      };
    }
    case "signed_allowance":
      return {
        summary: summary("intent_signed_allowance", { spender: intent.spender, count: intent.details.length }),
        findings: permitFindings(ctx, intent.spender, intent.details.map((d) => d.amount)),
      };
    case "signed_transfer":
      return {
        summary: summary("intent_signed_transfer", { spender: intent.spender, count: intent.permitted.length, witness: intent.witness }),
        findings: permitFindings(ctx, intent.spender, intent.permitted.map((p) => p.amount)),
      };
    case "marketplace_order": {
      const allowed = intent.verifyingContract !== null && registryEntry(ctx, intent.verifyingContract, ["contract", "operator"]) !== undefined;
      return {
        summary: summary("intent_marketplace_order", intent.verifyingContract ? { contract: intent.verifyingContract } : {}),
        findings: [
          allowed
            ? finding("attention", "rule_marketplace_order", "next_review_and_sign")
            : finding("blocked", "rule_marketplace_order", "next_reject"),
        ],
      };
    }
    case "typed_data":
      return {
        summary: summary("intent_typed_data", { primaryType: intent.primaryType }),
        findings: [
          intent.permitLikeFields.length > 0
            ? finding("blocked", "rule_typed_data_permit_like", "next_reject", { fields: intent.permitLikeFields.join(", ") })
            : finding("attention", "rule_typed_data_unverified", "next_review_and_sign"),
        ],
      };
    case "siwe":
      return { summary: summary("intent_siwe", { domain: intent.domain }), findings: [] };
    case "message":
      return { summary: summary("intent_message"), findings: [finding("safe", "rule_readable_message", "next_review_and_sign")] };
    case "blind_signature":
      return {
        summary: summary("intent_blind_signature", { bytes: intent.bytes }),
        findings: [finding("blocked", "rule_blind_signature", "next_ask_readable_message")],
      };
    case "delegation_7702":
      return delegationAssessment(ctx, intent);
    case "malformed":
      return {
        summary: summary("intent_malformed", { reason: intent.reason }),
        findings: [finding("blocked", "rule_malformed_request", "next_fix_request", { reason: intent.reason })],
      };
  }
}

function delegationAssessment(ctx: PolicyContext, intent: Extract<Intent, { type: "delegation_7702" }>): Assessment {
  if (intent.revoke) return { summary: summary("intent_undelegate_7702"), findings: [finding("safe", "rule_delegate_revoke", "next_review_and_sign")] };
  const s = summary("intent_delegate_7702", { delegate: intent.delegate });
  if (intent.chainId !== 0 && intent.chainId !== ctx.chainId) {
    return { summary: s, findings: [finding("blocked", "rule_chain_mismatch", "next_reject", { expected: ctx.chainId, got: intent.chainId })] };
  }
  const known = ctx.knownDelegates.find((d) => d.address === intent.delegate);
  if (!known) return { summary: s, findings: [finding("blocked", "rule_delegate_unknown", "next_reject", { delegate: intent.delegate })] };
  const findings = [finding("attention", "rule_delegate_known", "next_check_delegate", { delegate: intent.delegate, label: known.label })];
  if (intent.chainId === 0) findings.push(finding("attention", "rule_authorization_all_chains", "next_check_delegate"));
  return { summary: s, findings };
}

export function assessTypedData(ctx: PolicyContext, decoded: DecodedTypedData): Assessment {
  const base = assessIntent(ctx, decoded.intent);
  if (decoded.domainChainId !== null && decoded.domainChainId !== ctx.chainId) {
    return {
      summary: base.summary,
      findings: [finding("blocked", "rule_chain_mismatch", "next_reject", { expected: ctx.chainId, got: decoded.domainChainId }), ...base.findings],
    };
  }
  return base;
}

function splitAuthority(authority: string): { host: string; port: string | null } {
  const at = authority.lastIndexOf("@");
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
  const match = /^(.*?)(?::([0-9]+))?$/.exec(hostPort);
  return { host: (match?.[1] ?? hostPort).toLowerCase(), port: match?.[2] ?? null };
}

export function assessPersonalSign(ctx: PolicyContext, decoded: DecodedPersonalSign): Assessment {
  const base = assessIntent(ctx, decoded.intent);
  if (decoded.siweMalformed) {
    return { summary: base.summary, findings: [finding("attention", "rule_siwe_malformed", "next_verify_domain")] };
  }
  if (decoded.intent.type !== "siwe" || decoded.siwe === null) return base;

  const siwe = decoded.siwe;
  const findings: Finding[] = [];
  if (ctx.originHost === null) {
    findings.push(finding("attention", "rule_siwe_origin_unknown", "next_verify_domain", { domain: siwe.domain }));
  } else {
    const { host, port } = splitAuthority(siwe.domain);
    const portMismatch = port !== null && ctx.originPort !== null && port !== ctx.originPort;
    if (host !== ctx.originHost || portMismatch) {
      findings.push(finding("blocked", "rule_siwe_domain_mismatch", "next_verify_domain", { domain: siwe.domain, origin: ctx.originHost }));
    } else {
      findings.push(finding("safe", "rule_siwe_domain_match", "next_review_and_sign", { domain: siwe.domain }));
    }
  }
  if (ctx.from !== null && siwe.address !== null && siwe.address !== ctx.from) {
    findings.push(finding("attention", "rule_siwe_address_mismatch", "next_verify_domain"));
  }
  if (siwe.chainId !== null && siwe.chainId !== ctx.chainId) {
    findings.push(finding("attention", "rule_siwe_chain_mismatch", "next_verify_domain", { expected: ctx.chainId, got: siwe.chainId }));
  }
  if (siwe.expirationTime !== null) {
    const expires = Date.parse(siwe.expirationTime);
    if (!Number.isNaN(expires) && expires / 1000 < ctx.now) findings.push(finding("attention", "rule_siwe_expired", "next_verify_domain"));
  }
  return { summary: base.summary, findings };
}
