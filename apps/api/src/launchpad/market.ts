import { decodeFunctionResult, encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import type { Call, CallResult } from "../multicall";
import { decoded } from "../multicall";
import { ERC20_ABI, STATE_VIEW_ABI, V3_POOL_ABI, V4 } from "./contracts";
import { LAUNCH_LOWER_TICK, LAUNCH_UPPER_TICK, pairReserve, rangeReserve, tokenPriceInPair } from "./pool";

const CURVE_ABI = parseAbi([
  "function tokenReserve() view returns (uint256)",
  "function quoteReserve() view returns (uint256)",
  "function realQuoteReserve() view returns (uint256)",
  "function graduationThreshold() view returns (uint256)",
  "function graduated() view returns (bool)",
]);

/** The last chain read of where a launch trades, with the time it was read (ms). */
export type MarketState =
  /** fullRange: every in-range position spans the whole usable tick range (read from the pool's edge ticks). */
  | { kind: "v4"; sqrtPriceX96: string; tick: number; liquidity: string; fullRange?: boolean; at: number }
  | { kind: "v3"; sqrtPriceX96: string; tick: number; liquidity: string; pairBalance: string; at: number }
  | { kind: "curve"; tokenReserve: string; quoteReserve: string; realQuote: string; threshold: string; graduated: boolean; at: number };

/**
 * Where a token's price is read: a v4 pool id, a concentrated-liquidity pool, or a curve. A v4
 * target with `edges` also reads the liquidity starting and ending at the usable tick range.
 */
export type MarketTarget = { kind: "v4"; poolId: Hex; edges?: boolean } | { kind: "v3"; pool: Address; pairToken: Address } | { kind: "curve"; curve: Address };

export function marketCalls(target: MarketTarget): Call[] {
  switch (target.kind) {
    case "v4":
      return [
        { target: V4.stateView, data: encodeFunctionData({ abi: STATE_VIEW_ABI, functionName: "getSlot0", args: [target.poolId] }) },
        { target: V4.stateView, data: encodeFunctionData({ abi: STATE_VIEW_ABI, functionName: "getLiquidity", args: [target.poolId] }) },
        ...(target.edges
          ? [LAUNCH_LOWER_TICK, LAUNCH_UPPER_TICK].map((tick) => ({
              target: V4.stateView,
              data: encodeFunctionData({ abi: STATE_VIEW_ABI, functionName: "getTickLiquidity", args: [target.poolId, tick] }),
            }))
          : []),
      ];
    case "v3":
      return [
        { target: target.pool, data: encodeFunctionData({ abi: V3_POOL_ABI, functionName: "slot0" }) },
        { target: target.pool, data: encodeFunctionData({ abi: V3_POOL_ABI, functionName: "liquidity" }) },
        { target: target.pairToken, data: encodeFunctionData({ abi: ERC20_ABI, functionName: "balanceOf", args: [target.pool] }) },
      ];
    case "curve":
      return (["tokenReserve", "quoteReserve", "realQuoteReserve", "graduationThreshold", "graduated"] as const).map((functionName) => ({
        target: target.curve,
        data: encodeFunctionData({ abi: CURVE_ABI, functionName }),
      }));
  }
}

/** Decodes the results of `marketCalls(target)`; null when a required read failed. */
export function decodeMarket(target: MarketTarget, results: readonly (CallResult | undefined)[], at: number): MarketState | null {
  switch (target.kind) {
    case "v4": {
      const slot0 = decoded(results[0], (data) => decodeFunctionResult({ abi: STATE_VIEW_ABI, functionName: "getSlot0", data }));
      const liquidity = decoded(results[1], (data) => decodeFunctionResult({ abi: STATE_VIEW_ABI, functionName: "getLiquidity", data }));
      if (!slot0 || liquidity === undefined) return null;
      const state: MarketState = { kind: "v4", sqrtPriceX96: slot0[0].toString(), tick: slot0[1], liquidity: liquidity.toString(), at };
      if (!target.edges) return state;
      const edge = (i: number) => decoded(results[i], (data) => decodeFunctionResult({ abi: STATE_VIEW_ABI, functionName: "getTickLiquidity", data }));
      const low = edge(2);
      const high = edge(3);
      // All in-range liquidity is full range when it is all added at the lowest tick and all removed at the highest.
      return low && high ? { ...state, fullRange: liquidity > 0n && low[1] === liquidity && high[1] === -liquidity } : state;
    }
    case "v3": {
      const slot0 = decoded(results[0], (data) => decodeFunctionResult({ abi: V3_POOL_ABI, functionName: "slot0", data }));
      const liquidity = decoded(results[1], (data) => decodeFunctionResult({ abi: V3_POOL_ABI, functionName: "liquidity", data }));
      const balance = decoded(results[2], (data) => decodeFunctionResult({ abi: ERC20_ABI, functionName: "balanceOf", data }));
      return slot0 && liquidity !== undefined && balance !== undefined
        ? { kind: "v3", sqrtPriceX96: slot0[0].toString(), tick: slot0[1], liquidity: liquidity.toString(), pairBalance: balance.toString(), at }
        : null;
    }
    case "curve": {
      const read = (i: number, fn: "tokenReserve" | "quoteReserve" | "realQuoteReserve" | "graduationThreshold") => decoded(results[i], (data) => decodeFunctionResult({ abi: CURVE_ABI, functionName: fn, data }));
      const tokenReserve = read(0, "tokenReserve");
      const quoteReserve = read(1, "quoteReserve");
      const realQuote = read(2, "realQuoteReserve");
      const threshold = read(3, "graduationThreshold");
      const graduated = decoded(results[4], (data) => decodeFunctionResult({ abi: CURVE_ABI, functionName: "graduated", data }));
      if (tokenReserve === undefined || quoteReserve === undefined || realQuote === undefined || threshold === undefined || graduated === undefined) return null;
      return { kind: "curve", tokenReserve: tokenReserve.toString(), quoteReserve: quoteReserve.toString(), realQuote: realQuote.toString(), threshold: threshold.toString(), graduated, at };
    }
  }
}

/** Whole pair units per whole token at the spot price of the market, or null when it is empty. */
export function spotPrice(state: MarketState, tokenIsFirst: boolean, tokenDecimals: number, pairDecimals: number): number | null {
  if (state.kind === "curve") {
    const tokens = Number(BigInt(state.tokenReserve)) / 10 ** tokenDecimals;
    const quote = Number(BigInt(state.quoteReserve)) / 10 ** pairDecimals;
    const price = quote / tokens;
    return tokens > 0 && Number.isFinite(price) && price > 0 ? price : null;
  }
  return tokenPriceInPair(BigInt(state.sqrtPriceX96), tokenIsFirst, tokenDecimals, pairDecimals);
}

/**
 * Pair units that back the market: the curve's real reserve, the pair balance of a
 * concentrated-liquidity pool, for a v4 instant launch the pair side of its locked position, and
 * for any other v4 pool whose liquidity is all full range the pair side of that liquidity. Null
 * when the layout does not allow a measure.
 */
export function pairLiquidity(state: MarketState, tokenIsFirst: boolean, startTick: number | null, pairDecimals: number): number | null {
  if (state.kind === "curve") return Number(BigInt(state.realQuote)) / 10 ** pairDecimals;
  if (state.kind === "v3") return Number(BigInt(state.pairBalance)) / 10 ** pairDecimals;
  if (startTick === null) {
    if (!state.fullRange) return null;
    const reserve = rangeReserve(BigInt(state.sqrtPriceX96), BigInt(state.liquidity), LAUNCH_LOWER_TICK, LAUNCH_UPPER_TICK, !tokenIsFirst);
    return reserve === null ? null : Number(reserve) / 10 ** pairDecimals;
  }
  const reserve = pairReserve(BigInt(state.sqrtPriceX96), BigInt(state.liquidity), startTick, tokenIsFirst);
  return reserve === null ? null : Number(reserve) / 10 ** pairDecimals;
}

/** Percent of the graduation threshold raised on a curve, 0 to 100. */
export function curveProgress(state: MarketState): number | null {
  if (state.kind !== "curve") return null;
  const threshold = BigInt(state.threshold);
  if (threshold <= 0n) return null;
  const pct = Number((BigInt(state.realQuote) * 10_000n) / threshold) / 100;
  return Math.min(100, Math.max(0, pct));
}
