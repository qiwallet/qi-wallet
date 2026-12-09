import { encodeFunctionData, encodeFunctionResult, getAddress, parseAbi, TransactionNotFoundError, TransactionReceiptNotFoundError, type Address, type Hex, type PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import type { BalanceToken } from "../src/launchpad/indexer";
import { ApiFailure } from "../src/routing";
import { createWallet } from "../src/wallet";

const HASH = `0x${"ab".repeat(32)}` as const;
const MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11";

function walletWith(client: Partial<PublicClient>) {
  return createWallet({ client: client as PublicClient, multicall3: MULTICALL, tokens: () => [], token: () => null, ethUsd: () => null });
}

const noReceipt = async () => {
  throw new TransactionReceiptNotFoundError({ hash: HASH });
};

describe("txStatus", () => {
  it("reports mined transactions from the receipt", async () => {
    const wallet = walletWith({
      getTransactionReceipt: (async () => ({ status: "reverted", blockNumber: 42n, gasUsed: 21000n })) as never,
    });
    expect(await wallet.txStatus(HASH)).toEqual({ status: "reverted", block: 42, gasUsed: "21000" });
  });

  it("separates a known pending transaction from an unseen hash", async () => {
    const pending = walletWith({ getTransactionReceipt: noReceipt as never, getTransaction: (async () => ({})) as never });
    expect(await pending.txStatus(HASH)).toEqual({ status: "pending", block: null, gasUsed: null });

    const unseen = walletWith({
      getTransactionReceipt: noReceipt as never,
      getTransaction: (async () => {
        throw new TransactionNotFoundError({ hash: HASH });
      }) as never,
    });
    expect(await unseen.txStatus(HASH)).toEqual({ status: "unknown", block: null, gasUsed: null });
  });

  it("fails closed with a neutral error when the node errors", async () => {
    const wallet = walletWith({
      getTransactionReceipt: (async () => {
        throw new Error("socket hang up");
      }) as never,
    });
    await expect(wallet.txStatus(HASH)).rejects.toMatchObject({ status: 503, code: "error_upstream_unavailable" });
    await expect(wallet.txStatus(HASH)).rejects.toBeInstanceOf(ApiFailure);
  });
});

const OWNER = getAddress("0x7a16ff8270133f063aab6c9977183d9e72835428");
const LISTED = "0x1111111111111111111111111111111111111111" as Address;
const KNOWN = "0x2222222222222222222222222222222222222222" as Address;
const UNKNOWN = "0x3333333333333333333333333333333333333333" as Address;
const META_ABI = parseAbi(["function decimals() view returns (uint8)", "function symbol() view returns (string)", "function name() view returns (string)"]);
const BALANCE_ABI = parseAbi(["function balanceOf(address owner) view returns (uint256)"]);

const ref = (address: Address, symbol: string, priceEth: number | null = null): BalanceToken => ({ address, symbol, name: symbol, logo: null, decimals: 18, priceEth });

/** A chain where each token answers balanceOf and metadata from a table; missing entries revert. */
function chainWith(table: Record<string, { balance?: bigint; decimals?: number; symbol?: string; name?: string }>, seen: string[][] = []) {
  const answer = (target: string, data: Hex): { success: boolean; returnData: Hex } => {
    const row = table[target.toLowerCase()];
    const selector = data.slice(0, 10);
    const fail = { success: false, returnData: "0x" as Hex };
    if (!row) return fail;
    if (selector === encodeFunctionData({ abi: BALANCE_ABI, functionName: "balanceOf", args: [OWNER] }).slice(0, 10)) {
      return row.balance === undefined ? fail : { success: true, returnData: encodeFunctionResult({ abi: BALANCE_ABI, functionName: "balanceOf", result: row.balance }) };
    }
    for (const fn of ["decimals", "symbol", "name"] as const) {
      if (selector !== encodeFunctionData({ abi: META_ABI, functionName: fn })) continue;
      const value = row[fn];
      return value === undefined ? fail : { success: true, returnData: encodeFunctionResult({ abi: META_ABI, functionName: fn, result: value as never }) };
    }
    return fail;
  };
  return {
    getBalance: (async () => 5n) as never,
    readContract: (async ({ args }: { args: [{ target: string; callData: Hex }[]] }) => {
      seen.push(args[0].map((c) => c.target.toLowerCase()));
      return args[0].map((c) => answer(c.target, c.callData));
    }) as never,
  } satisfies Partial<PublicClient>;
}

describe("balances", () => {
  it("adds extra tokens outside the balance list, known ones from the index and unknown ones from the chain", async () => {
    const seen: string[][] = [];
    const client = chainWith(
      {
        [LISTED.toLowerCase()]: { balance: 0n },
        [KNOWN.toLowerCase()]: { balance: 2n * 10n ** 18n },
        [UNKNOWN.toLowerCase()]: { balance: 3_000_000n, decimals: 6, symbol: "UNK\u0000", name: "Unknown  Token" },
      },
      seen,
    );
    const wallet = createWallet({
      client: client as unknown as PublicClient,
      multicall3: MULTICALL,
      tokens: () => [ref(LISTED, "LST")],
      token: (address) => (address.toLowerCase() === KNOWN.toLowerCase() ? ref(KNOWN, "KNW", 0.5) : null),
      ethUsd: () => null,
    });
    const res = await wallet.balances(OWNER, [KNOWN, UNKNOWN, LISTED, KNOWN]);
    expect(res.eth).toBe("5");
    expect(res.tokens).toEqual([
      { address: KNOWN, symbol: "KNW", name: "KNW", logo: null, decimals: 18, balance: "2000000000000000000", valueEth: 1 },
      { address: UNKNOWN, symbol: "UNK", name: "Unknown Token", logo: null, decimals: 6, balance: "3000000", valueEth: null },
    ]);
    // One batch: USDG, the known extra, the listed token, then four calls for the unknown token.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(7);
  });

  it("skips an unknown extra token whose decimals cannot be read", async () => {
    const client = chainWith({ [UNKNOWN.toLowerCase()]: { balance: 9n } });
    const wallet = createWallet({ client: client as unknown as PublicClient, multicall3: MULTICALL, tokens: () => [], token: () => null, ethUsd: () => null });
    expect((await wallet.balances(OWNER, [UNKNOWN])).tokens).toEqual([]);
  });
});

describe("tokenBalance", () => {
  it("reads one balance with the token's decimals, including a zero balance", async () => {
    const client = chainWith({ [UNKNOWN.toLowerCase()]: { balance: 0n, decimals: 9 }, [KNOWN.toLowerCase()]: { balance: 7n } });
    const wallet = createWallet({
      client: client as unknown as PublicClient,
      multicall3: MULTICALL,
      tokens: () => [],
      token: (address) => (address.toLowerCase() === KNOWN.toLowerCase() ? ref(KNOWN, "KNW") : null),
      ethUsd: () => null,
    });
    expect(await wallet.tokenBalance(OWNER, UNKNOWN)).toEqual({ token: UNKNOWN, decimals: 9, balance: "0" });
    // decimals() reverts: the indexed decimals are used.
    expect(await wallet.tokenBalance(OWNER, KNOWN)).toEqual({ token: KNOWN, decimals: 18, balance: "7" });
  });

  it("answers 404 for an address that is not a token and 503 when the node errors", async () => {
    const wallet = createWallet({ client: chainWith({}) as unknown as PublicClient, multicall3: MULTICALL, tokens: () => [], token: () => null, ethUsd: () => null });
    await expect(wallet.tokenBalance(OWNER, UNKNOWN)).rejects.toMatchObject({ status: 404, code: "error_not_found" });
    const down = createWallet({
      client: { readContract: (async () => Promise.reject(new Error("socket hang up"))) as never } as unknown as PublicClient,
      multicall3: MULTICALL,
      tokens: () => [],
      token: () => null,
      ethUsd: () => null,
    });
    await expect(down.tokenBalance(OWNER, UNKNOWN)).rejects.toMatchObject({ status: 503, code: "error_upstream_unavailable" });
  });
});
