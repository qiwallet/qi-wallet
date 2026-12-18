import type { DecodeResult } from "@qi/core";

/** What Quantum Shield answers for the app's own "Unlimited approval" example; test/codes.test.ts compares it with the engine. */
export const SHIELD_RESULT: Pick<DecodeResult, "verdict" | "summary" | "reasons" | "nextStep"> = {
  verdict: "blocked",
  summary: {
    code: "intent_erc20_approve_unlimited",
    params: { token: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", spender: "0x7A3f0000000000000000000000000000000091C2", amount: "unlimited" },
  },
  reasons: [
    { code: "rule_unlimited_approval", params: {} },
    { code: "rule_spender_not_allowed", params: { spender: "0x7A3f0000000000000000000000000000000091C2" } },
  ],
  nextStep: { code: "next_approve_exact", params: {} },
};
