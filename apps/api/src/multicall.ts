import { parseAbi, type Address, type Hex, type PublicClient } from "viem";

// Declared view (the contract marks it payable) so it can be read with eth_call; encoding is the same.
const MULTICALL3_ABI = parseAbi([
  "struct Call3 { address target; bool allowFailure; bytes callData; }",
  "struct Result { bool success; bytes returnData; }",
  "function aggregate3(Call3[] calls) view returns (Result[] returnData)",
]);

export interface Call {
  target: Address;
  data: Hex;
}

export interface CallResult {
  success: boolean;
  data: Hex;
}

/** Multicall3 aggregate3 in chunks, tolerating per-call failures; a failed chunk rejects the whole read. */
export async function aggregate(client: PublicClient, multicall3: Address, calls: Call[], chunkSize = 300): Promise<CallResult[]> {
  const out: CallResult[] = [];
  for (let i = 0; i < calls.length; i += chunkSize) {
    const chunk = calls.slice(i, i + chunkSize);
    const results = await client.readContract({
      address: multicall3,
      abi: MULTICALL3_ABI,
      functionName: "aggregate3",
      args: [chunk.map((c) => ({ target: c.target, allowFailure: true, callData: c.data }))],
    });
    for (const r of results) out.push({ success: r.success, data: r.returnData });
  }
  return out;
}

/** Decodes a call result, or returns undefined when the call failed or returned malformed data. */
export function decoded<T>(result: CallResult | undefined, decode: (data: Hex) => T): T | undefined {
  if (!result || !result.success || result.data === "0x") return undefined;
  try {
    return decode(result.data);
  } catch {
    return undefined;
  }
}
