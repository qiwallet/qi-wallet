import {
  createPublicClient,
  custom,
  decodeFunctionData,
  defineChain,
  encodeFunctionResult,
  getAddress,
  parseAbi,
  slice,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

const MULTICALL3: Address = "0xcA11bde05977b3631167028862bE2a173976CA11";
const AGGREGATE3 = parseAbi(["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[])"]);

export type Handler = (data: Hex) => Hex;

/** JSON-RPC chain for Radar tests, including Multicall3 aggregate3 dispatch. */
export class FakeChain {
  nonce = new Map<string, number>();
  code = new Map<string, Hex>();
  calls = new Map<string, Handler>();
  delayMs = 0;
  fail = false;

  on(address: Address, selector: Hex, handler: Handler): this {
    this.calls.set(`${address.toLowerCase()}:${selector}`, handler);
    return this;
  }

  private dispatch(to: string, data: Hex): Hex | null {
    const handler = this.calls.get(`${to.toLowerCase()}:${slice(data, 0, 4)}`);
    return handler ? handler(data) : null;
  }

  client(chainId: number): PublicClient {
    const chain = defineChain({
      id: chainId,
      name: "test",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: ["http://localhost"] } },
      contracts: { multicall3: { address: MULTICALL3 } },
    });
    return createPublicClient({
      chain,
      transport: custom(
        {
          request: async ({ method, params }: { method: string; params?: unknown }) => {
            if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
            if (this.fail) throw new Error("down");
            const p = (params ?? []) as unknown[];
            switch (method) {
              case "eth_chainId":
                return `0x${chainId.toString(16)}`;
              case "eth_getTransactionCount":
                return `0x${(this.nonce.get(String(p[0]).toLowerCase()) ?? 0).toString(16)}`;
              case "eth_getCode":
                return this.code.get(String(p[0]).toLowerCase()) ?? "0x";
              case "eth_call": {
                const tx = p[0] as { to: string; data: Hex };
                if (tx.to.toLowerCase() === MULTICALL3.toLowerCase()) {
                  const { args } = decodeFunctionData({ abi: AGGREGATE3, data: tx.data });
                  const results = args[0].map((c) => {
                    const out = this.dispatch(c.target, c.callData);
                    return out === null ? { success: false, returnData: "0x" as Hex } : { success: true, returnData: out };
                  });
                  return encodeFunctionResult({ abi: AGGREGATE3, functionName: "aggregate3", result: results });
                }
                const out = this.dispatch(tx.to, tx.data);
                if (out === null) throw Object.assign(new Error("execution reverted"), { code: 3 });
                return out;
              }
              default:
                throw new Error(`unsupported ${method}`);
            }
          },
        },
        { retryCount: 0 },
      ),
    }) as PublicClient;
  }
}

export const addr = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
