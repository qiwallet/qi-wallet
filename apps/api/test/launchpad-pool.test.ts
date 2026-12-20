import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { encodeFunctionResult, type Hex } from "viem";
import { STATE_VIEW_ABI } from "../src/launchpad/contracts";
import { decodeMarket, pairLiquidity } from "../src/launchpad/market";
import { applySlippage, feeBps, LAUNCH_LOWER_TICK, LAUNCH_UPPER_TICK, MAX_TICK, MIN_TICK, moveBps, pairReserve, poolIdOf, rangeReserve, spotAmountOut, sqrtPriceAtTick, tokenPriceInPair } from "../src/launchpad/pool";
import { ZERO_ADDRESS } from "../src/launchpad/contracts";
import { factoryOf, factoryPoolKey } from "../src/launchpad/venues";

const HOOK: Address = "0xB496109611aAFb4F4B3792fff19F7bc80e5D65Cc";
const LAUNCH_A: Address = "0x55ABE01CE2864E5B3Fb0F4C9Bb0C944c5B17E121";
const LAUNCH_B: Address = "0xcff5545dc0dc70ec4a391e273bd7720720f94f22";
const USDG: Address = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
// slot0 of the first pool read through StateView on 2026-12-09: tick 201999, start tick 202000.
const START_SQRT_PRICE = 1927678248329847372080333834195743n;
const LAUNCH_LIQUIDITY = 41100304256121642060962n;
const INSTANT = factoryOf("0x134216dE473810945cD63d6c874e7a5c42E64ced")!;
const launchPoolKey = (token: Address, pair: Address, hook: Address) => factoryPoolKey(INSTANT, token, pair, hook)!;

describe("launch pool key", () => {
  it("puts native ETH first and hashes the key like the pool manager", () => {
    const key = launchPoolKey(LAUNCH_A, ZERO_ADDRESS, HOOK);
    expect(key).toEqual({ currency0: ZERO_ADDRESS, currency1: LAUNCH_A, fee: 0, tickSpacing: 200, hooks: HOOK });
    // Both ids answered getLiquidity > 0 on chain; the second also matches the sibling encoder fixture.
    expect(poolIdOf(key)).toBe("0x8a8318b37d1890bec488c9b21ca5e061b9fcee47e8c3e0f6f09c81e5362b4788");
    expect(poolIdOf(launchPoolKey(LAUNCH_B, ZERO_ADDRESS, HOOK))).toBe("0xc9c8d8c67466a28c09f9a049a62322046df4c951ad54b73ab1af33797bb151dc");
  });

  it("sorts by address when the pair is a token", () => {
    const low: Address = "0x1000000000000000000000000000000000000001";
    expect(launchPoolKey(low, USDG, HOOK)).toMatchObject({ currency0: low, currency1: USDG });
    expect(launchPoolKey(LAUNCH_B, USDG, HOOK)).toMatchObject({ currency0: USDG, currency1: LAUNCH_B });
  });
});

describe("tick math", () => {
  it("matches the canonical constants", () => {
    expect(sqrtPriceAtTick(0)).toBe(79228162514264337593543950336n);
    expect(sqrtPriceAtTick(MIN_TICK)).toBe(4295128739n);
    expect(sqrtPriceAtTick(MAX_TICK)).toBe(1461446703485210103287273052203988822378723970342n);
    expect(() => sqrtPriceAtTick(MAX_TICK + 1)).toThrow(RangeError);
  });

  it("agrees with floating point for every bit of the tick", () => {
    const ticks = [1, -1, 3, -7, 201999, 202000, -887200, 444_444, -123_457];
    for (let bit = 1; bit <= 0x80000; bit *= 2) ticks.push(bit, -bit);
    for (const tick of ticks) {
      const exact = Number(sqrtPriceAtTick(tick)) / 2 ** 96;
      const approx = Math.exp((tick / 2) * Math.log(1.0001));
      expect(Math.abs(exact / approx - 1)).toBeLessThan(1e-9);
    }
  });

  it("brackets the price read from a live pool", () => {
    expect(sqrtPriceAtTick(201999) <= START_SQRT_PRICE).toBe(true);
    expect(START_SQRT_PRICE < sqrtPriceAtTick(202000)).toBe(true);
  });
});

