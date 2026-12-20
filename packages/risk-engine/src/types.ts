import type { Address, Hex } from "viem";
import type { CheckCode, CheckId, CheckStatus, CodeParams, HolderBalance } from "@qi/core";

export interface TokenCheck {
  id: CheckId;
  status: CheckStatus;
  code: CheckCode;
  params: CodeParams;
}

export interface TokenInfo {
  address: Address;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  totalSupply: string | null;
}

/**
 * Where the token comes from: `launchpad` when its code matched a recorded launch template and the
 * launch record confirmed it, `main_asset` for ETH, WETH, USDG and the stock tokens, `unknown` when
 * the code could not be read or the address has none, `manual` for everything else.
 */
export type TokenOrigin = "launchpad" | "manual" | "main_asset" | "unknown";

/** Response of `GET /api/token/:address` (docs/specs/api.md). */
export interface TokenVerdict {
  chainId: number;
  token: TokenInfo;
  verdict: "PASS" | "REJECT";
  origin: TokenOrigin;
  ruleVersion: string;
  checks: TokenCheck[];
  reasons: CheckCode[];
  /** When this verdict was computed (ISO 8601). */
  checkedAt: string;
  cachedUntil: string;
}

export interface CheckResult {
  check: TokenCheck;
  mandatory: boolean;
}

/** A complete holder list built from a token's full Transfer history. */
export interface HolderSnapshot {
  /** Every address with a positive balance. */
  holders: HolderBalance[];
  /** First incoming transfer of each holder (transaction and sender), for funding clusters. */
  firstIn: ReadonlyMap<Address, { tx: Hex; from: Address }>;
  /** Short label reported as the check's `source`. */
  source: string;
}

/** `indexing`: the source is still reading the token's history; `progress` is 0 to 100 when known. */
export type HolderLookup = { status: "ready"; snapshot: HolderSnapshot } | { status: "indexing"; progress: number | null } | { status: "unavailable" };

/**
 * What a buy and a sell lose to the token's pool (pool fee, hook fee, creator tax), in basis points.
 * Null when the host trades no pool of this token; a rejection means the cost could not be measured.
 */
export type PoolCostSource = (token: Address) => Promise<{ buyBps: number; sellBps: number } | null>;

/** Holder data kept by the host, for example an index of Transfer logs maintained in the background. */
export type HolderSource = (token: Address) => Promise<HolderLookup>;
