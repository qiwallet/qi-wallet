import { describe, expect, it } from "vitest";
import { BaseError, ContractFunctionRevertedError, decodeFunctionData, encodeAbiParameters, encodeFunctionResult, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { ATTRIBUTION_SUFFIX, hasAttribution, withAttribution } from "../src/launchpad/attribution";
import { STATE_VIEW_ABI, V4, V4_QUOTER_ABI } from "../src/launchpad/contracts";
import { spotAmountOut, sqrtPriceAtTick } from "../src/launchpad/pool";
import { factoryOf, factoryPoolKey } from "../src/launchpad/venues";
import { encodeExactInSingle } from "../src/launchpad/swap";
import { createTrader } from "../src/launchpad/trade";
import type { ApiFailure } from "../src/routing";

const TOKEN: Address = "0xcFf5545Dc0Dc70Ec4a391E273BD7720720F94F22";
const OWNER: Address = "0x18377963F664284213CEb9BE91909b28852657F4";
const HOOK: Address = "0xB496109611aAFb4F4B3792fff19F7bc80e5D65Cc";
const ZERO: Address = "0x0000000000000000000000000000000000000000";
const NOW = 1_765_280_000_000;
const key = factoryPoolKey(factoryOf("0x134216dE473810945cD63d6c874e7a5c42E64ced")!, TOKEN, ZERO, HOOK)!;
const tradable = { address: TOKEN, key, sqrtPriceX96: sqrtPriceAtTick(201661), pairToken: ZERO };

/** A pool at `tick` that keeps `buy` and `sell` basis points; `broken` makes every small quote revert. */
interface Pool { tick: number; buy: number; sell: number; broken?: boolean }

function poolAnswer(pool: Pool, data: Hex): { success: boolean; returnData: Hex } {
  const price = sqrtPriceAtTick(pool.tick);
  if (!data.startsWith("0x") || data.length < 200) {
    return { success: true, returnData: encodeFunctionResult({ abi: STATE_VIEW_ABI, functionName: "getSlot0", result: [price, pool.tick, 0, 0] }) };
  }
  if (pool.broken) return { success: false, returnData: "0x" };
  const { args } = decodeFunctionData({ abi: V4_QUOTER_ABI, data });
  const { zeroForOne, exactAmount } = args[0];
  const out = (spotAmountOut(price, zeroForOne, exactAmount) * BigInt(10_000 - (zeroForOne ? pool.buy : pool.sell))) / 10_000n;
  return { success: true, returnData: encodeFunctionResult({ abi: V4_QUOTER_ABI, functionName: "quoteExactInputSingle", result: [out, 100_000n] }) };
}

function client(options: { out?: bigint; revert?: boolean; tokenAllowance?: bigint; routerAllowance?: [bigint, number]; pool?: Pool }): { client: PublicClient; quoted: unknown[] } {
  const quoted: unknown[] = [];
  const stub = {
    simulateContract: async (args: { args: unknown[] }) => {
      quoted.push(args.args[0]);
      if (options.revert) throw new BaseError("call reverted", { cause: new ContractFunctionRevertedError({ abi: parseAbi(["function f()"]), functionName: "f" }) });
      return { result: [options.out ?? 0n, 100_000n] };
    },
    readContract: async (call: { args: [{ callData: Hex }[]] }) => options.pool ? call.args[0].map((c) => poolAnswer(options.pool!, c.callData)) : [
      { success: true, returnData: encodeAbiParameters([{ type: "uint256" }], [options.tokenAllowance ?? 0n]) },
      { success: true, returnData: encodeAbiParameters([{ type: "uint160" }, { type: "uint48" }, { type: "uint48" }], [options.routerAllowance?.[0] ?? 0n, options.routerAllowance?.[1] ?? 0, 0]) },
    ],
  };
  return { client: stub as unknown as PublicClient, quoted };
}

const trader = (c: PublicClient, known = true) => createTrader({ client: c, multicall3: "0xcA11bde05977b3631167028862bE2a173976CA11", tradable: () => (known ? tradable : null), now: () => NOW });
const failure = (p: Promise<unknown>) => p.then(() => "ok", (e: ApiFailure) => `${e.status}:${e.code}`);

describe("launchpad trades", () => {
  it("quotes a buy through the quoter and tells the pool's cost from the price move", async () => {
    const { client: c, quoted } = client({ out: 54_936_448_693_279_286_965_054n, pool: { tick: 201661, buy: 400, sell: 400 } });
    const quote = await trader(c).quote({ token: TOKEN, side: "buy", amount: 10n ** 14n, slippageBps: 100 });
    expect(quoted[0]).toEqual({ poolKey: key, zeroForOne: true, exactAmount: 10n ** 14n, hookData: "0x" });
    expect(quote.amountOut).toBe("54936448693279286965054");
    expect(quote.minAmountOut).toBe(((54_936_448_693_279_286_965_054n * 9_900n) / 10_000n).toString());
    expect(quote.feeBps).toBe(400);
    expect(quote.priceImpactBps).toBeLessThan(20);
  });

  it("measures against the price now, not the indexed one", async () => {
    // The pool has moved about 10% since it was indexed.
    const price = sqrtPriceAtTick(200_661);
    const out = (spotAmountOut(price, true, 10n ** 14n) * 9_504n) / 10_000n;
    const quote = await trader(client({ out, pool: { tick: 200_661, buy: 400, sell: 400 } }).client).quote({ token: TOKEN, side: "buy", amount: 10n ** 14n, slippageBps: 100 });
    expect(quote).toMatchObject({ feeBps: 400, priceImpactBps: 100 });
  });

  it("still quotes when the costs cannot be measured, and says so", async () => {
    const quote = await trader(client({ out: 10n ** 20n, pool: { tick: 201661, buy: 0, sell: 0, broken: true } }).client).quote({ token: TOKEN, side: "buy", amount: 10n ** 14n, slippageBps: 0 });
    expect(quote).toMatchObject({ amountOut: (10n ** 20n).toString(), feeBps: null, priceImpactBps: null });
  });

  it("measures what a buy and a sell lose to the pool", async () => {
    expect(await trader(client({ pool: { tick: 201661, buy: 400, sell: 1_250 } }).client).poolCost(TOKEN)).toEqual({ buyBps: 400, sellBps: 1_250 });
    expect(await trader(client({}).client, false).poolCost(TOKEN)).toBeNull();
    await expect(trader(client({ pool: { tick: 201661, buy: 0, sell: 0, broken: true } }).client).poolCost(TOKEN)).rejects.toThrow();
  });

  it("builds a buy as one swap paid in native ETH", async () => {
    const { client: c } = client({ out: 1_000n });
    const swap = await trader(c).swap({ token: TOKEN, side: "buy", amount: 500n, slippageBps: 0, recipient: OWNER });
    expect(swap.deadline).toBe(NOW / 1000 + 600);
    expect(swap.steps).toEqual([{ label: "swap", to: V4.router, data: withAttribution(encodeExactInSingle(key, true, 500n, 1_000n, BigInt(NOW / 1000 + 600))), value: "500" }]);
    expect(swap.steps[0]!.data.endsWith(ATTRIBUTION_SUFFIX.slice(2))).toBe(true);
  });

  it("adds exact approvals for a sell only when allowances fall short", async () => {
    const sell = { token: TOKEN, side: "sell" as const, amount: 1_000n, slippageBps: 50, recipient: OWNER };
    const none = await trader(client({ out: 10n ** 12n }).client).swap(sell);
    expect(none.steps.map((s) => s.label)).toEqual(["approve-token", "approve-router", "swap"]);
    expect(none.steps[0]).toMatchObject({ to: TOKEN, value: "0" });
    expect(none.steps[1]).toMatchObject({ to: V4.permit2, value: "0" });
    expect(none.steps[2]).toMatchObject({ to: V4.router, value: "0", data: withAttribution(encodeExactInSingle(key, false, 1_000n, (10n ** 12n * 9_950n) / 10_000n, BigInt(NOW / 1000 + 600))) });
    expect(none.steps.map((s) => hasAttribution(s.data))).toEqual([false, false, true]);
    const expiring = await trader(client({ out: 10n ** 12n, tokenAllowance: 1_000n, routerAllowance: [1_000n, NOW / 1000 + 60] }).client).swap(sell);
    expect(expiring.steps.map((s) => s.label)).toEqual(["approve-router", "swap"]);
    const ready = await trader(client({ out: 10n ** 12n, tokenAllowance: 5_000n, routerAllowance: [5_000n, NOW / 1000 + 3_600] }).client).swap(sell);
    expect(ready.steps.map((s) => s.label)).toEqual(["swap"]);
  });

  it("refuses unknown tokens and unquotable trades", async () => {
    expect(await failure(trader(client({ out: 1n }).client, false).quote({ token: TOKEN, side: "buy", amount: 1n, slippageBps: 0 }))).toBe("404:error_not_found");
    expect(await failure(trader(client({ revert: true }).client).quote({ token: TOKEN, side: "sell", amount: 1n, slippageBps: 0 }))).toBe("422:error_quote_unavailable");
    expect(await failure(trader(client({ out: 0n }).client).quote({ token: TOKEN, side: "buy", amount: 1n, slippageBps: 0 }))).toBe("422:error_quote_unavailable");
    const down = { simulateContract: async () => Promise.reject(new TypeError("fetch failed")) } as unknown as PublicClient;
    expect(await failure(trader(down).quote({ token: TOKEN, side: "buy", amount: 1n, slippageBps: 0 }))).toBe("503:error_upstream_unavailable");
  });
});
