import { describe, expect, it } from "vitest";
import { encodeFunctionData, encodePacked, numberToHex, pad, stringToHex } from "viem";
import { evaluateRequest, type FirewallContext } from "../src";
import { BATCH_ABI, PERMIT2_ABI, TOKEN_ABI } from "../src/decoder/abis";
import {
  ACCOUNT,
  DAY,
  DRAINER,
  FRIEND,
  FRIEND_LOOKALIKE,
  MAX_UINT160,
  MAX_UINT256,
  NFT,
  NOW,
  PERMIT2,
  SAFESWAP,
  SIMPLE_7702,
  SPENDER,
  USDG_4663,
} from "./fixtures";
import { erc2612, permitSingle, SIWE_TEXT } from "./samples";

const base: FirewallContext = {
  chainId: 4663,
  from: ACCOUNT,
  origin: "https://app.example.org",
  mode: "strict",
  addressBook: [{ address: FRIEND, addedAt: NOW - 2 * DAY, label: "friend" }],
  now: NOW,
};

const withSafeSwap: FirewallContext = { ...base, safeSwap: [SAFESWAP] };

function tx(to: string, data: string, value = "0", context: FirewallContext = base) {
  return evaluateRequest({ kind: "transaction", payload: { to, data, value }, context });
}

const approve = (spender: `0x${string}`, amount: bigint) => encodeFunctionData({ abi: TOKEN_ABI, functionName: "approve", args: [spender, amount] });
const transfer = (to: `0x${string}`, amount: bigint) => encodeFunctionData({ abi: TOKEN_ABI, functionName: "transfer", args: [to, amount] });
const codes = (r: { reasons: { code: string }[] }) => r.reasons.map((x) => x.code);

