import { encodeAbiParameters, encodeFunctionData, type Address, type Hex } from "viem";
import { ERC20_ABI, EXACT_IN_SINGLE_PARAMS, PERMIT2_ABI, ROUTER_ABI } from "./contracts";
import type { PoolKey } from "./pool";

const V4_SWAP_COMMAND: Hex = "0x10";
// SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE_ALL: the router pays the output to the caller.
const SINGLE_HOP_ACTIONS: Hex = "0x060c0f";

const MAX_UINT160 = (1n << 160n) - 1n;

/** Router calldata for an exact-input single-hop swap through one v4 pool. */
export function encodeExactInSingle(key: PoolKey, zeroForOne: boolean, amountIn: bigint, minOut: bigint, deadline: bigint): Hex {
  const currencyIn = zeroForOne ? key.currency0 : key.currency1;
  const currencyOut = zeroForOne ? key.currency1 : key.currency0;
  const swap = encodeAbiParameters(EXACT_IN_SINGLE_PARAMS, [{ poolKey: key, zeroForOne, amountIn, amountOutMinimum: minOut, hookData: "0x" }]);
  const settle = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [currencyIn, amountIn]);
  const take = encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [currencyOut, minOut]);
  const input = encodeAbiParameters([{ type: "bytes" }, { type: "bytes[]" }], [SINGLE_HOP_ACTIONS, [swap, settle, take]]);
  return encodeFunctionData({ abi: ROUTER_ABI, functionName: "execute", args: [V4_SWAP_COMMAND, [input], deadline] });
}

export function encodeTokenApproval(spender: Address, amount: bigint): Hex {
  return encodeFunctionData({ abi: ERC20_ABI, functionName: "approve", args: [spender, amount] });
}

export function encodeAllowanceApproval(token: Address, spender: Address, amount: bigint, expiration: number): Hex {
  if (amount > MAX_UINT160) throw new RangeError("amount exceeds uint160");
  return encodeFunctionData({ abi: PERMIT2_ABI, functionName: "approve", args: [token, spender, amount, expiration] });
}
