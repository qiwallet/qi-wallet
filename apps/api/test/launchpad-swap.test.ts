import { describe, expect, it } from "vitest";
import { decodeFunctionData, getAddress, parseAbi, type Address, type Hex } from "viem";
import { V4 } from "../src/launchpad/contracts";
import { poolIdOf } from "../src/launchpad/pool";
import { factoryOf, factoryPoolKey } from "../src/launchpad/venues";
import { encodeAllowanceApproval, encodeExactInSingle, encodeTokenApproval } from "../src/launchpad/swap";
import fixture from "./fixtures/v4-single-hop-swap.json" with { type: "json" };

// Produced by the sibling project's router encoder (verified on chain 4663) with its clock fixed,
// for the pool of 0xcff5...4f22. Buy 0.0001 ETH, sell 1000 tokens.
const TOKEN: Address = "0xcff5545dc0dc70ec4a391e273bd7720720f94f22";
const HOOK: Address = "0xB496109611aAFb4F4B3792fff19F7bc80e5D65Cc";
const ZERO: Address = "0x0000000000000000000000000000000000000000";

describe("router calldata", () => {
  const key = factoryPoolKey(factoryOf("0x134216dE473810945cD63d6c874e7a5c42E64ced")!, TOKEN, ZERO, HOOK)!;
  const deadline = BigInt(fixture.deadline);

  it("matches the sibling encoder for a buy and a sell", () => {
    expect(poolIdOf(key)).toBe(fixture.poolId);
    expect(fixture.buy.to).toBe(V4.router);
    expect(encodeExactInSingle(key, true, 100000000000000n, 54936448693279286965054n, deadline)).toBe(fixture.buy.data as Hex);
    expect(fixture.buy.value).toBe("100000000000000");
    expect(encodeExactInSingle(key, false, 1000000000000000000000n, 1677479326186n, deadline)).toBe(fixture.sell.data as Hex);
    expect(fixture.sell.value).toBe("0");
  });

  it("encodes exact approvals for the allowance contract and the router", () => {
    const erc20 = decodeFunctionData({ abi: parseAbi(["function approve(address,uint256)"]), data: encodeTokenApproval(V4.permit2, 1000n) });
    expect(erc20.args).toEqual([V4.permit2, 1000n]);
    const allowance = decodeFunctionData({
      abi: parseAbi(["function approve(address token, address spender, uint160 amount, uint48 expiration)"]),
      data: encodeAllowanceApproval(TOKEN, V4.router, 1000n, 1_765_281_800),
    });
    expect(allowance.args).toEqual([getAddress(TOKEN), V4.router, 1000n, 1_765_281_800]);
    expect(() => encodeAllowanceApproval(TOKEN, V4.router, 1n << 160n, 1)).toThrow(RangeError);
  });
});
