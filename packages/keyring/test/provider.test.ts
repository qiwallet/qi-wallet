import { parseTransaction, recoverTransactionAddress, toHex, verifyMessage, verifyTypedData, type Address, type Hex, type TransactionSerializedEIP1559 } from "viem";
import { describe, expect, it } from "vitest";
import { signerFor } from "../src/account";
import { ProviderRpcError } from "../src/errors";
import { createProvider, readableText, type ProviderDeps, type Review } from "../src/provider";

const KEY: Hex = `0x${"0".repeat(63)}7`;
const ME = signerFor(KEY).address;
const SITE = "https://dapp.example";
const OTHER: Address = "0x1111111111111111111111111111111111111111";

type Harness = { deps: ProviderDeps; reviews: Review[]; sent: Hex[]; calls: string[]; connected: Set<string>; state: { chain: number; locked: boolean; approve: boolean } };

function harness(): Harness {
  const reviews: Review[] = [];
  const sent: Hex[] = [];
  const calls: string[] = [];
  const connected = new Set<string>();
  const state = { chain: 4663, locked: false, approve: true };
  const deps: ProviderDeps = {
    chains: [4663, 46630],
    chainId: () => state.chain,
    switchChain: (id) => {
      state.chain = id;
    },
    accounts: (origin) => (connected.has(origin) && !state.locked ? [ME] : []),
    connect: async (origin) => {
      if (!state.approve) throw new ProviderRpcError(4001, "User rejected");
      connected.add(origin);
      return [ME];
    },
    disconnect: (origin) => {
      connected.delete(origin);
    },
    signer: () => (state.locked ? null : signerFor(KEY)),
    rpc: async (_chain, method, params) => {
      calls.push(method);
      switch (method) {
        case "eth_getTransactionCount":
          return "0x5";
        case "eth_estimateGas":
          return "0x5208";
        case "eth_getBlockByNumber":
          return { baseFeePerGas: "0x2faf080" };
        case "eth_maxPriorityFeePerGas":
          return "0x0";
        case "eth_sendRawTransaction":
          sent.push(params[0] as Hex);
          return "0xhash";
        case "eth_getBalance":
          return "0x10";
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
    review: async (r) => {
      reviews.push(r);
      if (!state.approve) throw new ProviderRpcError(4001, "User rejected");
    },
  };
  return { deps, reviews, sent, calls, connected, state };
}

const errorCode = async (p: Promise<unknown>): Promise<number | string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    return e instanceof ProviderRpcError ? e.code : String(e);
  }
};

