import { describe, expect, it } from "vitest";
import { concat, encodeAbiParameters, encodeFunctionData, encodePacked, numberToHex, pad, toFunctionSelector, type Hex } from "viem";
import { decodeTransaction, SELECTORS } from "../src/decoder";
import { BATCH_ABI, PERMIT2_ABI, TOKEN_ABI } from "../src/decoder/abis";
import { ACCOUNT, DRAINER, FRIEND, MAX_UINT160, MAX_UINT256, MULTICALL3, NFT, PERMIT2, SPENDER, USDG_4663, WETH_4663 } from "./fixtures";

const SIGNATURES: Record<keyof typeof SELECTORS, string> = {
  approve: "approve(address,uint256)",
  increaseAllowance: "increaseAllowance(address,uint256)",
  transfer: "transfer(address,uint256)",
  transferFrom: "transferFrom(address,address,uint256)",
  setApprovalForAll: "setApprovalForAll(address,bool)",
  safeTransferFrom721: "safeTransferFrom(address,address,uint256)",
  safeTransferFrom721Data: "safeTransferFrom(address,address,uint256,bytes)",
  safeTransferFrom1155: "safeTransferFrom(address,address,uint256,uint256,bytes)",
  safeBatchTransferFrom1155: "safeBatchTransferFrom(address,address,uint256[],uint256[],bytes)",
  permit2Approve: "approve(address,address,uint160,uint48)",
  permit2Lockdown: "lockdown((address,address)[])",
  multicall: "multicall(bytes[])",
  multicallDeadline: "multicall(uint256,bytes[])",
  aggregate: "aggregate((address,bytes)[])",
  tryAggregate: "tryAggregate(bool,(address,bytes)[])",
  aggregate3: "aggregate3((address,bool,bytes)[])",
  aggregate3Value: "aggregate3Value((address,bool,uint256,bytes)[])",
  execute7579: "execute(bytes32,bytes)",
  executeAccount: "execute(address,uint256,bytes)",
  executeBatchTuple: "executeBatch((address,uint256,bytes)[])",
  executeBatchArrays: "executeBatch(address[],uint256[],bytes[])",
};

const approve = (spender: Hex, amount: bigint): Hex => encodeFunctionData({ abi: TOKEN_ABI, functionName: "approve", args: [spender, amount] });

function mode(callType: number): Hex {
  return pad(numberToHex(callType, { size: 1 }), { dir: "right", size: 32 });
}

describe("selectors", () => {
  it("match keccak of their signatures", () => {
    for (const [name, signature] of Object.entries(SIGNATURES)) {
      expect(SELECTORS[name as keyof typeof SELECTORS], name).toBe(toFunctionSelector(signature));
    }
  });
});

