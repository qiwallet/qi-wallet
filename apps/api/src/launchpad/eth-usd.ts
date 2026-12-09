import { decodeFunctionResult, encodeFunctionData, type Address, type PublicClient } from "viem";
import { aggregate, decoded } from "../multicall";
import { ASSETS, V3_FACTORY, V3_FACTORY_ABI, V3_FEES, V3_POOL_ABI, ZERO_ADDRESS } from "./contracts";

const POOL_DISCOVERY_MS = 60 * 60_000;
const SANE_MIN = 10;
const SANE_MAX = 1_000_000;

/** USD per ETH from a concentrated-liquidity pool between the wrapped native asset and USDG. */
export function usdPerEth(sqrtPriceX96: bigint, wethIsToken0: boolean): number | null {
  if (sqrtPriceX96 <= 0n) return null;
  const ratio = Number(sqrtPriceX96) / 2 ** 96;
  const token1PerToken0 = ratio * ratio;
  const raw = wethIsToken0 ? token1PerToken0 : 1 / token1PerToken0;
  const value = raw * 10 ** (18 - ASSETS.usdgDecimals);
  return Number.isFinite(value) && value >= SANE_MIN && value <= SANE_MAX ? value : null;
}

/**
 * Reads the ETH price from the deepest WETH/USDG pool among the standard fee tiers of the
 * concentrated-liquidity factory. Pool addresses are rediscovered hourly.
 */
export class EthUsdSource {
  private pools: Address[] = [];
  private discoveredAt = 0;

  constructor(
    private readonly client: PublicClient,
    private readonly multicall3: Address,
    private readonly now: () => number = Date.now,
  ) {}

  async read(): Promise<number | null> {
    if (this.pools.length === 0 || this.now() - this.discoveredAt > POOL_DISCOVERY_MS) await this.discover();
    if (this.pools.length === 0) return null;
    const results = await aggregate(
      this.client,
      this.multicall3,
      this.pools.flatMap((pool) => [
        { target: pool, data: encodeFunctionData({ abi: V3_POOL_ABI, functionName: "slot0" }) },
        { target: pool, data: encodeFunctionData({ abi: V3_POOL_ABI, functionName: "liquidity" }) },
      ]),
    );
    let best: { liquidity: bigint; sqrtPriceX96: bigint } | null = null;
    for (let i = 0; i < this.pools.length; i += 1) {
      const slot0 = decoded(results[i * 2], (data) => decodeFunctionResult({ abi: V3_POOL_ABI, functionName: "slot0", data }));
      const liquidity = decoded(results[i * 2 + 1], (data) => decodeFunctionResult({ abi: V3_POOL_ABI, functionName: "liquidity", data }));
      if (!slot0 || liquidity === undefined || slot0[0] === 0n) continue;
      if (!best || liquidity > best.liquidity) best = { liquidity, sqrtPriceX96: slot0[0] };
    }
    return best ? usdPerEth(best.sqrtPriceX96, BigInt(ASSETS.weth) < BigInt(ASSETS.usdg)) : null;
  }

  private async discover(): Promise<void> {
    const results = await aggregate(
      this.client,
      this.multicall3,
      V3_FEES.map((fee) => ({ target: V3_FACTORY, data: encodeFunctionData({ abi: V3_FACTORY_ABI, functionName: "getPool", args: [ASSETS.weth, ASSETS.usdg, fee] }) })),
    );
    this.pools = results
      .map((r) => decoded(r, (data) => decodeFunctionResult({ abi: V3_FACTORY_ABI, functionName: "getPool", data })))
      .filter((pool): pool is Address => pool !== undefined && pool !== ZERO_ADDRESS);
    this.discoveredAt = this.now();
  }
}
