import { errorLabel, type Params } from "../lib/api";
import { fmtEth } from "../lib/format";

const CODES: Record<string, string> = {
  intent_native_transfer: "Sends {value} ETH to {to}.",
  intent_native_transfer_zero: "An empty call that moves nothing.",
  intent_erc20_approve: "Lets {spender} move up to {amount} of this token.",
  intent_erc20_approve_unlimited: "Lets {spender} move all of this token, now and later.",
  intent_erc20_revoke: "Removes the permission given to {spender}.",
  intent_erc20_increase_allowance: "Raises what {spender} may move by {amount}.",
  intent_erc20_increase_allowance_unlimited: "Raises what {spender} may move to unlimited.",
  intent_erc20_transfer: "Sends {amount} of the token to {to}.",
  intent_transfer_from: "Moves tokens from {from} to {to}.",
  intent_nft_approve_all: "Gives {operator} control of every NFT you hold in this collection.",
  intent_nft_revoke_all: "Removes {operator} from your NFTs in this collection.",
  intent_nft_transfer: "Sends NFT #{tokenId} to {to}.",
  intent_allowance_approve: "Sets an allowance for {spender} in the shared allowance contract.",
  intent_allowance_approve_unlimited: "Sets an unlimited allowance for {spender} in the shared allowance contract.",
  intent_allowance_revoke: "Revokes {count} allowances in the shared allowance contract.",
  intent_batch: "Runs {count} actions in one go.",
  intent_contract_call: "Calls the contract {to}.",
  intent_vault_open: "Opens your Quantum Vault with {value} ETH.",
  intent_vault_open_empty: "Opens your Quantum Vault.",
  intent_vault_deposit: "Moves {value} ETH into your Quantum Vault.",
  intent_vault_deposit_to: "Moves {value} ETH into the Quantum Vault of {to}.",
  intent_vault_send: "Sends {value} ETH from your Quantum Vault to {to}.",
  intent_vault_to_vault: "Moves {value} ETH from your Quantum Vault to the vault of {to}.",
  intent_vault_cancel_exit: "Cancels the exit of your Quantum Vault.",
  intent_vault_rotate: "Hands your Quantum Vault to your next Quantum Key.",
  intent_vault_exit_request: "Asks to move everything in your Quantum Vault to {to} after the waiting period.",
  intent_vault_exit_finish: "Finishes the exit and empties your Quantum Vault to its exit address.",
  intent_stealth_send: "Sends {value} ETH privately to the fresh address {to}.",
  intent_stealth_register: "Turns on private receiving for this address.",
  intent_contract_deploy: "Deploys a new contract.",
  intent_delegatecall: "Runs code from {target} as if it were your account.",
  intent_permit: "A signature that lets {spender} spend your tokens without another approval.",
  intent_permit_unlimited: "A signature that lets {spender} spend all of your tokens.",
  intent_permit_revoke: "A signature that sets {spender}'s permission to zero.",
  intent_signed_allowance: "A signature that gives {spender} allowances on {count} tokens.",
  intent_signed_transfer: "A signature that lets {spender} take tokens once.",
  intent_marketplace_order: "A signed order that can sell your items.",
  intent_typed_data: "A structured signature of type {primaryType}.",
  intent_siwe: "Sign in to {domain}.",
  intent_message: "A readable message.",
  intent_blind_signature: "{bytes} bytes of unreadable data. You cannot know what it authorizes.",
  intent_delegate_7702: "Hands control of this address to the contract {delegate}.",
  intent_undelegate_7702: "Removes the delegation from this address.",
  intent_malformed: "This request could not be read.",

  rule_malformed_request: "An unreadable request is refused.",
  rule_chain_mismatch: "Signed for network {got}, but you are on network {expected}.",
  rule_unlimited_approval: "Unlimited amounts are refused.",
  rule_spender_not_allowed: "{spender} is not a verified contract.",
  rule_spender_allowed: "{spender} is verified.",
  rule_approve_zero: "Revoking is always allowed.",
  rule_operator_not_registry: "{operator} is not a verified operator.",
  rule_operator_registry_timelock: "{operator} is verified, but needs your timelocked approval first.",
  rule_revoke: "This removes a permission.",
  rule_recipient_self: "Goes to your own account.",
  rule_recipient_mature: "{recipient} has been in your address book for more than 24 hours.",
  rule_recipient_not_mature: "{recipient} was added less than 24 hours ago.",
  rule_recipient_unknown: "{recipient} is not in your address book.",
  rule_recipient_lookalike: "{recipient} imitates {imitates} from your address book.",
  rule_normal_limit_exceeded: "Above the limit for new addresses in normal mode.",
  rule_transfer_from_self: "Pulling tokens out of your own account this way is refused.",
  rule_contract_allowed: "{contract} is verified or one you added.",
  rule_contract_not_mature: "{contract} was added less than 24 hours ago.",
  rule_contract_not_allowed: "{contract} is not verified and not in your list.",
  rule_vault_own: "This stays in your own vault.",
  rule_vault_exit_self: "Everything goes back to your own wallet.",
  rule_vault_exit_foreign: "This would hand your whole vault to another address.",
  rule_vault_exit_finish: "Check the exit address before you finish.",
  rule_stealth_fresh: "A private payment always goes to a new address. Sign only a payment you started.",
  rule_stealth_register: "Private payments to you will follow this key. Sign only if you turned this on in Qi Wallet.",
  rule_contract_deploy: "Deploying contracts from your account is refused.",
  rule_delegatecall: "Running foreign code as your account is refused.",
  rule_batch_container_self: "A batch through your own account, each action checked.",
  rule_zero_value: "Nothing moves.",
  rule_permit_spender_not_allowed: "Permit signatures to {spender} are refused.",
  rule_marketplace_order: "Order signatures are refused unless the marketplace is verified.",
  rule_typed_data_permit_like: "Hidden spender or operator fields: {fields}.",
  rule_typed_data_unverified: "What this signature authorizes cannot be verified.",
  rule_siwe_domain_match: "The sign-in domain matches the site.",
  rule_siwe_domain_mismatch: "Sign-in for {domain}, but you are on {origin}.",
  rule_siwe_origin_unknown: "The site asking is unknown.",
  rule_siwe_address_mismatch: "The sign-in names a different address.",
  rule_siwe_chain_mismatch: "The sign-in names network {got}, not {expected}.",
  rule_siwe_malformed: "The sign-in message is broken.",
  rule_siwe_expired: "The sign-in message has expired.",
  rule_readable_message: "Plain text you can read.",
  rule_blind_signature: "Blind signing is refused.",
  rule_delegate_unknown: "Delegation to the unknown contract {delegate} is always refused.",
  rule_delegate_known: "{delegate} is a known account contract. Check it is the one you meant.",
  rule_delegate_revoke: "This removes the delegation.",
  rule_authorization_all_chains: "Valid on every network, not only this one.",

  next_review_and_sign: "Review the details and sign if they match what you expect.",
  next_approve_exact: "Approve the exact amount instead.",
  next_use_safeswap: "Trade through Quantum Trade instead.",
  next_reject: "Reject this request.",
  next_add_to_address_book: "Add the address to your address book and wait 24 hours.",
  next_wait_maturity: "Wait until the 24 hour period ends.",
  next_check_address: "Compare the full address character by character.",
  next_verify_domain: "Open the site from a bookmark, not a link.",
  next_ask_readable_message: "Ask the site for a readable message.",
  next_check_delegate: "Check the delegate address before signing.",
  next_use_registry_operator: "Use a verified operator.",
  next_fix_request: "The request is broken. Ask the site to send it again.",

  check_code_present: "Contract code found",
  check_no_code: "No contract at this address",
  check_code_unavailable: "Contract code could not be read",
  check_main_asset: "Main asset on the allowlist",
  check_template_match: "Identical to an official launch template",
  check_template_none: "No launch template matched",
  check_template_mismatch: "Template code, but its launch record does not match",
  check_template_unavailable: "The launch record could not be read",
  check_launch_factory: "Launched by a known launchpad factory",
  check_covered_by_template: "Covered by the launch template",
  check_not_proxy: "Contract cannot be swapped out",
  check_proxy_eip1967: "Upgradeable proxy: the code can change",
  check_proxy_beacon: "Beacon proxy: the code can change",
  check_proxy_admin: "A proxy admin is set",
  check_minimal_proxy: "Fixed minimal proxy, checked through its target",
  check_delegatecall: "Can run replaceable code",
  check_delegated_account: "This address is a delegated account, not a token",
  check_owner_none: "No owner function",
  check_owner_renounced: "Ownership renounced",
  check_owner_active: "Owner {owner} still holds dangerous powers",
  check_owner_active_no_powers: "Owner {owner} has no dangerous powers",
  check_role_admin: "A role admin holds dangerous powers",
  check_selectors_none: "No mint, blacklist, fee or pause switches",
  check_selectors_dangerous: "Dangerous switches an owner can use: {categories}",
  check_selectors_unreachable: "Switches exist ({categories}) but nobody controls them",
  check_transfer_sim: "Buy and sell simulation passed: buying costs {buyCostBpsPct}%, selling costs {sellCostBpsPct}%",
  check_transfer_blocked: "Transfers are blocked in simulation",
  check_transfer_tax_high: "Trading costs above {thresholdBpsPct}%: buying {buyCostBpsPct}%, selling {sellCostBpsPct}%",
  check_transfer_sim_unavailable: "The trade could not be simulated",
  check_holders_ok: "Top 10 holders hold {top10BpsPct}%",
  check_holders_concentrated: "Top 10 holders hold {top10BpsPct}%, above {thresholdBpsPct}%",
  check_holders_unavailable: "Holder data could not be read",
  check_holders_indexing: "Holder data is still being indexed ({progress}%)",
  check_snipe_exemptions_ok: "{exemptWallets} wallets exempt from the launch tax",
  check_snipe_exemptions_high: "{exemptWallets} wallets were exempt from the launch tax and bought {exemptShareBpsPct}% of supply",
  check_snipe_exemptions_unavailable: "Launch exemptions could not be read",
  check_not_applicable: "Does not apply",
  check_ticker_unique: "Ticker does not copy a main asset",
  check_clone_ticker: "Ticker or name copies {imitates}",
  check_metadata_unavailable: "Symbol could not be read",
  check_engine_error: "The check could not finish",

  quantum_key_exposed: "Public key exposed on {chains}. A future quantum computer could derive the private key from it.",
  quantum_key_not_exposed: "No outgoing transaction on {chains}, so the public key is not exposed there.",
  account_contract: "A smart contract account on {chains}.",
  delegation_known: "Delegated to a known account contract on {chains}.",
  delegation_unknown: "Delegated to an unknown contract on {chains}. That contract can move everything.",
  approval_unlimited_unknown: "{count} unlimited approvals to unknown spenders on {chains}.",
  approval_unlimited_known: "{count} unlimited approvals to known spenders on {chains}.",
  approval_limited_unknown: "{count} limited approvals to unknown spenders on {chains}.",
  approval_nft_all_unknown: "{count} unknown operators can move all your NFTs on {chains}.",
  approval_nft_all_known: "{count} known operators can move all your NFTs on {chains}.",
  approvals_none: "No active approvals found.",
  approvals_partial: "Approval history on {chains} is incomplete.",
  approvals_unavailable: "Approval data is unavailable for {chains}.",
  poisoning_suspects: "{count} look-alike transfers on {chains}. Never copy addresses from history.",
  poisoning_none: "No look-alike transfers found.",
  poisoning_unavailable: "Transfer history is unavailable for {chains}.",
  chain_unavailable: "{chains} could not be read right now.",
};

