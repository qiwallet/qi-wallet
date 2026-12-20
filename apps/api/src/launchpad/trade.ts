import { BaseError, ContractFunctionRevertedError, decodeFunctionResult, encodeFunctionData, type Address, type PublicClient } from "viem";
import { ApiFailure } from "../routing";
import { aggregate, decoded } from "../multicall";
import { withAttribution } from "./attribution";
import { ERC20_ABI, PERMIT2_ABI, STATE_VIEW_ABI, V4, V4_QUOTER_ABI, ZERO_ADDRESS } from "./contracts";
import type { TradableToken } from "./indexer";
import { applySlippage, feeBps, moveBps, poolIdOf, spotAmountOut } from "./pool";
import { encodeAllowanceApproval, encodeExactInSingle, encodeTokenApproval } from "./swap";
import type { QuoteRequest, QuoteResponse, SwapRequest, SwapResponse, SwapStep } from "./types";

const DEADLINE_SECONDS = 600;
/** The allowance granted to the router outlives the swap deadline, so a slow signer still succeeds. */
const ALLOWANCE_SECONDS = 1800;

export interface TradeDeps {
  client: PublicClient;
  multicall3: Address;
  tradable: (token: Address) => TradableToken | null;
  now?: () => number;
}

interface Quoted {
  token: TradableToken;
  zeroForOne: boolean;
  amountIn: bigint;
  amountOut: bigint;
  minAmountOut: bigint;
}

export interface PoolCost {
  buyBps: number;
  sellBps: number;
}

/** A buy of one millionth of an ETH: too small to move any pool that can be traded. */
const PROBE_WEI = 10n ** 12n;

function isRevert(error: unknown): boolean {
  return error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionRevertedError) instanceof ContractFunctionRevertedError;
}

