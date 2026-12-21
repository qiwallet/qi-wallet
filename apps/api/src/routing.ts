import { getAddress, type Address } from "viem";
import type { ApiErrorCode } from "@qi/core";

/** Error params are plain values for the client's label, never addresses or provider text. */
export type ApiErrorParams = Record<string, string>;

export interface ApiErrorBody {
  error: { code: ApiErrorCode; params: ApiErrorParams };
}

export function apiError(code: ApiErrorCode, params: ApiErrorParams = {}): ApiErrorBody {
  return { error: { code, params } };
}

/** Thrown by feature services; the app's error handler turns it into a JSON error with this status. */
export class ApiFailure extends Error {
  override readonly name = "ApiFailure";
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    readonly params: ApiErrorParams = {},
  ) {
    super(code);
  }
}

export const limited = (max: number) => ({ config: { rateLimit: { max, timeWindow: "1 minute" } } });

/** Requests per minute per client for the wallet feature routes. */
export interface FeatureRateLimits {
  launchpad: number;
  logo: number;
  quote: number;
  swap: number;
  live: number;
  stealth: number;
  vaultKeys: number;
  wallet: number;
  tx: number;
  bridgeQuote: number;
  bridgeStatus: number;
  referral: number;
  referralClaim: number;
  price: number;
  campaign: number;
  campaignRecord: number;
}

export const DEFAULT_FEATURE_LIMITS: FeatureRateLimits = {
  launchpad: 120,
  logo: 600,
  quote: 60,
  swap: 30,
  live: 60,
  stealth: 60,
  vaultKeys: 30,
  wallet: 30,
  tx: 120,
  bridgeQuote: 20,
  bridgeStatus: 60,
  referral: 30,
  referralClaim: 10,
  price: 120,
  campaign: 60,
  campaignRecord: 20,
};

export const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
/** A positive integer amount in base units, at most 2^128 - 1 (checked again after parsing). */
export const WEI = /^[1-9][0-9]{0,38}$/;

export const MAX_UINT128 = (1n << 128n) - 1n;

/** Checksummed form of an address that already matched ADDRESS; mixed case input is not trusted as a checksum. */
export function toAddress(value: string): Address {
  return getAddress(value.toLowerCase());
}
