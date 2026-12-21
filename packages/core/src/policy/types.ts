import type { Address } from "viem";
import type { CodeRef, NextStepCode, RuleCode, SummaryCode, Verdict } from "../codes";
import type { Intent } from "../decoder/types";
import type { LabelledAddress, RegistryEntry } from "../types";

export const REQUEST_KINDS = ["transaction", "typedData", "personalSign", "authorization"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];

export interface AddressBookInput {
  address: string;
  /** Unix seconds (milliseconds are accepted and detected) or an ISO 8601 string. */
  addedAt: number | string;
  /** `recipient` (default) for transfers, `contract` for user-added contracts. */
  kind?: "recipient" | "contract";
  label?: string;
}

export interface FirewallContext {
  chainId: number;
  from?: string;
  origin?: string;
  mode: "strict" | "normal";
  addressBook?: AddressBookInput[];
  /**
   * Addresses this wallet has paid or used before. They only feed the look-alike check and never make
   * a recipient trusted: an address poisoner copies exactly these.
   */
  seen?: string[];
  /** Defaults to the chain's registry snapshot in `config/chains/<id>.json`. */
  registry?: RegistryEntry[];
  /** Defaults to the chain's SafeSwap deployments in `config/chains/<id>.json`. */
  safeSwap?: string[];
  /** Defaults to the chain's verified EIP-7702 delegates. */
  knownDelegates?: LabelledAddress[];
  /** Unix seconds; defaults to the current time. */
  now?: number;
  /** Native value a normal-mode account may send to a new address; defaults to 0.01 ETH. */
  normalLimitWei?: string;
}

export interface FirewallRequest {
  kind: RequestKind;
  payload: unknown;
  context: FirewallContext;
}

/** Same shape as the `POST /api/decode` response in docs/specs/api.md. */
export interface DecodeResult {
  intent: Intent;
  summary: CodeRef<SummaryCode>;
  verdict: Verdict;
  reasons: CodeRef<RuleCode>[];
  nextStep: CodeRef<NextStepCode>;
}

export interface BookEntry {
  address: Address;
  addedAt: number;
  kind: "recipient" | "contract";
  label: string | null;
}

export interface PolicyContext {
  chainId: number;
  from: Address | null;
  originHost: string | null;
  originPort: string | null;
  mode: "strict" | "normal";
  now: number;
  book: BookEntry[];
  seen: Address[];
  registry: RegistryEntry[];
  safeSwap: Address[];
  knownDelegates: LabelledAddress[];
  normalLimitWei: bigint;
}

export interface Finding {
  verdict: Verdict;
  reason: CodeRef<RuleCode>;
  next: NextStepCode;
}

export interface Assessment {
  summary: CodeRef<SummaryCode>;
  findings: Finding[];
}