describe("price math", () => {
  it("prices a token in currency1 against native ETH", () => {
    const price = tokenPriceInPair(START_SQRT_PRICE, false, 18, 18);
    expect(price).not.toBeNull();
    expect(price!).toBeCloseTo(1.689235e-9, 14);
    // At the start price the launch is valued at about 1.69 ETH for a 1e9 supply.
    expect(price! * 1e9).toBeCloseTo(1.689, 2);
  });

  it("prices a token in currency0 and scales by decimals", () => {
    // sqrtPrice for 2000 units of a 6-decimal currency1 per 18-decimal currency0.
    const sqrt = BigInt(Math.round(Math.sqrt(2000 * 1e6 / 1e18) * 2 ** 96));
    expect(tokenPriceInPair(sqrt, true, 18, 6)!).toBeCloseTo(2000, 6);
    expect(tokenPriceInPair(sqrt, false, 6, 18)!).toBeCloseTo(1 / 2000, 9);
    expect(tokenPriceInPair(0n, true, 18, 18)).toBeNull();
  });

  it("measures the ETH held by the launch position", () => {
    expect(pairReserve(sqrtPriceAtTick(202000), LAUNCH_LIQUIDITY, 202000, false)).toBe(0n);
    const reserve = pairReserve(sqrtPriceAtTick(201661), LAUNCH_LIQUIDITY, 202000, false)!;
    // Matches the float estimate for a pool that had taken in about 0.0289 ETH.
    expect(Number(reserve) / 1e18).toBeCloseTo(0.028875, 5);
    expect(pairReserve(sqrtPriceAtTick(201661), LAUNCH_LIQUIDITY, 202000, true)).toBeNull();
    expect(pairReserve(sqrtPriceAtTick(MIN_TICK), 1n, 202000, false)).toBe(pairReserve(sqrtPriceAtTick(LAUNCH_LOWER_TICK), 1n, 202000, false));
  });

  it("measures either currency of liquidity spread over a tick range", () => {
    const sqrt = sqrtPriceAtTick(201661);
    expect(rangeReserve(sqrt, LAUNCH_LIQUIDITY, LAUNCH_LOWER_TICK, 202000, true)).toBe(pairReserve(sqrt, LAUNCH_LIQUIDITY, 202000, false));
    // Read on chain 2026-12-09: a graduated pool at tick 84,390 with full-range liquidity 2.9277e22 held about 430.6 ETH.
    const graduated = rangeReserve(sqrtPriceAtTick(84390), 29277002188455995389594n, LAUNCH_LOWER_TICK, LAUNCH_UPPER_TICK, true)!;
    expect(Number(graduated) / 1e18).toBeCloseTo(430.6, 0);
    const other = rangeReserve(sqrtPriceAtTick(-84390), 29277002188455995389594n, LAUNCH_LOWER_TICK, LAUNCH_UPPER_TICK, false)!;
    expect(Number(other) / 1e18).toBeCloseTo(430.6, 0);
    expect(rangeReserve(0n, 1n, LAUNCH_LOWER_TICK, LAUNCH_UPPER_TICK, true)).toBeNull();
  });

  it("measures pool liquidity only when the edge ticks show it is all full range", () => {
    const L = 29277002188455995389594n;
    const ok = (data: Hex) => ({ success: true, data });
    const slot0 = ok(encodeFunctionResult({ abi: STATE_VIEW_ABI, functionName: "getSlot0", result: [sqrtPriceAtTick(84390), 84390, 0, 0] }));
    const liquidity = ok(encodeFunctionResult({ abi: STATE_VIEW_ABI, functionName: "getLiquidity", result: L }));
    const edge = (net: bigint) => ok(encodeFunctionResult({ abi: STATE_VIEW_ABI, functionName: "getTickLiquidity", result: [L, net] }));
    const target = { kind: "v4" as const, poolId: `0x${"ab".repeat(32)}` as Hex, edges: true };
    const full = decodeMarket(target, [slot0, liquidity, edge(L), edge(-L)], 1)!;
    expect(full).toMatchObject({ kind: "v4", fullRange: true });
    expect(pairLiquidity(full, false, null, 18)).toBeCloseTo(430.6, 0);
    const partial = decodeMarket(target, [slot0, liquidity, edge(L / 2n), edge(-L)], 1)!;
    expect(partial).toMatchObject({ fullRange: false });
    expect(pairLiquidity(partial, false, null, 18)).toBeNull();
    const unread = decodeMarket(target, [slot0, liquidity, { success: false, data: "0x" }, edge(-L)], 1)!;
    expect(unread.kind === "v4" && unread.fullRange).toBeUndefined();
  });

  it("separates the pool's cost from the price move and applies slippage", () => {
    const buyAtSpot = spotAmountOut(START_SQRT_PRICE, true, 10n ** 15n);
    // 0.001 ETH bought about 591,984 tokens at spot; the quoter returned 567,981 after fees.
    expect(Number(buyAtSpot) / 1e18).toBeCloseTo(591_983.94, 1);
    const probeIn = 10n ** 12n;
    const probeOut = (spotAmountOut(START_SQRT_PRICE, true, probeIn) * 96n) / 100n;
    expect(feeBps(START_SQRT_PRICE, true, probeIn, probeOut)).toBe(400);
    // 4.05% in all: 4% is kept by the pool, the rest is the price moving.
    expect(moveBps(probeIn, probeOut, 10n ** 15n, 567981797574234477472900n)).toBe(6);
    expect(feeBps(START_SQRT_PRICE, true, probeIn, probeOut * 2n)).toBe(0);
    expect(feeBps(0n, true, probeIn, probeOut)).toBeNull();
    expect(moveBps(probeIn, 9_999n, 10n ** 15n, 1n)).toBeNull();
    expect(moveBps(0n, probeOut, 1n, 1n)).toBeNull();
    const sellAtSpot = spotAmountOut(START_SQRT_PRICE, false, 10n ** 21n);
    expect(Number(sellAtSpot) / 1e18).toBeCloseTo(1.689235e-6, 11);
    expect(applySlippage(10_000n, 100)).toBe(9_900n);
    expect(applySlippage(10_000n, -5)).toBe(10_000n);
    expect(applySlippage(10_000n, 20_000)).toBe(0n);
  });
});
