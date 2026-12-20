// Every user-facing outcome is a stable code; the web app owns the text.

export const VERDICTS = ["safe", "attention", "blocked"] as const;
export type Verdict = (typeof VERDICTS)[number];

export const INTENT_TYPES = [
  "native_transfer",
  "erc20_approve",
  "erc20_increase_allowance",
  "erc20_transfer",
  "transfer_from",
  "nft_set_approval_for_all",
  "nft_safe_transfer_from",
  "allowance_approve",
  "allowance_lockdown",
  "batch",
  "contract_call",
  "vault",
  "stealth",
  "contract_deploy",
  "delegatecall",
  "permit",
  "signed_allowance",
  "signed_transfer",
  "marketplace_order",
  "typed_data",
  "siwe",
  "message",
  "blind_signature",
  "delegation_7702",
  "malformed",
] as const;
export type IntentType = (typeof INTENT_TYPES)[number];

export const SUMMARY_CODES = [
  "intent_native_transfer",
  "intent_native_transfer_zero",
  "intent_erc20_approve",
  "intent_erc20_approve_unlimited",
  "intent_erc20_revoke",
  "intent_erc20_increase_allowance",
  "intent_erc20_increase_allowance_unlimited",
  "intent_erc20_transfer",
  "intent_transfer_from",
  "intent_nft_approve_all",
  "intent_nft_revoke_all",
  "intent_nft_transfer",
  "intent_allowance_approve",
  "intent_allowance_approve_unlimited",
  "intent_allowance_revoke",
  "intent_batch",
  "intent_contract_call",
  "intent_vault_open",
  "intent_vault_open_empty",
  "intent_vault_deposit",
  "intent_vault_deposit_to",
  "intent_vault_send",
  "intent_vault_to_vault",
  "intent_vault_cancel_exit",
  "intent_vault_rotate",
  "intent_vault_exit_request",
  "intent_vault_exit_finish",
  "intent_stealth_send",
  "intent_stealth_register",
  "intent_contract_deploy",
  "intent_delegatecall",
  "intent_permit",
  "intent_permit_unlimited",
  "intent_permit_revoke",
  "intent_signed_allowance",
  "intent_signed_transfer",
  "intent_marketplace_order",
  "intent_typed_data",
  "intent_siwe",
  "intent_message",
  "intent_blind_signature",
  "intent_delegate_7702",
  "intent_undelegate_7702",
  "intent_malformed",
] as const;
export type SummaryCode = (typeof SUMMARY_CODES)[number];

export const RULE_CODES = [
  "rule_malformed_request",
  "rule_chain_mismatch",
  "rule_unlimited_approval",
  "rule_spender_not_allowed",
  "rule_spender_allowed",
  "rule_approve_zero",
  "rule_operator_not_registry",
  "rule_operator_registry_timelock",
  "rule_revoke",
  "rule_recipient_self",
  "rule_recipient_mature",
  "rule_recipient_not_mature",
  "rule_recipient_unknown",
  "rule_recipient_lookalike",
  "rule_normal_limit_exceeded",
  "rule_transfer_from_self",
  "rule_contract_allowed",
  "rule_contract_not_mature",
  "rule_contract_not_allowed",
  "rule_vault_own",
  "rule_vault_exit_self",
  "rule_vault_exit_foreign",
  "rule_vault_exit_finish",
  "rule_stealth_fresh",
  "rule_stealth_register",
  "rule_contract_deploy",
  "rule_delegatecall",
  "rule_batch_container_self",
  "rule_zero_value",
  "rule_permit_spender_not_allowed",
  "rule_marketplace_order",
  "rule_typed_data_permit_like",
  "rule_typed_data_unverified",
  "rule_siwe_domain_match",
  "rule_siwe_domain_mismatch",
  "rule_siwe_origin_unknown",
  "rule_siwe_address_mismatch",
  "rule_siwe_chain_mismatch",
  "rule_siwe_malformed",
  "rule_siwe_expired",
  "rule_readable_message",
  "rule_blind_signature",
  "rule_delegate_unknown",
  "rule_delegate_known",
  "rule_delegate_revoke",
  "rule_authorization_all_chains",
] as const;
export type RuleCode = (typeof RULE_CODES)[number];