describe("decodeTransaction: token calls", () => {
  it("decodes an unlimited approve as the common drain shape", () => {
    const r = decodeTransaction({ to: USDG_4663, data: approve(DRAINER, MAX_UINT256), value: "0" });
    expect(r.intent).toEqual({ type: "erc20_approve", token: USDG_4663, spender: DRAINER, amount: "unlimited" });
  });

  it("keeps exact and zero amounts as decimal strings", () => {
    expect(decodeTransaction({ to: USDG_4663, data: approve(SPENDER, 25_000_000n) }).intent).toMatchObject({ amount: "25000000" });
    expect(decodeTransaction({ to: USDG_4663, data: approve(SPENDER, 0n) }).intent).toMatchObject({ amount: "0" });
  });

  it("treats 2^255 as unlimited too", () => {
    expect(decodeTransaction({ to: USDG_4663, data: approve(SPENDER, 2n ** 255n) }).intent).toMatchObject({ amount: "unlimited" });
  });

  it("accepts upper-case calldata", () => {
    const data = approve(SPENDER, 1n).toUpperCase().replace("0X", "0x");
    expect(decodeTransaction({ to: USDG_4663, data }).intent.type).toBe("erc20_approve");
  });

  it("decodes increaseAllowance, transfer and transferFrom", () => {
    const inc = encodeFunctionData({ abi: TOKEN_ABI, functionName: "increaseAllowance", args: [SPENDER, 5n] });
    expect(decodeTransaction({ to: WETH_4663, data: inc }).intent).toEqual({ type: "erc20_increase_allowance", token: WETH_4663, spender: SPENDER, amount: "5" });
    const tr = encodeFunctionData({ abi: TOKEN_ABI, functionName: "transfer", args: [FRIEND, 10n ** 18n] });
    expect(decodeTransaction({ to: WETH_4663, data: tr }).intent).toEqual({ type: "erc20_transfer", token: WETH_4663, to: FRIEND, amount: "1000000000000000000" });
    const tf = encodeFunctionData({ abi: TOKEN_ABI, functionName: "transferFrom", args: [ACCOUNT, DRAINER, 7n] });
    expect(decodeTransaction({ to: NFT, data: tf }).intent).toEqual({ type: "transfer_from", token: NFT, from: ACCOUNT, to: DRAINER, amountOrId: "7" });
  });

  it("decodes setApprovalForAll and every safeTransferFrom shape", () => {
    const sa = encodeFunctionData({ abi: TOKEN_ABI, functionName: "setApprovalForAll", args: [DRAINER, true] });
    expect(decodeTransaction({ to: NFT, data: sa }).intent).toEqual({ type: "nft_set_approval_for_all", token: NFT, operator: DRAINER, approved: true });

    const s3 = encodeFunctionData({ abi: TOKEN_ABI, functionName: "safeTransferFrom", args: [ACCOUNT, FRIEND, 42n] });
    expect(decodeTransaction({ to: NFT, data: s3 }).intent).toMatchObject({ type: "nft_safe_transfer_from", tokenId: "42", amount: null });
    const s4 = encodeFunctionData({ abi: TOKEN_ABI, functionName: "safeTransferFrom", args: [ACCOUNT, FRIEND, 42n, "0x1234"] });
    expect(decodeTransaction({ to: NFT, data: s4 }).intent).toMatchObject({ type: "nft_safe_transfer_from", tokenId: "42", amount: null });
    const s5 = encodeFunctionData({ abi: TOKEN_ABI, functionName: "safeTransferFrom", args: [ACCOUNT, FRIEND, 3n, 9n, "0x"] });
    expect(decodeTransaction({ to: NFT, data: s5 }).intent).toMatchObject({ type: "nft_safe_transfer_from", tokenId: "3", amount: "9" });
    const sb = encodeFunctionData({ abi: TOKEN_ABI, functionName: "safeBatchTransferFrom", args: [ACCOUNT, FRIEND, [1n, 2n], [5n, 6n], "0x"] });
    expect(decodeTransaction({ to: NFT, data: sb }).intent).toMatchObject({ tokenId: "1,2", amount: "5,6" });
  });
});

describe("decodeTransaction: allowance contract", () => {
  it("reads max uint160 as unlimited", () => {
    const data = encodeFunctionData({ abi: PERMIT2_ABI, functionName: "approve", args: [USDG_4663, DRAINER, MAX_UINT160, 1_900_000_000] });
    expect(decodeTransaction({ to: PERMIT2, data }).intent).toEqual({
      type: "allowance_approve",
      allowanceContract: PERMIT2,
      token: USDG_4663,
      spender: DRAINER,
      amount: "unlimited",
      expiration: 1_900_000_000,
    });
  });

  it("decodes lockdown as a revoke list", () => {
    const data = encodeFunctionData({ abi: PERMIT2_ABI, functionName: "lockdown", args: [[{ token: USDG_4663, spender: DRAINER }]] });
    expect(decodeTransaction({ to: PERMIT2, data }).intent).toEqual({ type: "allowance_lockdown", allowanceContract: PERMIT2, pairs: [{ token: USDG_4663, spender: DRAINER }] });
  });
});