describe("connection and chains", () => {
  it("shows no account until the site connects, then only to that site", async () => {
    const h = harness();
    const request = createProvider(h.deps);
    expect(await request(SITE, { method: "eth_accounts" })).toEqual([]);
    expect(await request(SITE, { method: "eth_requestAccounts" })).toEqual([ME]);
    expect(await request(SITE, { method: "eth_accounts" })).toEqual([ME]);
    expect(await request("https://other.example", { method: "eth_accounts" })).toEqual([]);
    await request(SITE, { method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
    expect(await request(SITE, { method: "eth_accounts" })).toEqual([]);
  });

  it("passes a rejected connect through as 4001", async () => {
    const h = harness();
    h.state.approve = false;
    expect(await errorCode(createProvider(h.deps)(SITE, { method: "eth_requestAccounts" }))).toBe(4001);
  });

  it("serves 4663 and 46630 only", async () => {
    const h = harness();
    const request = createProvider(h.deps);
    expect(await request(SITE, { method: "eth_chainId" })).toBe("0x1237");
    await request(SITE, { method: "wallet_switchEthereumChain", params: [{ chainId: "0xb626" }] });
    expect(h.state.chain).toBe(46630);
    expect(await errorCode(request(SITE, { method: "wallet_switchEthereumChain", params: [{ chainId: "0x1" }] }))).toBe(4901);
    expect(await errorCode(request(SITE, { method: "wallet_addEthereumChain", params: [{ chainId: "0x2105", rpcUrls: ["https://x"] }] }))).toBe(4901);
    expect(h.state.chain).toBe(46630);
  });

  it("forwards read methods and refuses the rest", async () => {
    const h = harness();
    const request = createProvider(h.deps);
    expect(await request(SITE, { method: "eth_getBalance", params: [ME, "latest"] })).toBe("0x10");
    for (const method of ["eth_sign", "eth_signTransaction", "eth_sendRawTransaction", "eth_signTypedData_v3", "wallet_sendCalls", "eth_signAuthorization", "made_up_method"]) {
      expect(await errorCode(request(SITE, { method, params: [] }))).toBe(4200);
    }
  });
});

describe("eth_sendTransaction", () => {
  it("fills, reviews, signs with EIP-155 and sends", async () => {
    const h = harness();
    const request = createProvider(h.deps);
    await request(SITE, { method: "eth_requestAccounts" });
    const hash = await request(SITE, { method: "eth_sendTransaction", params: [{ from: ME.toLowerCase(), to: OTHER, value: "0x1", data: "0x" }] });
    expect(hash).toBe("0xhash");
    expect(h.reviews).toHaveLength(1);
    expect(h.reviews[0]!.kind).toBe("transaction");
    expect(h.reviews[0]!.payload).toMatchObject({ to: OTHER, value: "0x1", nonce: "0x5", gas: "0x6270", maxFeePerGas: "0x5f5e100", chainId: "0x1237" });
    const raw = h.sent[0] as TransactionSerializedEIP1559;
    const tx = parseTransaction(raw);
    expect(tx.chainId).toBe(4663);
    expect(tx.to?.toLowerCase()).toBe(OTHER);
    expect(tx.nonce).toBe(5);
    expect(await recoverTransactionAddress({ serializedTransaction: raw })).toBe(ME);
  });

  it("does not sign when the user rejects", async () => {
    const h = harness();
    const request = createProvider(h.deps);
    await request(SITE, { method: "eth_requestAccounts" });
    h.state.approve = false;
    expect(await errorCode(request(SITE, { method: "eth_sendTransaction", params: [{ from: ME, to: OTHER }] }))).toBe(4001);
    expect(h.sent).toHaveLength(0);
  });

  it("refuses EIP-7702, other accounts, other chains and a locked wallet", async () => {
    const h = harness();
    const request = createProvider(h.deps);
    await request(SITE, { method: "eth_requestAccounts" });
    expect(await errorCode(request(SITE, { method: "eth_sendTransaction", params: [{ from: ME, to: OTHER, authorizationList: [] }] }))).toBe(4100);
    expect(await errorCode(request(SITE, { method: "eth_sendTransaction", params: [{ from: OTHER, to: OTHER }] }))).toBe(4100);
    expect(await errorCode(request(SITE, { method: "eth_sendTransaction", params: [{ from: ME, to: OTHER, chainId: "0x1" }] }))).toBe(4901);
    expect(await errorCode(request("https://not-connected.example", { method: "eth_sendTransaction", params: [{ from: ME, to: OTHER }] }))).toBe(4100);
    h.state.locked = true;
    expect(await errorCode(request(SITE, { method: "eth_sendTransaction", params: [{ from: ME, to: OTHER }] }))).toBe(4100);
    expect(h.reviews).toHaveLength(0);
    expect(h.sent).toHaveLength(0);
  });
});

describe("messages", () => {
  it("signs readable text after review, in either parameter order", async () => {
    const h = harness();
    const request = createProvider(h.deps);
    await request(SITE, { method: "eth_requestAccounts" });
    const hex = toHex("Sign in to dapp.example");
    const sig = (await request(SITE, { method: "personal_sign", params: [hex, ME] })) as Hex;
    expect(await verifyMessage({ address: ME, message: "Sign in to dapp.example", signature: sig })).toBe(true);
    const sig2 = (await request(SITE, { method: "personal_sign", params: [ME, hex] })) as Hex;
    expect(sig2).toBe(sig);
    expect(h.reviews[0]!.text).toBe("Sign in to dapp.example");
  });

  it("refuses unreadable hex", async () => {
    const h = harness();
    const request = createProvider(h.deps);
    await request(SITE, { method: "eth_requestAccounts" });
    const hash = `0x${"de".repeat(32)}`;
    expect(await errorCode(request(SITE, { method: "personal_sign", params: [hash, ME] }))).toBe(4100);
    expect(h.reviews).toHaveLength(0);
    expect(readableText("0x00ff")).toBeNull();
    expect(readableText("hello")).toBe("hello");
  });

  const typed = (chainId?: number) => ({
    types: {
      EIP712Domain: [{ name: "name", type: "string" }, { name: "chainId", type: "uint256" }],
      Mail: [{ name: "contents", type: "string" }],
    },
    primaryType: "Mail",
    domain: chainId === undefined ? { name: "Test" } : { name: "Test", chainId },
    message: { contents: "hello" },
  });

  it("signs typed data for the active chain", async () => {
    const h = harness();
    const request = createProvider(h.deps);
    await request(SITE, { method: "eth_requestAccounts" });
    const sig = (await request(SITE, { method: "eth_signTypedData_v4", params: [ME, JSON.stringify(typed(4663))] })) as Hex;
    const { EIP712Domain: _d, ...types } = typed(4663).types;
    expect(await verifyTypedData({ address: ME, domain: { name: "Test", chainId: 4663 }, types, primaryType: "Mail", message: { contents: "hello" }, signature: sig })).toBe(true);
  });

  it("refuses typed data for another chain or without a chain", async () => {
    const h = harness();
    const request = createProvider(h.deps);
    await request(SITE, { method: "eth_requestAccounts" });
    expect(await errorCode(request(SITE, { method: "eth_signTypedData_v4", params: [ME, typed(1)] }))).toBe(4100);
    expect(await errorCode(request(SITE, { method: "eth_signTypedData_v4", params: [ME, typed()] }))).toBe(4100);
    expect(h.reviews).toHaveLength(0);
  });
});
