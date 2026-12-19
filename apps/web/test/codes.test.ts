import { describe as suite, expect, it } from "vitest";
import { evaluateRequest } from "@qi/core";
import { describe } from "../src/app/codes";
import { SHIELD_RESULT } from "../src/screens/samples";

const SPENDER = "7a3f0000000000000000000000000000000091c2";
const unlimited = evaluateRequest({
  kind: "transaction",
  payload: { to: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", data: `0x095ea7b3000000000000000000000000${SPENDER}${"f".repeat(64)}`, value: "0" },
  context: { chainId: 4663, origin: "https://qiwallet.tech", mode: "strict", addressBook: [] },
});

suite("plain words", () => {
  it("keeps every letter of a sentence", () => {
    expect(describe(unlimited.summary.code, unlimited.summary.params)).toBe("Lets 0x7A3f…91C2 move all of this token, now and later.");
    expect(describe(unlimited.nextStep.code, unlimited.nextStep.params)).toBe("Approve the exact amount instead.");
  });

  it("shows the engine's own answer in the landing phone", () => {
    expect(unlimited).toMatchObject(SHIELD_RESULT);
  });

  it("writes a native amount in ETH, not in wei", () => {
    expect(describe("intent_native_transfer", { to: `0x${SPENDER}`, value: "1000000000000000" })).toBe("Sends 0.001 ETH to 0x7a3f…91c2.");
  });

  it("drops an empty bracket when a figure is missing", () => {
    expect(describe("check_holders_indexing")).toBe("Holder data is still being indexed");
    expect(describe("check_holders_indexing", { progress: 40 })).toBe("Holder data is still being indexed (40%)");
  });
});
