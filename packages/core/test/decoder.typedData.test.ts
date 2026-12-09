import { describe, expect, it } from "vitest";
import { decodeTypedData } from "../src/decoder";
import { ACCOUNT, DRAINER, MAX_UINT160, MAX_UINT256, NFT, PERMIT2, SPENDER, USDG_4663, WETH_4663 } from "./fixtures";
import { erc2612, permitSingle } from "./samples";

describe("decodeTypedData", () => {
  it("decodes an EIP-2612 permit with an unlimited value", () => {
    const r = decodeTypedData(erc2612(DRAINER, MAX_UINT256.toString()));
    expect(r.domainChainId).toBe(4663);
    expect(r.intent).toEqual({
      type: "permit",
      standard: "eip2612",
      token: USDG_4663,
      owner: ACCOUNT,
      spender: DRAINER,
      amount: "unlimited",
      deadline: "1900000000",
    });
  });

  it("decodes the allowed-flag permit variant", () => {
    const r = decodeTypedData({
      primaryType: "Permit",
      domain: { name: "Legacy Token", version: "1", chainId: 1, verifyingContract: WETH_4663 },
      types: {},
      message: { holder: ACCOUNT, spender: DRAINER, nonce: 0, expiry: 0, allowed: true },
    });
    expect(r.intent).toMatchObject({ type: "permit", standard: "allowed_flag", amount: "unlimited", spender: DRAINER });
  });

  it("decodes PermitSingle and reads the hex chain id", () => {
    const r = decodeTypedData(permitSingle(DRAINER, MAX_UINT160.toString()));
    expect(r.domainChainId).toBe(4663);
    expect(r.intent).toEqual({
      type: "signed_allowance",
      verifyingContract: PERMIT2,
      spender: DRAINER,
      details: [{ token: USDG_4663, amount: "unlimited", expiration: "1900000000" }],
      sigDeadline: "1900000000",
    });
  });

  it("decodes PermitBatch", () => {
    const r = decodeTypedData({
      primaryType: "PermitBatch",
      domain: { name: "Permit2", chainId: 4663, verifyingContract: PERMIT2 },
      types: {},
      message: {
        details: [
          { token: USDG_4663, amount: "100", expiration: "0", nonce: "0" },
          { token: WETH_4663, amount: "200", expiration: "0", nonce: "1" },
        ],
        spender: SPENDER,
        sigDeadline: "1",
      },
    });
    expect(r.intent).toMatchObject({ type: "signed_allowance", details: [{ amount: "100" }, { amount: "200" }] });
  });

  it("decodes signature transfers including the witness variants", () => {
    const single = decodeTypedData({
      primaryType: "PermitTransferFrom",
      domain: { name: "Permit2", chainId: 4663, verifyingContract: PERMIT2 },
      types: {},
      message: { permitted: { token: USDG_4663, amount: "5000000" }, spender: DRAINER, nonce: "7", deadline: "1900000000" },
    });
    expect(single.intent).toEqual({
      type: "signed_transfer",
      verifyingContract: PERMIT2,
      spender: DRAINER,
      permitted: [{ token: USDG_4663, amount: "5000000" }],
      deadline: "1900000000",
      witness: false,
    });
    const batchWitness = decodeTypedData({
      primaryType: "PermitBatchWitnessTransferFrom",
      domain: { name: "Permit2", chainId: 4663, verifyingContract: PERMIT2 },
      types: {},
      message: {
        permitted: [{ token: USDG_4663, amount: "1" }, { token: WETH_4663, amount: MAX_UINT256.toString() }],
        spender: DRAINER,
        nonce: "1",
        deadline: "1900000000",
        witness: { recipient: DRAINER },
      },
    });
    expect(batchWitness.intent).toMatchObject({ type: "signed_transfer", witness: true, permitted: [{ amount: "1" }, { amount: "unlimited" }] });
  });

  it("detects marketplace orders from their fields rather than a venue name", () => {
    const listing = decodeTypedData({
      primaryType: "OrderComponents",
      domain: { name: "Market", version: "1", chainId: 4663, verifyingContract: SPENDER },
      types: {},
      message: { offerer: ACCOUNT, zone: SPENDER, offer: [{ token: NFT }], consideration: [{ recipient: DRAINER }], startTime: "0", endTime: "1" },
    });
    expect(listing.intent).toMatchObject({ type: "marketplace_order", verifyingContract: SPENDER });
    if (listing.intent.type === "marketplace_order") expect(listing.intent.signals).toEqual(expect.arrayContaining(["offer_consideration", "offerer_zone"]));

    const limitOrder = decodeTypedData({
      primaryType: "Order",
      domain: { chainId: 4663, verifyingContract: SPENDER },
      types: {},
      message: { maker: ACCOUNT, makerAsset: USDG_4663, takerAsset: WETH_4663, makingAmount: "1", takingAmount: "2", salt: "3" },
    });
    expect(limitOrder.intent.type).toBe("marketplace_order");
  });

  it("flags unknown typed data that hides a spender field", () => {
    const r = decodeTypedData({
      primaryType: "Claim",
      domain: { name: "Airdrop", chainId: 4663, verifyingContract: SPENDER },
      types: {},
      message: { claimer: ACCOUNT, grant: { spender: DRAINER, allowance: "1" } },
    });
    expect(r.intent).toEqual({ type: "typed_data", primaryType: "Claim", verifyingContract: SPENDER, permitLikeFields: ["grant.spender", "grant.allowance"] });
  });

  it("accepts a JSON string and reports malformed input", () => {
    expect(decodeTypedData(JSON.stringify(erc2612(SPENDER, "1"))).intent).toMatchObject({ type: "permit", amount: "1" });
    expect(decodeTypedData("not json").intent).toEqual({ type: "malformed", reason: "typed_data" });
    expect(decodeTypedData({ primaryType: "X" }).intent).toEqual({ type: "malformed", reason: "typed_data" });
  });
});