export function createTrader(deps: TradeDeps): { quote(request: QuoteRequest): Promise<QuoteResponse>; swap(request: SwapRequest): Promise<SwapResponse>; poolCost(token: Address): Promise<PoolCost | null> } {
  const now = deps.now ?? Date.now;

  async function quoteExact(request: QuoteRequest): Promise<Quoted> {
    const token = deps.tradable(request.token);
    // Buys send native ETH as the call value, so only pools paired with native ETH are traded.
    if (!token || token.pairToken !== ZERO_ADDRESS) throw new ApiFailure(404, "error_not_found");
    const ethIsCurrency0 = token.key.currency0 === ZERO_ADDRESS;
    const zeroForOne = request.side === "buy" ? ethIsCurrency0 : !ethIsCurrency0;
    let amountOut: bigint;
    try {
      const { result } = await deps.client.simulateContract({
        address: V4.quoter,
        abi: V4_QUOTER_ABI,
        functionName: "quoteExactInputSingle",
        args: [{ poolKey: token.key, zeroForOne, exactAmount: request.amount, hookData: "0x" }],
      });
      amountOut = result[0];
    } catch (error) {
      throw isRevert(error) ? new ApiFailure(422, "error_quote_unavailable") : new ApiFailure(503, "error_upstream_unavailable");
    }
    const minAmountOut = applySlippage(amountOut, request.slippageBps);
    if (amountOut === 0n || minAmountOut === 0n) throw new ApiFailure(422, "error_quote_unavailable");
    return { token, zeroForOne, amountIn: request.amount, amountOut, minAmountOut };
  }

  /** The pool's price now and the output of very small trades, all read in one call so they share a block. */
  async function probe(token: TradableToken, trades: readonly { zeroForOne: boolean; amount: bigint }[]): Promise<{ sqrtPriceX96: bigint; outs: bigint[] } | null> {
    const results = await aggregate(deps.client, deps.multicall3, [
      { target: V4.stateView, data: encodeFunctionData({ abi: STATE_VIEW_ABI, functionName: "getSlot0", args: [poolIdOf(token.key)] }) },
      ...trades.map((t) => ({
        target: V4.quoter,
        data: encodeFunctionData({ abi: V4_QUOTER_ABI, functionName: "quoteExactInputSingle", args: [{ poolKey: token.key, zeroForOne: t.zeroForOne, exactAmount: t.amount, hookData: "0x" as const }] }),
      })),
    ]);
    const slot0 = decoded(results[0], (data) => decodeFunctionResult({ abi: STATE_VIEW_ABI, functionName: "getSlot0", data }));
    const outs = trades.map((_, i) => decoded(results[i + 1], (data) => decodeFunctionResult({ abi: V4_QUOTER_ABI, functionName: "quoteExactInputSingle", data }))?.[0]);
    if (slot0 === undefined || outs.some((o) => o === undefined)) return null;
    return { sqrtPriceX96: slot0[0], outs: outs as bigint[] };
  }

  async function costs(q: Quoted): Promise<Pick<QuoteResponse, "feeBps" | "priceImpactBps">> {
    const amount = q.amountIn > 10n ** 12n ? q.amountIn / 1_000n : q.amountIn;
    const p = await probe(q.token, [{ zeroForOne: q.zeroForOne, amount }]).catch(() => null);
    if (!p) return { feeBps: null, priceImpactBps: null };
    return { feeBps: feeBps(p.sqrtPriceX96, q.zeroForOne, amount, p.outs[0]!), priceImpactBps: moveBps(amount, p.outs[0]!, q.amountIn, q.amountOut) };
  }

  async function approvalSteps(owner: Address, token: Address, amount: bigint, nowSeconds: number): Promise<SwapStep[]> {
    const deadline = nowSeconds + DEADLINE_SECONDS;
    let tokenAllowance: bigint | undefined;
    let routerAllowance: readonly [bigint, number, number] | undefined;
    try {
      const results = await aggregate(deps.client, deps.multicall3, [
        { target: token, data: encodeFunctionData({ abi: ERC20_ABI, functionName: "allowance", args: [owner, V4.permit2] }) },
        { target: V4.permit2, data: encodeFunctionData({ abi: PERMIT2_ABI, functionName: "allowance", args: [owner, token, V4.router] }) },
      ]);
      tokenAllowance = decoded(results[0], (data) => decodeFunctionResult({ abi: ERC20_ABI, functionName: "allowance", data }));
      routerAllowance = decoded(results[1], (data) => decodeFunctionResult({ abi: PERMIT2_ABI, functionName: "allowance", data }));
    } catch {
      // Unknown allowances: include both approvals, which is always enough to complete the swap.
    }
    const steps: SwapStep[] = [];
    if (tokenAllowance === undefined || tokenAllowance < amount) {
      steps.push({ label: "approve-token", to: token, data: encodeTokenApproval(V4.permit2, amount), value: "0" });
    }
    if (routerAllowance === undefined || routerAllowance[0] < amount || routerAllowance[1] < deadline) {
      steps.push({ label: "approve-router", to: V4.permit2, data: encodeAllowanceApproval(token, V4.router, amount, nowSeconds + ALLOWANCE_SECONDS), value: "0" });
    }
    return steps;
  }

  return {
    async quote(request) {
      const q = await quoteExact(request);
      return { amountIn: q.amountIn.toString(), amountOut: q.amountOut.toString(), minAmountOut: q.minAmountOut.toString(), ...(await costs(q)) };
    },

    /** What a buy and a sell lose to the pool, apart from any price move. Null for a token without a native ETH pool here. */
    async poolCost(address) {
      const token = deps.tradable(address);
      if (!token || token.pairToken !== ZERO_ADDRESS) return null;
      const buyZeroForOne = token.key.currency0 === ZERO_ADDRESS;
      // The indexed price only sizes the sell; the costs use the price read with the quotes.
      const sellIn = spotAmountOut(token.sqrtPriceX96, buyZeroForOne, PROBE_WEI);
      const p = await probe(token, [{ zeroForOne: buyZeroForOne, amount: PROBE_WEI }, { zeroForOne: !buyZeroForOne, amount: sellIn }]);
      const buyBps = p && feeBps(p.sqrtPriceX96, buyZeroForOne, PROBE_WEI, p.outs[0]!);
      const sellBps = p && feeBps(p.sqrtPriceX96, !buyZeroForOne, sellIn, p.outs[1]!);
      if (buyBps === null || sellBps === null) throw new Error("pool cost unavailable");
      return { buyBps, sellBps };
    },

    async swap(request) {
      const q = await quoteExact(request);
      const nowSeconds = Math.floor(now() / 1000);
      const deadline = nowSeconds + DEADLINE_SECONDS;
      const steps = request.side === "sell" ? await approvalSteps(request.recipient, q.token.address, q.amountIn, nowSeconds) : [];
      steps.push({
        label: "swap",
        to: V4.router,
        data: withAttribution(encodeExactInSingle(q.token.key, q.zeroForOne, q.amountIn, q.minAmountOut, BigInt(deadline))),
        value: request.side === "buy" ? q.amountIn.toString() : "0",
      });
      return { steps, amountIn: q.amountIn.toString(), amountOut: q.amountOut.toString(), minAmountOut: q.minAmountOut.toString(), deadline };
    },
  };
}