describe("firewall: the attacks it must refuse", () => {
  it("blocks an unlimited approve with the exact shape of the api contract", () => {
    const r = tx(USDG_4663, approve(DRAINER, MAX_UINT256));
    expect(r.intent).toEqual({ type: "erc20_approve", token: USDG_4663, spender: DRAINER, amount: "unlimited" });
    expect(r.summary.code).toBe("intent_erc20_approve_unlimited");
    expect(r.summary.params.spender).toBe(DRAINER);
    expect(r.verdict).toBe("blocked");
    expect(r.reasons[0]).toEqual({ code: "rule_unlimited_approval", params: {} });
    expect(r.nextStep).toEqual({ code: "next_approve_exact", params: {} });
  });

  it("blocks unlimited even to an allowed spender, and allows an exact amount to SafeSwap", () => {
    expect(tx(USDG_4663, approve(SAFESWAP, MAX_UINT256), "0", withSafeSwap).verdict).toBe("blocked");
    const exact = tx(USDG_4663, approve(SAFESWAP, 5_000_000n), "0", withSafeSwap);
    expect(exact.verdict).toBe("safe");
    expect(exact.nextStep.code).toBe("next_review_and_sign");
  });

  it("blocks an exact approve to a spender outside SafeSwap and the registry", () => {
    const r = tx(USDG_4663, approve(SPENDER, 1n));
    expect(r.verdict).toBe("blocked");
    expect(codes(r)).toEqual(["rule_spender_not_allowed"]);
    expect(r.nextStep.code).toBe("next_use_safeswap");
  });

  it("allows approve 0 to anyone", () => {
    const r = tx(USDG_4663, approve(DRAINER, 0n));
    expect(r.verdict).toBe("safe");
    expect(r.summary.code).toBe("intent_erc20_revoke");
  });

  it("blocks setApprovalForAll unless the operator is a registry operator", () => {
    const data = encodeFunctionData({ abi: TOKEN_ABI, functionName: "setApprovalForAll", args: [DRAINER, true] });
    const blocked = tx(NFT, data);
    expect(blocked.verdict).toBe("blocked");
    expect(codes(blocked)).toEqual(["rule_operator_not_registry"]);
    const registry = tx(NFT, data, "0", { ...base, registry: [{ address: DRAINER, roles: ["operator"] }] });
    expect(registry.verdict).toBe("attention");
    const revoke = tx(NFT, encodeFunctionData({ abi: TOKEN_ABI, functionName: "setApprovalForAll", args: [DRAINER, false] }));
    expect(revoke.verdict).toBe("safe");
  });

  it("blocks allowance-contract phishing: on-chain approve and signed PermitSingle", () => {
    const onchain = tx(PERMIT2, encodeFunctionData({ abi: PERMIT2_ABI, functionName: "approve", args: [USDG_4663, DRAINER, MAX_UINT160, 1_900_000_000] }));
    expect(onchain.verdict).toBe("blocked");
    expect(codes(onchain)).toEqual(["rule_unlimited_approval", "rule_spender_not_allowed"]);

    const signed = evaluateRequest({ kind: "typedData", payload: permitSingle(DRAINER, "1000000"), context: base });
    expect(signed.verdict).toBe("blocked");
    expect(codes(signed)).toEqual(["rule_permit_spender_not_allowed"]);
  });

  it("blocks an EIP-2612 permit to an unknown spender and allows a zero permit", () => {
    const r = evaluateRequest({ kind: "typedData", payload: erc2612(DRAINER, MAX_UINT256.toString()), context: base });
    expect(r.verdict).toBe("blocked");
    expect(codes(r)).toEqual(["rule_unlimited_approval", "rule_permit_spender_not_allowed"]);
    expect(evaluateRequest({ kind: "typedData", payload: erc2612(DRAINER, "0"), context: base }).verdict).toBe("safe");
  });

  it("blocks typed data signed for another chain", () => {
    const r = evaluateRequest({ kind: "typedData", payload: erc2612(SAFESWAP, "5", 1), context: withSafeSwap });
    expect(r.verdict).toBe("blocked");
    expect(r.reasons[0]).toEqual({ code: "rule_chain_mismatch", params: { expected: 4663, got: 1 } });
  });

  it("blocks a transfer to an address that imitates an address book entry", () => {
    const r = tx(USDG_4663, transfer(FRIEND_LOOKALIKE, 1_000_000n));
    expect(r.verdict).toBe("blocked");
    expect(r.reasons[0]).toEqual({ code: "rule_recipient_lookalike", params: { recipient: FRIEND_LOOKALIKE, imitates: FRIEND } });
    expect(r.nextStep.code).toBe("next_check_address");
  });

  it("blocks EIP-7702 delegation to an unknown contract and flags a known one", () => {
    const drainer = evaluateRequest({ kind: "authorization", payload: { address: DRAINER, chainId: 4663, nonce: 0 }, context: base });
    expect(drainer.verdict).toBe("blocked");
    expect(codes(drainer)).toEqual(["rule_delegate_unknown"]);

    const known = evaluateRequest({ kind: "authorization", payload: { address: SIMPLE_7702, chainId: 0, nonce: 0 }, context: base });
    expect(known.verdict).toBe("attention");
    expect(codes(known)).toEqual(["rule_delegate_known", "rule_authorization_all_chains"]);
    expect(known.reasons[0]?.params.label).toBe("reference 7702 account");

    const revoke = evaluateRequest({ kind: "authorization", payload: { address: "0x0000000000000000000000000000000000000000", chainId: 4663, nonce: 1 }, context: base });
    expect(revoke.verdict).toBe("safe");
  });

  it("blocks a transfer to a new address in strict mode", () => {
    const native = tx(SPENDER, "0x", "1000");
    expect(native.verdict).toBe("blocked");
    expect(codes(native)).toEqual(["rule_recipient_unknown"]);
    expect(native.nextStep.code).toBe("next_add_to_address_book");
    expect(tx(USDG_4663, transfer(SPENDER, 1n)).verdict).toBe("blocked");
  });

  it("blocks blind hex signatures", () => {
    const r = evaluateRequest({ kind: "personalSign", payload: "0x4f3c2a1b9e8d7c6b5a49382716f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3", context: base });
    expect(r.verdict).toBe("blocked");
    expect(r.nextStep.code).toBe("next_ask_readable_message");
  });

  it("blocks a sign-in message whose domain differs from the connected origin", () => {
    const r = evaluateRequest({ kind: "personalSign", payload: stringToHex(SIWE_TEXT), context: { ...base, origin: "https://app-example.org" } });
    expect(r.verdict).toBe("blocked");
    expect(r.reasons[0]).toEqual({ code: "rule_siwe_domain_mismatch", params: { domain: "app.example.org", origin: "app-example.org" } });
  });

  it("blocks delegatecall execution, deployments and unknown contract calls", () => {
    const dc = encodeFunctionData({
      abi: BATCH_ABI,
      functionName: "execute",
      args: [pad(numberToHex(0xff, { size: 1 }), { dir: "right", size: 32 }), DRAINER],
    });
    expect(codes(tx(ACCOUNT, dc))).toEqual(["rule_delegatecall"]);
    expect(codes(evaluateRequest({ kind: "transaction", payload: { data: "0x6080" }, context: base }))).toEqual(["rule_contract_deploy"]);
    expect(codes(tx(SPENDER, "0xa1b2c3d4"))).toEqual(["rule_contract_not_allowed"]);
  });

  it("blocks transferFrom out of the account itself", () => {
    const data = encodeFunctionData({ abi: TOKEN_ABI, functionName: "transferFrom", args: [ACCOUNT, FRIEND, 1n] });
    expect(codes(tx(USDG_4663, data))).toEqual(["rule_transfer_from_self"]);
  });
});

