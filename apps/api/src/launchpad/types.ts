import type { Address, Hex } from "viem";
import type { LogoImage } from "./logos";
import type { Socials } from "./metadata";
import type { PoolKey } from "./pool";

export type TokenSort = "new" | "top" | "movers";

/** Launches discovered per launchpad generation. */
export interface VersionCounts {
  v1: number;
  v2: number;
  v3: number;
}

export interface IndexingStatus {
  done: boolean;
  /** Lowest block scanned so far; the backfill is done once it reaches the earliest factory deploy block. */
  scannedFrom: number | null;
  /** Highest block scanned so far. */
  latestBlock: number | null;
  /** Launches discovered, including those whose metadata is still loading. */
  count: number;
  byVersion: VersionCounts;
}

/** "curve": still on its bonding curve. "pool": trades in a pool. */
export type TokenStage = "curve" | "pool";

export interface TokenSummary {
  address: Address;
  name: string;
  symbol: string;
  /** Recorded logo URL (launch metadata or the market feed); clients load it through /api/launchpad/logo/:address. */
  logo: string | null;
  /** Unix seconds of the launch block, from the market feed or the block header; null while unknown. */
  createdAt: number | null;
  createdBlock: number;
  deployer: Address;
  /** Pair currency; the zero address is native ETH. */
  pairToken: Address;
  /** Launchpad generation. */
  version: 1 | 2 | 3;
  stage: TokenStage;
  /** Percent of the graduation threshold raised, for a token on its curve. */
  curveProgress: number | null;
  /** Quantum Trade can quote and build swaps for this token. */
  tradable: boolean;
  /** ETH per whole token: the latest of the chain spot price and the live market feed. */
  priceEth: number | null;
  /** Unix seconds of the observation behind priceEth. */
  priceAt: number | null;
  /** priceEth times the circulating supply when the feed reports it, else the total supply. */
  marketCapEth: number | null;
  /** Raw in-range pool liquidity (uint128 as a decimal string); null on a curve. */
  liquidity: string | null;
  /** ETH backing the market: curve reserve, pool balance, or the ETH side of the launch or full-range position. */
  liquidityEth: number | null;
  /** Percent change of priceEth against a snapshot about an hour old. */
  change1h: number | null;
}

export interface TokenListResponse {
  /** Unix seconds of the last price refresh, null before the first one. */
  updatedAt: number | null;
  ethUsd: number | null;
  indexing: IndexingStatus;
  total: number;
  tokens: TokenSummary[];
}

export interface TokenDetail extends TokenSummary {
  description: string;
  socials: Socials;
  /** v4 pool the token trades in; null on a curve or in a concentrated-liquidity pool. */
  poolKey: PoolKey | null;
  poolId: Hex | null;
  hook: Address | null;
  decimals: number;
  /** Base units as a decimal string. */
  totalSupply: string;
}

export interface TokenDetailResponse extends TokenDetail {
  updatedAt: number | null;
  ethUsd: number | null;
}

export type TradeSide = "buy" | "sell";

export interface QuoteRequest {
  token: Address;
  side: TradeSide;
  /** Base units of the input: wei of ETH for a buy, token base units for a sell. */
  amount: bigint;
  slippageBps: number;
}

export interface QuoteResponse {
  amountIn: string;
  amountOut: string;
  minAmountOut: string;
  /** Shortfall against the spot price in basis points, trade fee and creator tax included. */
  /** What the pool, its hook and the creator keep. Null when it could not be measured. */
  feeBps: number | null;
  /** How far this trade moves the price, fees left out. Null when it could not be measured. */
  priceImpactBps: number | null;
}

export interface SwapRequest extends QuoteRequest {
  /** The account that signs and receives: the router pays the caller. */
  recipient: Address;
}

export type SwapStepLabel = "approve-token" | "approve-router" | "swap";

export interface SwapStep {
  label: SwapStepLabel;
  to: Address;
  data: Hex;
  /** Wei as a decimal string. */
  value: string;
}

export interface SwapResponse {
  steps: SwapStep[];
  amountIn: string;
  amountOut: string;
  minAmountOut: string;
  /** Unix seconds after which the router refuses the swap. */
  deadline: number;
}

export interface LaunchpadHealth {
  count: number;
  done: boolean;
  latestBlock: number | null;
  byVersion: VersionCounts;
  /** Unix seconds of the last live feed page applied; null when the feed is off or has not answered. */
  feedAt: number | null;
}

export type CandleTimeframe = "5m" | "1h" | "1d";

/** One bucket: start time in unix seconds, prices in ETH per whole token, volume in ETH. */
export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface CandlesResponse {
  tf: CandleTimeframe;
  /** "feed": the launchpad's public market data. "chain": built from pool swap logs. */
  source: "feed" | "chain";
  candles: Candle[];
}

export interface LaunchpadApi {
  health(): LaunchpadHealth;
  /** Waits briefly for current data after a quiet spell; never rejects. */
  ready?(): Promise<void>;
  list(query: { sort: TokenSort; q?: string; limit: number; offset: number }): TokenListResponse;
  /** Detail of a listed token, its price and metadata brought up to date first when they are old. */
  detail(token: Address): TokenDetailResponse | null | Promise<TokenDetailResponse | null>;
  candles(token: Address, tf: CandleTimeframe): Promise<CandlesResponse | null>;
  /** The token's logo image, fetched and cached by the api; null when there is none or it cannot be read. */
  logo(token: Address): Promise<LogoImage | null>;
  quote(request: QuoteRequest): Promise<QuoteResponse>;
  swap(request: SwapRequest): Promise<SwapResponse>;
}
