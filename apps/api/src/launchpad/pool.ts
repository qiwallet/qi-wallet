import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";
import { POOL_KEY_TUPLE } from "./contracts";

export interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

const Q96 = 1n << 96n;
const Q192 = Q96 * Q96;
const MAX_UINT256 = (1n << 256n) - 1n;
export const MIN_TICK = -887_272;
export const MAX_TICK = 887_272;
/** Lowest tick usable with the launch tick spacing of 200; the locked position starts here. */
export const LAUNCH_LOWER_TICK = -887_200;
/** Highest tick usable with the launch tick spacing of 200. */
export const LAUNCH_UPPER_TICK = 887_200;

export function poolIdOf(key: PoolKey): Hex {
  return keccak256(encodeAbiParameters([POOL_KEY_TUPLE], [key]));
}

const TICK_FACTORS: readonly [number, bigint][] = [
  [0x2, 0xfff97272373d413259a46990580e213an],
  [0x4, 0xfff2e50f5f656932ef12357cf3c7fdccn],
  [0x8, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
  [0x10, 0xffcb9843d60f6159c9db58835c926644n],
  [0x20, 0xff973b41fa98c081472e6896dfb254c0n],
  [0x40, 0xff2ea16466c96a3843ec78b326b52861n],
  [0x80, 0xfe5dee046a99a2a811c461f1969c3053n],
  [0x100, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
  [0x200, 0xf987a7253ac413176f2b074cf7815e54n],
  [0x400, 0xf3392b0822b70005940c7a398e4b70f3n],
  [0x800, 0xe7159475a2c29b7443b29c7fa6e889d9n],
  [0x1000, 0xd097f3bdfd2022b8845ad8f792aa5825n],
  [0x2000, 0xa9f746462d870fdf8a65dc1f90e061e5n],
  [0x4000, 0x70d869a156d2a1b890bb3df62baf32f7n],
  [0x8000, 0x31be135f97d08fd981231505542fcfa6n],
  [0x10000, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
  [0x20000, 0x5d6af8dedb81196699c329225ee604n],
  [0x40000, 0x2216e584f5fa1ea926041bedfe98n],
  [0x80000, 0x48a170391f7dc42444e8fa2n],
];

/** sqrt(1.0001^tick) as a Q64.96, bit for bit the same as the pool contracts compute it. */
export function sqrtPriceAtTick(tick: number): bigint {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) throw new RangeError("tick out of range");
  const abs = Math.abs(tick);
  let ratio = abs & 0x1 ? 0xfffcb933bd6fad37aa2d162d1a594001n : 0x100000000000000000000000000000000n;
  for (const [bit, factor] of TICK_FACTORS) if (abs & bit) ratio = (ratio * factor) >> 128n;
  if (tick > 0) ratio = MAX_UINT256 / ratio;
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n);
}

/** Price of one whole token in whole units of the other pool currency, or null for an empty pool. */
export function tokenPriceInPair(sqrtPriceX96: bigint, tokenFirst: boolean, tokenDecimals: number, pairDecimals: number): number | null {
  if (sqrtPriceX96 <= 0n) return null;
  const ratio = Number(sqrtPriceX96) / 2 ** 96;
  const raw = ratio * ratio;
  const pairPerToken = tokenFirst ? raw : 1 / raw;
  const value = pairPerToken * 10 ** (tokenDecimals - pairDecimals);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Base units of the pair currency held by in-range liquidity, for a token in currency1 whose
 * position spans [LAUNCH_LOWER_TICK, startTick]. Null when the token is currency0, a layout that
 * has not been observed on chain.
 */
export function pairReserve(sqrtPriceX96: bigint, liquidity: bigint, startTick: number, tokenFirst: boolean): bigint | null {
  if (tokenFirst || sqrtPriceX96 <= 0n) return null;
  const upper = sqrtPriceAtTick(startTick);
  const lower = sqrtPriceAtTick(LAUNCH_LOWER_TICK);
  if (sqrtPriceX96 >= upper) return 0n;
  const price = sqrtPriceX96 < lower ? lower : sqrtPriceX96;
  return (liquidity * Q96 * (upper - price)) / (price * upper);
}

/**
 * Base units of one pool currency held by liquidity that spans [lowerTick, upperTick], at the
 * current price (clamped into the range): currency0 when `currency0` is true, else currency1.
 */
export function rangeReserve(sqrtPriceX96: bigint, liquidity: bigint, lowerTick: number, upperTick: number, currency0: boolean): bigint | null {
  if (sqrtPriceX96 <= 0n || lowerTick >= upperTick) return null;
  const lower = sqrtPriceAtTick(lowerTick);
  const upper = sqrtPriceAtTick(upperTick);
  const price = sqrtPriceX96 < lower ? lower : sqrtPriceX96 > upper ? upper : sqrtPriceX96;
  return currency0 ? (liquidity * Q96 * (upper - price)) / (price * upper) : (liquidity * (price - lower)) / Q96;
}

/** Output at the pool's spot price with no fee: the reference for the trading fee. */
export function spotAmountOut(sqrtPriceX96: bigint, zeroForOne: boolean, amountIn: bigint): bigint {
  if (sqrtPriceX96 <= 0n) return 0n;
  const squared = sqrtPriceX96 * sqrtPriceX96;
  return zeroForOne ? (amountIn * squared) / Q192 : (amountIn * Q192) / squared;
}

/** Share of `ideal` missing from `actual`, in whole basis points, rounded to the nearest. Null without a usable reference. */
function shortfallBps(ideal: bigint, actual: bigint): number | null {
  if (ideal < 10_000n) return null;
  if (actual >= ideal) return 0;
  return Number(((ideal - actual) * 20_000n + ideal) / (ideal * 2n));
}

/** What the pool keeps from a trade too small to move the price: its fee, its hook's fee and any creator tax. */
export function feeBps(sqrtPriceX96: bigint, zeroForOne: boolean, probeIn: bigint, probeOut: bigint): number | null {
  return shortfallBps(spotAmountOut(sqrtPriceX96, zeroForOne, probeIn), probeOut);
}

/** How much worse the rate of this trade is than the rate of a very small one, which pays the same fees. */
export function moveBps(probeIn: bigint, probeOut: bigint, amountIn: bigint, amountOut: bigint): number | null {
  if (probeIn <= 0n || probeOut < 10_000n) return null;
  return shortfallBps((probeOut * amountIn) / probeIn, amountOut);
}

export function applySlippage(amount: bigint, slippageBps: number): bigint {
  const bps = BigInt(Math.min(Math.max(Math.trunc(slippageBps), 0), 10_000));
  return (amount * (10_000n - bps)) / 10_000n;
}
