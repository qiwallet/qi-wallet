import type { CodeRef, RuleCode, Verdict } from "../codes";
import { decodeAuthorization } from "../decoder/authorization";
import { decodePersonalSign } from "../decoder/personalSign";
import { decodeTransaction, type TransactionPayload } from "../decoder/transaction";
import { decodeStealthPayment, decodeStealthRegister } from "../decoder/stealth";
import { decodeVaultCall } from "../decoder/vault";
import { decodeTypedData } from "../decoder/typedData";
import type { Intent } from "../decoder/types";
import { getChain } from "../chains";
import { buildContext, registryEntry } from "./context";
import { assessIntent, assessPersonalSign, assessTypedData } from "./rules";
import type { Assessment, DecodeResult, Finding, FirewallRequest, PolicyContext } from "./types";

const RANK: Record<Verdict, number> = { safe: 0, attention: 1, blocked: 2 };

function finalize(intent: Intent, assessment: Assessment): DecodeResult {
  // Deny by default: an assessment that produced no finding is treated as blocked.
  const findings: Finding[] =
    assessment.findings.length > 0
      ? assessment.findings
      : [{ verdict: "blocked", reason: { code: "rule_malformed_request", params: {} }, next: "next_reject" }];

  const ordered = [...findings].sort((a, b) => RANK[b.verdict] - RANK[a.verdict]);
  const worst = ordered[0]!;
  const verdict = worst.verdict;

  const seen = new Set<string>();
  const reasons: CodeRef<RuleCode>[] = [];
  for (const f of ordered) {
    if (verdict !== "safe" && f.verdict === "safe") continue;
    const key = `${f.reason.code}:${JSON.stringify(f.reason.params)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    reasons.push(f.reason);
  }

  return {
    intent,
    summary: assessment.summary,
    verdict,
    reasons,
    nextStep: { code: verdict === "safe" ? "next_review_and_sign" : worst.next, params: {} },
  };
}

/** Puts direct calls to our registered contracts into plain terms. Calls nested in another batch stay unknown contract calls. */
function readOwn(ctx: PolicyContext, payload: TransactionPayload, intent: Intent): Intent {
  if (typeof payload.data !== "string") return intent;
  const data = payload.data.toLowerCase() as `0x${string}`;
  if (intent.type === "contract_call") {
    if (registryEntry(ctx, intent.to, ["vault"])) return decodeVaultCall(intent.to, data, intent.value) ?? intent;
    if (registryEntry(ctx, intent.to, ["stealth_registry"]) && intent.value === "0") return decodeStealthRegister(data) ?? intent;
  }
  const announcer = ctx.registry.find((e) => e.roles.includes("stealth_announcer"))?.address;
  if (intent.type === "batch" && announcer && intent.container === getChain(ctx.chainId)?.multicall3) return decodeStealthPayment(announcer, data) ?? intent;
  return intent;
}

/**
 * Client-side mirror of the on-chain policy: decodes the request, applies the firewall rules and
 * returns the verdict, reasons and next safe step. Pure and synchronous; never throws.
 */
export function evaluateRequest(request: FirewallRequest): DecodeResult {
  const ctx = buildContext(request.context);
  switch (request.kind) {
    case "transaction": {
      const payload = (typeof request.payload === "object" && request.payload !== null ? request.payload : {}) as TransactionPayload;
      const decoded = decodeTransaction(payload);
      const intent = readOwn(ctx, payload, decoded.intent);
      return finalize(intent, assessIntent(ctx, intent));
    }
    case "typedData": {
      const decoded = decodeTypedData(request.payload);
      return finalize(decoded.intent, assessTypedData(ctx, decoded));
    }
    case "personalSign": {
      const decoded = decodePersonalSign(request.payload);
      return finalize(decoded.intent, assessPersonalSign(ctx, decoded));
    }
    case "authorization": {
      const intent = decodeAuthorization(request.payload);
      return finalize(intent, assessIntent(ctx, intent));
    }
    default: {
      const intent: Intent = { type: "malformed", reason: "kind" };
      return finalize(intent, assessIntent(ctx, intent));
    }
  }
}