describe("firewall: what it lets through", () => {
  it("allows transfers to matured address book entries and to self", () => {
    expect(tx(USDG_4663, transfer(FRIEND, 10n)).verdict).toBe("safe");
    expect(tx(FRIEND, "0x", "5").verdict).toBe("safe");
    expect(tx(ACCOUNT, "0x", "5").verdict).toBe("safe");
  });

  it("holds entries younger than 24 hours: blocked in strict, attention in normal", () => {
    const young: FirewallContext = { ...base, addressBook: [{ address: SPENDER, addedAt: NOW - 3600 }] };
    const strict = tx(SPENDER, "0x", "5", young);
    expect(strict.verdict).toBe("blocked");
    expect(strict.reasons[0]).toEqual({ code: "rule_recipient_not_mature", params: { recipient: SPENDER, maturesAt: NOW - 3600 + DAY } });
    expect(tx(SPENDER, "0x", "5", { ...young, mode: "normal" }).verdict).toBe("attention");
  });

  it("accepts millisecond and ISO timestamps in the address book", () => {
    const ms: FirewallContext = { ...base, addressBook: [{ address: SPENDER, addedAt: (NOW - 2 * DAY) * 1000 }] };
    expect(tx(SPENDER, "0x", "5", ms).verdict).toBe("safe");
    const iso: FirewallContext = { ...base, addressBook: [{ address: SPENDER, addedAt: new Date((NOW - 2 * DAY) * 1000).toISOString() }] };
    expect(tx(SPENDER, "0x", "5", iso).verdict).toBe("safe");
  });

  it("allows small amounts to new addresses in normal mode, up to the limit", () => {
    const normal: FirewallContext = { ...base, mode: "normal" };
    expect(tx(SPENDER, "0x", "1000", normal).verdict).toBe("attention");
    const over = tx(SPENDER, "0x", (10n ** 17n).toString(), normal);
    expect(over.verdict).toBe("blocked");
    expect(codes(over)).toEqual(["rule_normal_limit_exceeded"]);
  });

  it("allows zero-value calls with no data", () => {
    expect(tx(SPENDER, "0x", "0").verdict).toBe("safe");
  });

  it("allows matured user contracts and registry contracts", () => {
    const user: FirewallContext = { ...base, addressBook: [{ address: SPENDER, addedAt: NOW - 2 * DAY, kind: "contract" }] };
    expect(tx(SPENDER, "0xa1b2c3d4", "0", user).verdict).toBe("safe");
    const registry: FirewallContext = { ...base, registry: [{ address: SPENDER, roles: ["contract"] }] };
    expect(tx(SPENDER, "0xa1b2c3d4", "0", registry).verdict).toBe("safe");
  });

  it("allows a sign-in message from the connected domain and plain readable text", () => {
    const siwe = evaluateRequest({ kind: "personalSign", payload: stringToHex(SIWE_TEXT), context: { ...base, now: Date.parse("2026-12-08T12:00:00Z") / 1000 } });
    expect(siwe.verdict).toBe("safe");
    expect(siwe.summary).toEqual({ code: "intent_siwe", params: { domain: "app.example.org" } });
    expect(evaluateRequest({ kind: "personalSign", payload: "Hello", context: base }).verdict).toBe("safe");
  });

  it("raises attention for an expired sign-in message or a missing origin", () => {
    const expired = evaluateRequest({ kind: "personalSign", payload: SIWE_TEXT, context: { ...base, now: Date.parse("2026-12-10T00:00:00Z") / 1000 } });
    expect(codes(expired)).toContain("rule_siwe_expired");
    const noOrigin = evaluateRequest({ kind: "personalSign", payload: SIWE_TEXT, context: { ...base, origin: undefined } });
    expect(noOrigin.verdict).toBe("attention");
  });
});