/** Short names for Radar findings, shown above the full sentence. */
const FINDING_TITLES: Record<string, string> = {
  quantum_key_exposed: "Public key exposed",
  quantum_key_not_exposed: "Public key still hidden",
  account_contract: "Smart account",
  delegation_known: "Delegated account",
  delegation_unknown: "Delegated to an unknown contract",
  approval_unlimited_unknown: "Unlimited access for unknown spenders",
  approval_unlimited_known: "Unlimited access for known spenders",
  approval_limited_unknown: "Access for unknown spenders",
  approval_nft_all_unknown: "Unknown operators on your NFTs",
  approval_nft_all_known: "Known operators on your NFTs",
  approvals_none: "No open approvals",
  approvals_partial: "Approvals read in part",
  approvals_unavailable: "Approvals not read",
  poisoning_suspects: "Look-alike addresses",
  poisoning_none: "No look-alikes",
  poisoning_unavailable: "Transfer history not read",
  chain_unavailable: "Network not read",
};

export const findingTitle = (code: string): string => FINDING_TITLES[code] ?? humanize(code);

const HOME = 4663;

export function networkLabel(chainId: number, order: number): string {
  return chainId === HOME ? "This network" : `Network ${order + 1}`;
}

function networks(list: string): string {
  const ids = list.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
  const others = ids.filter((id) => id !== HOME).length;
  const rest = `${others} other network${others === 1 ? "" : "s"}`;
  if (!ids.includes(HOME)) return rest;
  return others === 0 ? "this network" : `this network and ${rest}`;
}

