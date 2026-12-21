import { describe, expect, it } from "vitest";
import { encodeFunctionData, getAddress, type Address } from "viem";
import { assessSigning, evaluateRequest } from "../src";
import { TOKEN_ABI } from "../src/decoder/abis";
import { ACCOUNT, USDG_4663 } from "./fixtures";

const PAID: Address = getAddress("0x9f2a41c07be3d5a6e1f4c8b20d7e93a1c56b8e04");
const POISON: Address = getAddress(`0x9f2a41${"7".repeat(28)}6b8e04`);
const ask = (to: Address, seen: string[] = []) =>
  assessSigning({ kind: "transaction", payload: { to, value: "1000000000000000", data: "0x" }, chainId: 4663, origin: "https://app.example.org", from: ACCOUNT, seen });

describe("Poison Guard: look-alikes of addresses this wallet used before", () => {
  it("blocks a copy of an address you paid, even when it is not a contact", () => {
    expect(ask(POISON).hard).toEqual([]);
    expect(ask(POISON, [PAID])).toMatchObject({ tone: "blocked", hard: [{ code: "rule_recipient_lookalike", params: { recipient: POISON, imitates: PAID } }] });
  });

  it("also reads token transfers", () => {
    const data = encodeFunctionData({ abi: TOKEN_ABI, functionName: "transfer", args: [POISON, 5n] });
    const r = evaluateRequest({ kind: "transaction", payload: { to: USDG_4663, data, value: "0" }, context: { chainId: 4663, mode: "normal", from: ACCOUNT, seen: [PAID.toLowerCase()] } });
    expect(r.reasons[0]?.code).toBe("rule_recipient_lookalike");
  });

  it("never trusts an address only because it was seen", () => {
    expect(ask(PAID, [PAID]).result.reasons.map((r) => r.code)).toEqual(["rule_recipient_unknown"]);
    expect(ask(POISON, ["not an address", ""]).hard).toEqual([]);
  });
});
