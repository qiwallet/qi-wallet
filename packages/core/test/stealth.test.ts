import { describe, expect, it } from "vitest";
import { encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import { assessSigning, contract4663, evaluateRequest, getChain, type FirewallContext } from "../src";
import { BATCH_ABI, TOKEN_ABI } from "../src/decoder/abis";
import { ACCOUNT, DAY, DRAINER, FRIEND, NOW, SPENDER, USDG_4663 } from "./fixtures";

const ANNOUNCER = contract4663("erc5564Announcer");
const REGISTRY = contract4663("erc6538Registry");
const MULTICALL3 = getChain(4663)!.multicall3;
const FRESH: Address = "0x1111111111111111111111111111111111111111";
const ether = 10n ** 15n;
const ABI = parseAbi(["function registerKeys(uint256,bytes)", "function registerKeysOnBehalf(address,uint256,bytes,bytes)", "function announce(uint256,address,bytes,bytes)"]);

type Call = { target: Address; allowFailure: boolean; value: bigint; callData: Hex };
const announce = (to: Address): Hex => encodeFunctionData({ abi: ABI, functionName: "announce", args: [3n, to, "0x02", "0xab"] });
const pay: Call = { target: FRESH, allowFailure: false, value: ether, callData: "0x" };
const note: Call = { target: ANNOUNCER, allowFailure: false, value: 0n, callData: announce(FRESH) };
const batch = (calls: Call[]): Hex => encodeFunctionData({ abi: BATCH_ABI, functionName: "aggregate3Value", args: [calls] });
const payload = (data: Hex, to: Address) => ({ to, data, value: ether.toString() });
const context: FirewallContext = { chainId: 4663, from: ACCOUNT, mode: "normal", addressBook: [{ address: FRIEND, addedAt: NOW - 2 * DAY }], now: NOW };
const ask = (data: Hex, to: Address = MULTICALL3, extra: Partial<FirewallContext> = {}) => evaluateRequest({ kind: "transaction", payload: payload(data, to), context: { ...context, ...extra } });

describe("Quantum Shield on private payments", () => {
  it("reads a payment with its announcement as one private transfer", () => {
    expect(ask(batch([pay, note]))).toMatchObject({ verdict: "attention", summary: { code: "intent_stealth_send", params: { to: FRESH, value: ether.toString() } }, reasons: [{ code: "rule_stealth_fresh" }] });
    expect(assessSigning({ kind: "transaction", payload: payload(batch([pay, note]), MULTICALL3), chainId: 4663, origin: "https://app.example.org", from: ACCOUNT })).toMatchObject({ tone: "attention", hard: [] });
  });

  it("keeps the transfer limits", () => {
    expect(ask(batch([{ ...pay, value: 10n ** 18n }, note]))).toMatchObject({ verdict: "blocked", reasons: [{ code: "rule_normal_limit_exceeded" }] });
    expect(ask(batch([pay, note]), MULTICALL3, { mode: "strict" }).verdict).toBe("blocked");
  });

  it("never hides anything else behind the private payment", () => {
    const drain = encodeFunctionData({ abi: TOKEN_ABI, functionName: "approve", args: [DRAINER, 2n ** 256n - 1n] });
    const others: Call[][] = [
      [pay, note, { ...pay, target: DRAINER }],
      [{ ...pay, target: DRAINER }, note],
      [{ ...pay, target: USDG_4663, callData: drain }, { ...note, callData: announce(USDG_4663) }],
      [pay, { ...note, target: SPENDER }],
      [pay, { ...note, value: 1n }],
      [{ ...pay, allowFailure: true }, note],
      [note, pay],
      [pay],
    ];
    for (const calls of others) expect(ask(batch(calls)).summary.code).toBe("intent_batch");
    expect(ask(batch([pay, note]), SPENDER).summary.code).toBe("intent_batch");
  });

  it("always asks for attention before a key for private receiving changes", () => {
    const register = encodeFunctionData({ abi: ABI, functionName: "registerKeys", args: [3n, "0x02"] });
    const request = { kind: "transaction", context, payload: { to: REGISTRY, data: register, value: "0" } } as const;
    expect(evaluateRequest(request)).toMatchObject({ verdict: "attention", summary: { code: "intent_stealth_register" }, reasons: [{ code: "rule_stealth_register" }] });
    expect(evaluateRequest({ ...request, payload: { ...request.payload, to: SPENDER } }).summary.code).toBe("intent_contract_call");
    expect(ask(encodeFunctionData({ abi: ABI, functionName: "registerKeysOnBehalf", args: [FRIEND, 3n, "0x02", "0x"] }), REGISTRY).summary.code).toBe("intent_contract_call");
  });
});
