import { decodeFunctionResult, encodeFunctionData, formatEther, parseAbi, TransactionNotFoundError, TransactionReceiptNotFoundError, type Address, type Hex, type PublicClient } from "viem";
import { ASSETS, ERC20_ABI } from "./launchpad/contracts";
import type { BalanceToken } from "./launchpad/indexer";
import { cleanName, cleanSymbol } from "./launchpad/metadata";
import { aggregate, decoded, type Call, type CallResult } from "./multicall";
import { ApiFailure } from "./routing";

const ERC20_META_ABI = parseAbi([
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function name() view returns (string)",
]);

export interface TokenBalance {
  address: Address;
  symbol: string;
  name: string;
  logo: string | null;
  decimals: number;
  /** Base units as a decimal string. */
  balance: string;
  /** Estimated value at the current pool or reference price; null when no price is known. */
  valueEth: number | null;
}

export interface BalancesResponse {
  /** Wei as a decimal string. */
  eth: string;
  ethFormatted: string;
  tokens: TokenBalance[];
}

/** One token balance, read straight from the token. */
export interface TokenBalanceResponse {
  token: Address;
  decimals: number;
  /** Base units as a decimal string. */
  balance: string;
}

export interface TxStatusResponse {
  /** "unknown": the node has not seen the hash (not yet propagated, dropped, or never sent). */
  status: "unknown" | "pending" | "success" | "reverted";
  block: number | null;
  /** Decimal string, null until mined. */
  gasUsed: string | null;
}

export interface WalletApi {
  /** `extra`: tokens checked on top of the balance list, whatever their rank. */
  balances(owner: Address, extra?: readonly Address[]): Promise<BalancesResponse>;
  tokenBalance(owner: Address, token: Address): Promise<TokenBalanceResponse>;
  txStatus(hash: Hex): Promise<TxStatusResponse>;
}

export interface WalletDeps {
  client: PublicClient;
  multicall3: Address;
  tokens: () => BalanceToken[];
  /** A listed token by address, outside the balance list too; null when the indexer does not know it. */
  token: (address: Address) => BalanceToken | null;
  ethUsd: () => number | null;
}

const BALANCE_BATCH = 500;

const balanceCall = (owner: Address): Hex => encodeFunctionData({ abi: ERC20_ABI, functionName: "balanceOf", args: [owner] });
const metaCall = (functionName: "decimals" | "symbol" | "name"): Hex => encodeFunctionData({ abi: ERC20_META_ABI, functionName });

const decodeBalance = (result: CallResult | undefined): bigint | undefined =>
  decoded(result, (data) => decodeFunctionResult({ abi: ERC20_ABI, functionName: "balanceOf", data }));

function decodeDecimals(result: CallResult | undefined): number | undefined {
  const value = decoded(result, (data) => decodeFunctionResult({ abi: ERC20_META_ABI, functionName: "decimals", data }));
  return value === undefined || value > 77 ? undefined : value;
}

const decodeText = (result: CallResult | undefined, functionName: "symbol" | "name"): string | undefined =>
  decoded(result, (data) => decodeFunctionResult({ abi: ERC20_META_ABI, functionName, data }));

export function createWallet(deps: WalletDeps): WalletApi {
  return {
    async balances(owner, extra = []) {
      const ethUsd = deps.ethUsd();
      const usdg: BalanceToken = { address: ASSETS.usdg, symbol: "USDG", name: "USDG", logo: null, decimals: ASSETS.usdgDecimals, priceEth: ethUsd ? 1 / ethUsd : null };
      const listed = deps.tokens();
      const seen = new Set([usdg, ...listed].map((t) => t.address.toLowerCase()));
      const known: BalanceToken[] = [];
      const unknown: Address[] = [];
      for (const address of extra) {
        const key = address.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const ref = deps.token(address);
        if (ref) known.push(ref);
        else unknown.push(address);
      }
      const refs = [usdg, ...known, ...listed];
      const call = balanceCall(owner);
      const calls: Call[] = refs.map((t) => ({ target: t.address, data: call }));
      // A token the indexer does not know also needs its metadata, read in the same batch.
      for (const target of unknown) {
        calls.push({ target, data: call }, { target, data: metaCall("decimals") }, { target, data: metaCall("symbol") }, { target, data: metaCall("name") });
      }
      let eth: bigint;
      let results: CallResult[];
      try {
        [eth, results] = await Promise.all([deps.client.getBalance({ address: owner }), aggregate(deps.client, deps.multicall3, calls, BALANCE_BATCH)]);
      } catch {
        throw new ApiFailure(503, "error_upstream_unavailable");
      }
      const tokens: TokenBalance[] = [];
      const add = (t: BalanceToken, balance: bigint | undefined): void => {
        if (!balance) return;
        const whole = Number(balance) / 10 ** t.decimals;
        const value = t.priceEth === null ? null : whole * t.priceEth;
        tokens.push({
          address: t.address,
          symbol: t.symbol,
          name: t.name,
          logo: t.logo,
          decimals: t.decimals,
          balance: balance.toString(),
          valueEth: value === null || !Number.isFinite(value) ? null : Number(value.toPrecision(6)),
        });
      };
      refs.forEach((t, i) => add(t, decodeBalance(results[i])));
      unknown.forEach((address, n) => {
        const at = refs.length + n * 4;
        const decimals = decodeDecimals(results[at + 1]);
        if (decimals === undefined) return;
        const symbol = cleanSymbol(decodeText(results[at + 2], "symbol"));
        const name = cleanName(decodeText(results[at + 3], "name"));
        add({ address, symbol: symbol || "?", name: name || symbol || "?", logo: null, decimals, priceEth: null }, decodeBalance(results[at]));
      });
      tokens.sort((a, b) => (b.valueEth ?? -1) - (a.valueEth ?? -1) || a.symbol.localeCompare(b.symbol));
      return { eth: eth.toString(), ethFormatted: formatEther(eth), tokens };
    },

    async tokenBalance(owner, token) {
      let results: CallResult[];
      try {
        results = await aggregate(deps.client, deps.multicall3, [
          { target: token, data: balanceCall(owner) },
          { target: token, data: metaCall("decimals") },
        ]);
      } catch {
        throw new ApiFailure(503, "error_upstream_unavailable");
      }
      const balance = decodeBalance(results[0]);
      const decimals = decodeDecimals(results[1]) ?? deps.token(token)?.decimals;
      if (balance === undefined || decimals === undefined) throw new ApiFailure(404, "error_not_found");
      return { token, decimals, balance: balance.toString() };
    },

    async txStatus(hash) {
      try {
        const receipt = await deps.client.getTransactionReceipt({ hash });
        return { status: receipt.status === "success" ? "success" : "reverted", block: Number(receipt.blockNumber), gasUsed: receipt.gasUsed.toString() };
      } catch (error) {
        if (!(error instanceof TransactionReceiptNotFoundError)) throw new ApiFailure(503, "error_upstream_unavailable");
      }
      try {
        await deps.client.getTransaction({ hash });
        return { status: "pending", block: null, gasUsed: null };
      } catch (error) {
        if (error instanceof TransactionNotFoundError) return { status: "unknown", block: null, gasUsed: null };
        throw new ApiFailure(503, "error_upstream_unavailable");
      }
    },
  };
}