describe("decodeTransaction: batches", () => {
  it("decodes a self multicall with every inner call aimed at the same target", () => {
    const data = encodeFunctionData({ abi: BATCH_ABI, functionName: "multicall", args: [[approve(DRAINER, MAX_UINT256), approve(SPENDER, 0n)]] });
    const r = decodeTransaction({ to: USDG_4663, data });
    expect(r.intent.type).toBe("batch");
    if (r.intent.type !== "batch") return;
    expect(r.intent.via).toBe("multicall");
    expect(r.intent.calls.map((c) => c.to)).toEqual([USDG_4663, USDG_4663]);
    expect(r.intent.calls[0]?.intent).toMatchObject({ type: "erc20_approve", amount: "unlimited" });
  });

  it("decodes multicall with a deadline and aggregate3Value with per-call value", () => {
    const md = encodeFunctionData({ abi: BATCH_ABI, functionName: "multicall", args: [1_900_000_000n, [approve(SPENDER, 1n)]] });
    expect(decodeTransaction({ to: USDG_4663, data: md }).intent).toMatchObject({ type: "batch", via: "multicall_deadline" });

    const av = encodeFunctionData({
      abi: BATCH_ABI,
      functionName: "aggregate3Value",
      args: [[{ target: DRAINER, allowFailure: false, value: 5n * 10n ** 17n, callData: "0x" }]],
    });
    const r = decodeTransaction({ to: MULTICALL3, data: av, value: "500000000000000000" });
    expect(r.intent).toMatchObject({ type: "batch", via: "aggregate3_value", container: MULTICALL3 });
    if (r.intent.type !== "batch") return;
    expect(r.intent.calls[0]?.intent).toEqual({ type: "native_transfer", to: DRAINER, value: "500000000000000000" });
  });

  it("decodes ERC-7579 single, batch and delegatecall execution modes", () => {
    const single = encodeFunctionData({
      abi: BATCH_ABI,
      functionName: "execute",
      args: [mode(0x00), encodePacked(["address", "uint256", "bytes"], [USDG_4663, 0n, approve(DRAINER, MAX_UINT256)])],
    });
    const s = decodeTransaction({ to: ACCOUNT, data: single });
    expect(s.intent).toMatchObject({ type: "batch", via: "erc7579_single", container: ACCOUNT });
    if (s.intent.type === "batch") expect(s.intent.calls[0]?.intent).toMatchObject({ type: "erc20_approve", spender: DRAINER });

    const executions = encodeAbiParameters(
      [{ type: "tuple[]", components: [{ name: "target", type: "address" }, { name: "value", type: "uint256" }, { name: "callData", type: "bytes" }] }],
      [[{ target: FRIEND, value: 1n, callData: "0x" }, { target: USDG_4663, value: 0n, callData: approve(SPENDER, 3n) }]],
    );
    const b = decodeTransaction({ to: ACCOUNT, data: encodeFunctionData({ abi: BATCH_ABI, functionName: "execute", args: [mode(0x01), executions] }) });
    expect(b.intent).toMatchObject({ type: "batch", via: "erc7579_batch" });
    if (b.intent.type === "batch") expect(b.intent.calls.map((c) => c.intent.type)).toEqual(["native_transfer", "erc20_approve"]);

    const dc = encodeFunctionData({ abi: BATCH_ABI, functionName: "execute", args: [mode(0xff), concat([DRAINER, "0xdeadbeef"])] });
    expect(decodeTransaction({ to: ACCOUNT, data: dc }).intent).toEqual({ type: "delegatecall", container: ACCOUNT, target: DRAINER });
  });

  it("decodes both account executeBatch encodings", () => {
    const tuple = encodeFunctionData({ abi: BATCH_ABI, functionName: "executeBatch", args: [[{ target: FRIEND, value: 2n, data: "0x" }]] });
    expect(decodeTransaction({ to: ACCOUNT, data: tuple }).intent).toMatchObject({ type: "batch", via: "account_execute_batch" });
    const arrays = encodeFunctionData({ abi: BATCH_ABI, functionName: "executeBatch", args: [[FRIEND, USDG_4663], [], ["0x", approve(SPENDER, 1n)]] });
    const r = decodeTransaction({ to: ACCOUNT, data: arrays });
    if (r.intent.type !== "batch") throw new Error("expected batch");
    expect(r.intent.calls.map((c) => c.value)).toEqual(["0", "0"]);
  });

  it("refuses batches nested deeper than the limit", () => {
    let data = approve(SPENDER, 1n);
    for (let i = 0; i < 4; i += 1) data = encodeFunctionData({ abi: BATCH_ABI, functionName: "multicall", args: [[data]] });
    const json = JSON.stringify(decodeTransaction({ to: USDG_4663, data }).intent);
    expect(json).toContain("batch_too_deep");
  });
});

describe("decodeTransaction: other shapes", () => {
  it("decodes plain value transfers, deployments and unknown selectors", () => {
    expect(decodeTransaction({ to: FRIEND, value: "0x2386f26fc10000" }).intent).toEqual({ type: "native_transfer", to: FRIEND, value: "10000000000000000" });
    expect(decodeTransaction({ to: null, data: "0x6080", value: 0 }).intent).toEqual({ type: "contract_deploy", value: "0" });
    expect(decodeTransaction({ to: SPENDER, data: "0x12345678abcd" }).intent).toEqual({ type: "contract_call", to: SPENDER, selector: "0x12345678", value: "0" });
  });

  it("returns a malformed intent instead of throwing", () => {
    expect(decodeTransaction({ to: "0x1234", data: "0x" }).intent).toEqual({ type: "malformed", reason: "to" });
    expect(decodeTransaction({ to: FRIEND, data: "0xabc" }).intent).toEqual({ type: "malformed", reason: "data" });
    expect(decodeTransaction({ to: FRIEND, value: "-1" }).intent).toEqual({ type: "malformed", reason: "value" });
    expect(decodeTransaction({ to: USDG_4663, data: `${SELECTORS.approve}00` }).intent.type).toBe("contract_call");
  });
});
