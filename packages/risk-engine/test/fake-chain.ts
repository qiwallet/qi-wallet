import { createPublicClient, custom, defineChain, encodeFunctionResult, getAddress, slice, type Abi, type Address, type Hex, type PublicClient } from "viem";

export type CallHandler = (data: Hex, overridden: boolean) => Hex;

/** Minimal JSON-RPC chain for engine tests: code, storage and eth_call handlers per (address, selector). */
export class FakeChain {
  readonly code = new Map<string, Hex>();
  readonly storage = new Map<string, Hex>();
  readonly calls = new Map<string, CallHandler>();
  requests = 0;

  setCode(address: Address, code: Hex): this {
    this.code.set(address.toLowerCase(), code);
    return this;
  }

  setStorage(address: Address, slot: Hex, value: Hex): this {
    this.storage.set(`${address.toLowerCase()}:${slot.toLowerCase()}`, value);
    return this;
  }

  on(address: Address, selector: Hex, handler: CallHandler): this {
    this.calls.set(`${address.toLowerCase()}:${selector.toLowerCase()}`, handler);
    return this;
  }

  returns<const A extends Abi>(address: Address, abi: A, functionName: string, value: unknown, selector: Hex): this {
    const encoded = encodeFunctionResult({ abi, functionName, result: value } as never);
    return this.on(address, selector, () => encoded);
  }

  client(): PublicClient {
    const chain = defineChain({
      id: 4663,
      name: "test",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: ["http://localhost"] } },
    });
    return createPublicClient({
      chain,
      transport: custom({
        request: async ({ method, params }: { method: string; params?: unknown }) => {
          this.requests += 1;
          const p = (params ?? []) as unknown[];
          switch (method) {
            case "eth_chainId":
              return "0x1237";
            case "eth_blockNumber":
              return "0x100";
            case "eth_getCode":
              return this.code.get(String(p[0]).toLowerCase()) ?? "0x";
            case "eth_getStorageAt":
              return this.storage.get(`${String(p[0]).toLowerCase()}:${String(p[1]).toLowerCase()}`) ?? `0x${"0".repeat(64)}`;
            case "eth_call": {
              const tx = p[0] as { to: string; data: Hex };
              const overridden = p.length >= 3 && p[2] !== undefined && p[2] !== null;
              const handler = this.calls.get(`${tx.to.toLowerCase()}:${slice(tx.data, 0, 4)}`);
              if (!handler) throw Object.assign(new Error("execution reverted"), { code: 3, data: "0x" });
              return handler(tx.data, overridden);
            }
            default:
              throw new Error(`unsupported ${method}`);
          }
        },
      }, { retryCount: 0 }),
    }) as PublicClient;
  }
}

export const addr = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