export const NEXT_STEP_CODES = [
  "next_review_and_sign",
  "next_approve_exact",
  "next_use_safeswap",
  "next_reject",
  "next_add_to_address_book",
  "next_wait_maturity",
  "next_check_address",
  "next_verify_domain",
  "next_ask_readable_message",
  "next_check_delegate",
  "next_use_registry_operator",
  "next_fix_request",
] as const;
export type NextStepCode = (typeof NEXT_STEP_CODES)[number];

export const CHECK_IDS = [
  "code_present",
  "main_asset",
  "template",
  "proxy",
  "owner",
  "selectors",
  "honeypot",
  "holders",
  "snipe_exemptions",
  "clone_ticker",
] as const;
export type CheckId = (typeof CHECK_IDS)[number];

export const CHECK_STATUSES = ["pass", "fail", "warn", "unavailable", "skipped"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export const CHECK_CODES = [
  "check_code_present",
  "check_no_code",
  "check_code_unavailable",
  "check_main_asset",
  "check_template_match",
  "check_template_none",
  "check_template_mismatch",
  "check_template_unavailable",
  "check_launch_factory",
  "check_covered_by_template",
  "check_not_proxy",
  "check_proxy_eip1967",
  "check_proxy_beacon",
  "check_proxy_admin",
  "check_minimal_proxy",
  "check_delegatecall",
  "check_delegated_account",
  "check_owner_none",
  "check_owner_renounced",
  "check_owner_active",
  "check_owner_active_no_powers",
  "check_role_admin",
  "check_selectors_none",
  "check_selectors_dangerous",
  "check_selectors_unreachable",
  "check_transfer_sim",
  "check_transfer_blocked",
  "check_transfer_tax_high",
  "check_transfer_sim_unavailable",
  "check_holders_ok",
  "check_holders_concentrated",
  "check_holders_unavailable",
  "check_holders_indexing",
  "check_snipe_exemptions_ok",
  "check_snipe_exemptions_high",
  "check_snipe_exemptions_unavailable",
  "check_not_applicable",
  "check_ticker_unique",
  "check_clone_ticker",
  "check_metadata_unavailable",
  "check_engine_error",
] as const;
export type CheckCode = (typeof CHECK_CODES)[number];

export const FINDING_CODES = [
  "quantum_key_exposed",
  "quantum_key_not_exposed",
  "account_contract",
  "delegation_known",
  "delegation_unknown",
  "approval_unlimited_unknown",
  "approval_unlimited_known",
  "approval_limited_unknown",
  "approval_nft_all_unknown",
  "approval_nft_all_known",
  "approvals_none",
  "approvals_partial",
  "approvals_unavailable",
  "poisoning_suspects",
  "poisoning_none",
  "poisoning_unavailable",
  "chain_unavailable",
] as const;
export type FindingCode = (typeof FINDING_CODES)[number];

export const FINDING_CATEGORIES = ["quantum", "drain", "approval"] as const;
export type FindingCategory = (typeof FINDING_CATEGORIES)[number];

export const SOURCE_STATUSES = ["ok", "partial", "unavailable"] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

export const API_ERROR_CODES = [
  "error_invalid_address",
  "error_invalid_request",
  "error_rate_limited",
  "error_not_found",
  "error_internal",
  "error_upstream_unavailable",
  "error_quote_unavailable",
  "error_amount_out_of_range",
  "error_signature_invalid",
  "error_self_referral",
  "error_code_unknown",
  "error_already_claimed",
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export type Code = SummaryCode | RuleCode | NextStepCode | CheckCode | FindingCode | ApiErrorCode;

/** Every code string the services can emit, for dictionary coverage checks in the web app. */
export const ALL_CODES: readonly Code[] = [
  ...SUMMARY_CODES,
  ...RULE_CODES,
  ...NEXT_STEP_CODES,
  ...CHECK_CODES,
  ...FINDING_CODES,
  ...API_ERROR_CODES,
];

export type CodeParams = Record<string, string | number | boolean>;

export interface CodeRef<C extends string = Code> {
  code: C;
  params: CodeParams;
}
