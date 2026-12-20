import { CHAIN, type Hex } from "./wallet";

/** `reverted`: the node answered and refused the call. Otherwise no answer came back, which says nothing about the call. */
export class ChainError extends Error {
  constructor(message: string, readonly reverted: boolean, readonly data: Hex | null = null) {
    super(message);
  }
}

type Answer = { result?: unknown; error?: { message?: string; data?: unknown } };

let lastId = 0;

/** A read of chain 4663 through our api, so it never depends on the network the connected wallet is on. */
export async function chainRead(method: string, params: unknown[]): Promise<unknown> {
  let body: Answer | null = null;
  try {
    const res = await fetch(`/api/rpc/${CHAIN.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++lastId, method, params }),
    });
    if (res.ok) body = (await res.json()) as Answer;
  } catch {
    // Reported below as an unanswered read.
  }
  if (body && "result" in body) return body.result;
  if (!body?.error) throw new ChainError("no_answer", false);
  const data = body.error.data;
  throw new ChainError(body.error.message ?? "refused", true, typeof data === "string" && /^0x[0-9a-fA-F]+$/.test(data) ? (data as Hex) : null);
}

export async function chainCall(to: Hex, data: Hex, from?: Hex, value = 0n): Promise<Hex> {
  const tx = { to, data, ...(from ? { from } : {}), ...(value > 0n ? { value: `0x${value.toString(16)}` } : {}) };
  return (await chainRead("eth_call", [tx, "latest"])) as Hex;
}