describe("firewall: batches", () => {
  const single = (target: `0x${string}`, data: `0x${string}`) =>
    encodeFunctionData({
      abi: BATCH_ABI,
      functionName: "execute",
      args: [pad("0x00", { dir: "right", size: 32 }), encodePacked(["address", "uint256", "bytes"], [target, 0n, data])],
    });

  it("judges an account batch by its worst inner call", () => {
    const ok = tx(ACCOUNT, single(USDG_4663, transfer(FRIEND, 1n)));
    expect(ok.verdict).toBe("safe");
    const bad = tx(ACCOUNT, single(USDG_4663, approve(DRAINER, MAX_UINT256)));
    expect(bad.verdict).toBe("blocked");
    expect(bad.summary).toEqual({ code: "intent_batch", params: { count: 1, via: "erc7579_single" } });
  });

  it("does not trust an execute call aimed at someone else's account", () => {
    const r = tx(SPENDER, single(USDG_4663, transfer(FRIEND, 1n)));
    expect(codes(r)).toContain("rule_contract_not_allowed");
  });

  it("blocks a multicall container that is not in the registry", () => {
    const data = encodeFunctionData({ abi: BATCH_ABI, functionName: "multicall", args: [[approve(DRAINER, 0n)]] });
    expect(codes(tx(USDG_4663, data))).toEqual(["rule_contract_not_allowed"]);
  });
});

describe("firewall: robustness", () => {
  it("never throws and fails closed on garbage", () => {
    const garbage: unknown[] = [null, 42, "x", { to: 5 }, { data: {} }, []];
    for (const payload of garbage) {
      for (const kind of ["transaction", "typedData", "personalSign", "authorization"] as const) {
        const r = evaluateRequest({ kind, payload, context: base });
        expect(["blocked", "attention", "safe"]).toContain(r.verdict);
        if (r.intent.type === "malformed") expect(r.verdict).toBe("blocked");
      }
    }
  });

  it("treats unknown typed data as attention and permit-like typed data as blocked", () => {
    const vote = evaluateRequest({
      kind: "typedData",
      payload: { primaryType: "Ballot", domain: { chainId: 4663 }, types: {}, message: { proposal: "7", support: true } },
      context: base,
    });
    expect(vote.verdict).toBe("attention");
    const hidden = evaluateRequest({
      kind: "typedData",
      payload: { primaryType: "Claim", domain: { chainId: 4663 }, types: {}, message: { operator: DRAINER } },
      context: base,
    });
    expect(hidden.verdict).toBe("blocked");
  });
});
