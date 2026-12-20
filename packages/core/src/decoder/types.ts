import type { Address, Hex } from "viem";

/** Decimal string of raw token units, or "unlimited" when the value is effectively infinite. */
export type Amount = string;

export interface NativeTransferIntent {
  type: "native_transfer";
  to: Address;
  value: string;
}

export interface Erc20ApproveIntent {
  type: "erc20_approve" | "erc20_increase_allowance";
  token: Address;
  spender: Address;
  amount: Amount;
}

export interface Erc20TransferIntent {
  type: "erc20_transfer";
  token: Address;
  to: Address;
  amount: Amount;
}

/** `transferFrom(address,address,uint256)` is shared by ERC-20 (amount) and ERC-721 (token id). */
export interface TransferFromIntent {
  type: "transfer_from";
  token: Address;
  from: Address;
  to: Address;
  amountOrId: string;
}

export interface NftApprovalForAllIntent {
  type: "nft_set_approval_for_all";
  token: Address;
  operator: Address;
  approved: boolean;
}

export interface NftSafeTransferIntent {
  type: "nft_safe_transfer_from";
  token: Address;
  from: Address;
  to: Address;
  tokenId: string;
  amount: string | null;
}

export interface AllowanceApproveIntent {
  type: "allowance_approve";
  allowanceContract: Address;
  token: Address;
  spender: Address;
  amount: Amount;
  expiration: number;
}

export interface AllowanceLockdownIntent {
  type: "allowance_lockdown";
  allowanceContract: Address;
  pairs: { token: Address; spender: Address }[];
}

export type BatchVia =
  | "multicall"
  | "multicall_deadline"
  | "aggregate"
  | "aggregate3"
  | "aggregate3_value"
  | "try_aggregate"
  | "erc7579_single"
  | "erc7579_batch"
  | "account_execute"
  | "account_execute_batch";

export interface DecodedCall {
  to: Address | null;
  value: string;
  intent: Intent;
}

export interface BatchIntent {
  type: "batch";
  via: BatchVia;
  container: Address | null;
  calls: DecodedCall[];
}

export interface ContractCallIntent {
  type: "contract_call";
  to: Address;
  selector: Hex | null;
  value: string;
}

/** A call to the Quantum Vault. `amount` is in wei; `to` is set when the call names another address. */
export interface VaultIntent {
  type: "vault";
  action: "open" | "deposit" | "deposit_to" | "send" | "to_vault" | "cancel_exit" | "rotate" | "exit_request" | "exit_finish";
  vault: Address;
  to: Address | null;
  amount: string;
}

/** Private receiving: a payment to a fresh address with its announcement, or a new key to be paid under. */
export interface StealthIntent {
  type: "stealth";
  action: "send" | "register";
  to: Address | null;
  amount: string;
}

export interface ContractDeployIntent {
  type: "contract_deploy";
  value: string;
}

export interface DelegatecallIntent {
  type: "delegatecall";
  container: Address | null;
  target: Address;
}

export interface PermitIntent {
  type: "permit";
  standard: "eip2612" | "allowed_flag";
  token: Address | null;
  owner: Address | null;
  spender: Address;
  amount: Amount;
  deadline: string | null;
}

export interface SignedAllowanceIntent {
  type: "signed_allowance";
  verifyingContract: Address | null;
  spender: Address;
  details: { token: Address; amount: Amount; expiration: string }[];
  sigDeadline: string | null;
}

export interface SignedTransferIntent {
  type: "signed_transfer";
  verifyingContract: Address | null;
  spender: Address;
  permitted: { token: Address; amount: Amount }[];
  deadline: string | null;
  witness: boolean;
}

export interface MarketplaceOrderIntent {
  type: "marketplace_order";
  verifyingContract: Address | null;
  primaryType: string;
  signals: string[];
}

export interface TypedDataIntent {
  type: "typed_data";
  primaryType: string;
  verifyingContract: Address | null;
  permitLikeFields: string[];
}

export interface SiweIntent {
  type: "siwe";
  domain: string;
  address: Address | null;
  uri: string | null;
  chainId: number | null;
  statement: string | null;
  expirationTime: string | null;
}

export interface MessageIntent {
  type: "message";
  text: string;
}

export interface BlindSignatureIntent {
  type: "blind_signature";
  bytes: number;
}

export interface Delegation7702Intent {
  type: "delegation_7702";
  delegate: Address;
  chainId: number;
  nonce: string;
  revoke: boolean;
}

export interface MalformedIntent {
  type: "malformed";
  reason: string;
}

export type Intent =
  | NativeTransferIntent
  | Erc20ApproveIntent
  | Erc20TransferIntent
  | TransferFromIntent
  | NftApprovalForAllIntent
  | NftSafeTransferIntent
  | AllowanceApproveIntent
  | AllowanceLockdownIntent
  | BatchIntent
  | ContractCallIntent
  | VaultIntent
  | StealthIntent
  | ContractDeployIntent
  | DelegatecallIntent
  | PermitIntent
  | SignedAllowanceIntent
  | SignedTransferIntent
  | MarketplaceOrderIntent
  | TypedDataIntent
  | SiweIntent
  | MessageIntent
  | BlindSignatureIntent
  | Delegation7702Intent
  | MalformedIntent;

/** Approvals at or above 2^128 raw units are treated as unlimited: no real supply is that large. */
export const UNLIMITED_THRESHOLD = 2n ** 128n;

export function formatAmount(value: bigint): Amount {
  return value >= UNLIMITED_THRESHOLD ? "unlimited" : value.toString();
}
