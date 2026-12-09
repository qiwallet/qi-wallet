import type { Address, PublicClient } from "viem";
import type { ChainConfig, CodeParams, FindingCategory, FindingCode, LogsSource, SourceStatus, Verdict } from "@qi/core";

export type AccountType = "eoa" | "contract" | "delegated";

export interface DelegateInfo {
  address: Address;
  known: boolean;
  label: string | null;
}

export type ApprovalKind = "erc20" | "nft_all" | "allowance_contract";

export interface ApprovalItem {
  token: Address;
  symbol: string | null;
  /** Token decimals for showing `amount`; null when the token does not answer or answers out of range. */
  decimals: number | null;
  spender: Address;
  kind: ApprovalKind;
  /** Raw units as a decimal string, "unlimited", or "all" for operator approvals. */
  amount: string;
  knownSpender: boolean;
}

export interface PoisoningSuspect {
  address: Address;
  imitates: Address;
  token: Address;
  zeroValue: boolean;
}

export interface ChainReport {
  chainId: number;
  name: string;
  ok: boolean;
  nonce: number | null;
  publicKeyExposed: boolean | null;
  accountType: AccountType | null;
  delegate: DelegateInfo | null;
  approvals: { status: SourceStatus; items: ApprovalItem[] };
  poisoning: { status: SourceStatus; suspects: PoisoningSuspect[] };
}

export interface Finding {
  code: FindingCode;
  severity: Verdict;
  category: FindingCategory;
  params: CodeParams;
}

/** Response of `GET /api/radar/:address` (docs/specs/api.md). */
export interface RadarReport {
  address: Address;
  checkedAt: string;
  partial: boolean;
  scores: { quantum: number; drain: number; approval: number };
  chains: ChainReport[];
  findings: Finding[];
}

export interface RadarChain {
  chain: ChainConfig;
  client: PublicClient;
  logs: LogsSource | null;
}
