import { describe, expect, it } from "vitest";
import { encodeFunctionData, type Address, type Hex } from "viem";
import { assessSigning, contract4663, evaluateRequest, getChain, QUANTUM_VAULT_V3_ABI, type FirewallContext } from "../src";
import { ACCOUNT, DAY, DRAINER, FRIEND, NOW, SPENDER, USDG_4663 } from "./fixtures";
import { BATCH_ABI, TOKEN_ABI } from "../src/decoder/abis";

const VAULT = contract4663("quantumVault");
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const base: FirewallContext = { chainId: 4663, from: ACCOUNT, mode: "strict", addressBook: [{ address: FRIEND, addedAt: NOW - 2 * DAY }], now: NOW };
const ether = 10n ** 16n;

const send = (action: number, to: Address = ZERO, amount = 0n): Hex =>
  encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "quantumSend", args: [{ action, to, amount, newKey: "0x", expiry: 1n }, "0x"] });
const exit = (to: Address): Hex => encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "requestClassicalExit", args: [to] });
const deposit = encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "deposit" });
const ask = (data: Hex, value = "0", to: Address = VAULT) => evaluateRequest({ kind: "transaction", payload: { to, data, value }, context: base });
const sign = (data: Hex, to: Address = VAULT) => assessSigning({ kind: "transaction", payload: { to, data, value: "0" }, chainId: 4663, origin: "https://app.example.org", from: ACCOUNT });

describe("Quantum Shield on vault calls", () => {
  it("names the vault of config/contracts, and gives it no other power", () => {
    expect(getChain(4663)!.policy.registry).toContainEqual({ address: VAULT, roles: ["vault"], label: "Quantum Vault" });
    const approve = encodeFunctionData({ abi: TOKEN_ABI, functionName: "approve", args: [VAULT, 1n] });
    expect(ask(approve, "0", USDG_4663).reasons.map((r) => r.code)).toEqual(["rule_spender_not_allowed"]);
  });

  it("reads what stays in your own vault as safe", () => {
    const open = encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "open", args: ["0x1234"] });
    expect(ask(open, ether.toString())).toMatchObject({ verdict: "safe", summary: { code: "intent_vault_open", params: { value: ether.toString() } } });
    expect(ask(open).summary.code).toBe("intent_vault_open_empty");
    expect(ask(deposit, ether.toString())).toMatchObject({ verdict: "safe", summary: { code: "intent_vault_deposit" } });
    expect(ask(send(3))).toMatchObject({ verdict: "safe", summary: { code: "intent_vault_cancel_exit" } });
    expect(ask(send(4))).toMatchObject({ verdict: "safe", summary: { code: "intent_vault_rotate" } });
  });

  it("judges a Quantum Transfer by its recipient and amount", () => {
    expect(ask(send(2, FRIEND, ether))).toMatchObject({ verdict: "safe", summary: { code: "intent_vault_send", params: { to: FRIEND, value: ether.toString() } } });
    expect(ask(send(2, DRAINER, ether))).toMatchObject({ verdict: "blocked", reasons: [{ code: "rule_recipient_unknown" }] });
    expect(ask(send(1, FRIEND, ether)).summary.code).toBe("intent_vault_to_vault");
    const other = encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "depositTo", args: [DRAINER] });
    expect(ask(other, ether.toString())).toMatchObject({ verdict: "blocked", summary: { code: "intent_vault_deposit_to", params: { to: DRAINER } } });
  });

  it("stops a request that would hand the whole vault to someone else", () => {
    expect(sign(exit(DRAINER))).toMatchObject({ tone: "blocked", hard: [{ code: "rule_vault_exit_foreign" }] });
    expect(sign(exit(ACCOUNT))).toMatchObject({ tone: "safe", hard: [] });
    expect(ask(exit(FRIEND)).verdict).toBe("safe");
    expect(sign(encodeFunctionData({ abi: QUANTUM_VAULT_V3_ABI, functionName: "executeClassicalExit" })).tone).toBe("attention");
  });

  it("reads nothing into other contracts, unknown actions or batches", () => {
    expect(ask(deposit, "1", SPENDER).summary.code).toBe("intent_contract_call");
    expect(ask(send(9)).summary.code).toBe("intent_contract_call");
    expect(ask(`${deposit}00` as Hex).verdict === "safe" || ask(`${deposit}00` as Hex).summary.code === "intent_contract_call").toBe(true);
    const batch = encodeFunctionData({ abi: BATCH_ABI, functionName: "aggregate", args: [[{ target: VAULT, callData: exit(DRAINER) }]] });
    expect(ask(batch, "0", SPENDER).verdict).toBe("blocked");
  });
});