function humanize(code: string): string {
  const s = code.replace(/^(check|rule|intent|next|finding)_/, "").replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatParam(v: string | number | boolean): string {
  const s = String(v);
  return /^0x[0-9a-fA-F]{40}$/.test(s) ? `${s.slice(0, 6)}…${s.slice(-4)}` : s;
}

export function describe(code: string, params: Params = {}): string {
  // Error wording lives in one place, lib/api.ts (errorLabel), shared with errorMessage.
  if (code.startsWith("error_")) return errorLabel(code, params);
  const text = (CODES[code] ?? humanize(code)).replace(/\{(\w+)\}/g, (_, k: string) => {
    if (k === "chains") return networks(String(params.chains ?? ""));
    if (k.endsWith("Pct")) {
      const raw = Number(params[k.slice(0, -3)]);
      return Number.isFinite(raw) ? (raw / 100).toFixed(raw % 100 === 0 ? 0 : 1) : "?";
    }
    // Native amounts arrive in wei.
    if (k === "value") return fmtEth(String(params.value ?? "0"));
    const v = params[k];
    return v === undefined ? "" : formatParam(v);
  });
  const tidy = text.replace(/\s*\(\s*%?\s*\)/g, "");
  return tidy.charAt(0).toUpperCase() + tidy.slice(1);
}
