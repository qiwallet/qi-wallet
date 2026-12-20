import { BaseError, ContractFunctionRevertedError, encodeAbiParameters, keccak256, pad, parseAbi, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import {
  explorerHolderCount,
  explorerHolderPage,
  skeleton,
  type CheckCode,
  type CheckId,
  type CheckStatus,
  type CodeParams,
  type ExplorerCursor,
  type HolderBalance,
  type HolderPage,
  type LogsSource,
} from "@qi/core";
import { delegatedTarget, hasDelegatecall, matchTemplate, minimalProxyTarget, pushedSelectors, wordToAddress } from "./bytecode";
import type { EngineConfig, LaunchTemplate } from "./config";
import { analyzeHolders, holdersFromReplay, replayTransfers, TRANSFER_TOPIC, type Replay } from "./holders";
import { findDangerous, OWNER_SELECTORS, ROLE_SELECTORS } from "./selectors";
import { findHolders, probeAmount, probeTransfer, PROBE_RECEIVER, type HolderCandidate } from "./simulation";
import type { CheckResult, HolderSource, PoolCostSource } from "./types";

export const SLOTS = {
  eip1967Implementation: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  eip1967Beacon: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
  eip1967Admin: "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
} as const;

const DEAD: Address = "0x000000000000000000000000000000000000dEaD";

export function result(id: CheckId, status: CheckStatus, code: CheckCode, mandatory: boolean, params: CodeParams = {}): CheckResult {
  return { check: { id, status, code, params }, mandatory };
}

export interface TokenFacts {
  address: Address;
  code: Hex;
  /** Code whose functions are analysed: the token's own code, or its EIP-1167 target's. */
  logicCode: Hex;
  minimalProxyOf: Address | null;
  totalSupply: bigint | null;
  symbol: string | null;
  name: string | null;
}

export interface CheckOptions {
  client: PublicClient;
  config: EngineConfig;
  logs: LogsSource | null;
  holders: HolderSource | null;
  poolCost: PoolCostSource | null;
  explorerApiUrl: string | null;
  explorerApiKey: string | null;
  taxThresholdBps: number;
  top10ThresholdBps: number;
  maxExemptWallets: number;
  maxExemptShareBps: number;
  sourceTimeoutMs: number;
}

export interface TemplateOutcome {
  template: LaunchTemplate | null;
  curve: Address | null;
  creator: Address | null;
}

async function storageWord(client: PublicClient, address: Address, slot: Hex): Promise<bigint> {
  const value = await client.getStorageAt({ address, slot });
  return value === undefined || value === "0x" ? 0n : BigInt(value);
}

const PROOF_ABI = parseAbi([
  "function hookOf(address token) view returns (address)",
  "function launchFactory() view returns (address)",
  "function token() view returns (address)",
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
]);
const POOL_KEY = [
  {
    type: "tuple",
    components: [
      { name: "currency0", type: "address" },
      { name: "currency1", type: "address" },
      { name: "fee", type: "uint24" },
      { name: "tickSpacing", type: "int24" },
      { name: "hooks", type: "address" },
    ],
  },
] as const;

type ProofRecord = "confirmed" | "absent" | "unavailable";

/** A revert means the record is absent; any other failure means it could not be checked. */
function failure(error: unknown): ProofRecord {
  return error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionRevertedError) ? "absent" : "unavailable";
}

async function readAddress(client: PublicClient, address: Address, functionName: "launchFactory" | "token"): Promise<Address | ProofRecord> {
  try {
    return await client.readContract({ address, abi: PROOF_ABI, functionName });
  } catch (error) {
    return failure(error);
  }
}

/**
 * The on-chain proof behind a template match (see `TemplateProof`). The instant-launch factory
 * answers hookOf with the token's hook and reverts for any address it did not launch; a curve
 * must match a recorded curve template and point back at the token; a factory-hooked pool exists
 * only when the factory created it, because the hook refuses every other initializer.
 */
async function prove(opts: CheckOptions, facts: TokenFacts, template: LaunchTemplate, immutables: { [offset: number]: Hex }): Promise<{ record: ProofRecord; outcome: TemplateOutcome }> {
  const creators = template.creatorOffsets.map((o) => wordToAddress(immutables[o]!));
  const creator = creators[0] ?? null;
  const absent = { record: "absent" as const, outcome: { template: null, curve: null, creator: null } };
  if (creators.some((c) => c !== creator)) return absent;
  const confirmed = (curve: Address | null = null) => ({ record: "confirmed" as const, outcome: { template, curve, creator } });

  switch (template.verify) {
    case "code":
      return confirmed();
    case "launch_factory": {
      const factory = await readAddress(opts.client, facts.address, "launchFactory");
      if (factory === "unavailable") return { ...absent, record: "unavailable" };
      return factory === template.factory ? confirmed() : absent;
    }
    case "hook": {
      try {
        const hook = await opts.client.readContract({ address: template.factory, abi: PROOF_ABI, functionName: "hookOf", args: [facts.address] });
        return hook === zeroAddress ? absent : confirmed();
      } catch (error) {
        return failure(error) === "absent" ? absent : { ...absent, record: "unavailable" };
      }
    }
    case "curve": {
      const curve = wordToAddress(immutables[template.curveOffset!]!);
      let curveCode: Hex | undefined;
      try {
        curveCode = await opts.client.getCode({ address: curve });
      } catch {
        return { ...absent, record: "unavailable" };
      }
      if (!curveCode || !template.companions.some((c) => matchTemplate(curveCode, c).matched)) return absent;
      const back = await readAddress(opts.client, curve, "token");
      if (back === "unavailable") return { ...absent, record: "unavailable" };
      return back === facts.address ? confirmed(curve) : absent;
    }
    case "pool": {
      const pool = template.pool!;
      const id = keccak256(encodeAbiParameters(POOL_KEY, [{ currency0: zeroAddress, currency1: facts.address, fee: pool.fee, tickSpacing: pool.tickSpacing, hooks: template.factory }]));
      try {
        const [sqrtPriceX96] = await opts.client.readContract({ address: opts.config.stateView, abi: PROOF_ABI, functionName: "getSlot0", args: [id] });
        return sqrtPriceX96 > 0n ? confirmed() : absent;
      } catch (error) {
        return failure(error) === "absent" ? absent : { ...absent, record: "unavailable" };
      }
    }
  }
}

export async function checkTemplate(opts: CheckOptions, facts: TokenFacts): Promise<{ result: CheckResult; outcome: TemplateOutcome }> {
  const none: TemplateOutcome = { template: null, curve: null, creator: null };
  for (const template of opts.config.templates) {
    const match = matchTemplate(facts.code, template);
    if (!match.matched) continue;
    const { record, outcome } = await prove(opts, facts, template, match.immutables);
    if (record === "unavailable") {
      return { result: result("template", "unavailable", "check_template_unavailable", true, { template: template.id }), outcome: none };
    }
    if (record === "absent") {
      return { result: result("template", "fail", "check_template_mismatch", true, { template: template.id }), outcome: none };
    }
    return { result: result("template", "pass", "check_template_match", true, { template: template.id, venue: template.venue }), outcome };
  }
  return { result: result("template", "skipped", "check_template_none", false), outcome: none };
}

export async function checkProxy(opts: CheckOptions, facts: TokenFacts): Promise<CheckResult> {
  const delegated = delegatedTarget(facts.code);
  if (delegated) return result("proxy", "fail", "check_delegated_account", true, { target: delegated });
  const [impl, beacon, admin] = await Promise.all([
    storageWord(opts.client, facts.address, SLOTS.eip1967Implementation),
    storageWord(opts.client, facts.address, SLOTS.eip1967Beacon),
    storageWord(opts.client, facts.address, SLOTS.eip1967Admin),
  ]);
  if (beacon !== 0n) return result("proxy", "fail", "check_proxy_beacon", true);
  if (impl !== 0n) return result("proxy", "fail", "check_proxy_eip1967", true);
  if (admin !== 0n) return result("proxy", "fail", "check_proxy_admin", true);
  if (hasDelegatecall(facts.logicCode)) return result("proxy", "fail", "check_delegatecall", true);
  if (facts.minimalProxyOf) return result("proxy", "pass", "check_minimal_proxy", true, { implementation: facts.minimalProxyOf });
  return result("proxy", "pass", "check_not_proxy", true);
}

interface OwnerState {
  owner: Address | null;
  hasOwnerFunction: boolean;
  roleAdmin: boolean;
}

async function readOwner(client: PublicClient, address: Address, selectors: ReadonlySet<string>): Promise<OwnerState> {
  const abi = parseAbi(["function owner() view returns (address)", "function getOwner() view returns (address)", "function getRoleMemberCount(bytes32) view returns (uint256)"]);
  let owner: Address | null = null;
  let hasOwnerFunction = false;
  for (const fn of ["owner", "getOwner"] as const) {
    if (!selectors.has(OWNER_SELECTORS[fn])) continue;
    try {
      owner = await client.readContract({ address, abi, functionName: fn });
      hasOwnerFunction = true;
      break;
    } catch {
      continue;
    }
  }
  let roleAdmin = false;
  if (selectors.has(ROLE_SELECTORS.grantRole) || selectors.has(ROLE_SELECTORS.hasRole)) {
    roleAdmin = true;
    if (selectors.has(ROLE_SELECTORS.getRoleMemberCount)) {
      const count = await client
        .readContract({ address, abi, functionName: "getRoleMemberCount", args: [pad("0x00", { size: 32 })] })
        .catch(() => null);
      if (count === 0n) roleAdmin = false;
    }
  }
  return { owner, hasOwnerFunction, roleAdmin };
}

function isRenounced(owner: Address | null): boolean {
  return owner === null || owner === zeroAddress || owner.toLowerCase() === DEAD.toLowerCase();
}

/** Owner and selector checks together: an owner only matters when it holds a dangerous power. */
export async function checkOwnerAndSelectors(opts: CheckOptions, facts: TokenFacts): Promise<CheckResult[]> {
  const selectors = pushedSelectors(facts.logicCode);
  const dangerous = findDangerous(selectors);
  const categories = [...new Set(dangerous.map((d) => d.category))];
  const state = await readOwner(opts.client, facts.address, selectors);
  const ownerActive = state.hasOwnerFunction && !isRenounced(state.owner);
  const controller = ownerActive || state.roleAdmin;

  let owner: CheckResult;
  if (state.roleAdmin && dangerous.length > 0) owner = result("owner", "fail", "check_role_admin", true);
  else if (ownerActive && dangerous.length > 0) owner = result("owner", "fail", "check_owner_active", true, { owner: state.owner! });
  else if (ownerActive) owner = result("owner", "pass", "check_owner_active_no_powers", true, { owner: state.owner! });
  else if (state.hasOwnerFunction) owner = result("owner", "pass", "check_owner_renounced", true);
  else owner = result("owner", "pass", "check_owner_none", true);

  let powers: CheckResult;
  if (dangerous.length === 0) powers = result("selectors", "pass", "check_selectors_none", true);
  else if (controller) powers = result("selectors", "fail", "check_selectors_dangerous", true, { categories: categories.join(", ") });
  else powers = result("selectors", "pass", "check_selectors_unreachable", true, { categories: categories.join(", ") });
  return [owner, powers];
}

export interface SimulationOutcome {
  result: CheckResult;
  pools: Address[];
}

export async function checkHoneypot(opts: CheckOptions, facts: TokenFacts, template: TemplateOutcome): Promise<SimulationOutcome> {
  let holders: HolderCandidate[];
  try {
    holders = await findHolders(opts.client, facts.address, {
      poolManager: opts.config.poolManager,
      concentratedFactory: opts.config.concentratedFactory,
      pairFactory: opts.config.pairFactory,
      quoteAssets: [opts.config.weth, opts.config.usdg],
    });
  } catch {
    return { result: result("honeypot", "unavailable", "check_transfer_sim_unavailable", true), pools: [] };
  }
  const pools = holders.filter((h) => h.role === "pool" || h.role === "pair").map((h) => h.address);
  const holder = holders[0];
  if (!holder) return { result: result("honeypot", "unavailable", "check_transfer_sim_unavailable", true, { reason: "no_holder" }), pools };

  let curveFees = { feeBps: 0, creatorTaxBps: 0, snipeTaxBps: 0 };
  if (template.curve) {
    const abi = parseAbi([
      "function graduated() view returns (bool)",
      "function feeBps() view returns (uint256)",
      "function creatorTaxBps() view returns (uint256)",
      "function currentSnipeTaxBps(address) view returns (uint256)",
    ]);
    const curve = template.curve;
    const graduated = await opts.client.readContract({ address: curve, abi, functionName: "graduated" }).catch(() => null);
    if (graduated === false) {
      const [fee, creator, snipe] = await Promise.all([
        opts.client.readContract({ address: curve, abi, functionName: "feeBps" }).catch(() => null),
        opts.client.readContract({ address: curve, abi, functionName: "creatorTaxBps" }).catch(() => null),
        opts.client.readContract({ address: curve, abi, functionName: "currentSnipeTaxBps", args: [PROBE_RECEIVER] }).catch(() => null),
      ]);
      if (fee === null || creator === null || snipe === null) {
        return { result: result("honeypot", "unavailable", "check_transfer_sim_unavailable", true, { reason: "curve_settings" }), pools };
      }
      curveFees = { feeBps: Number(fee), creatorTaxBps: Number(creator), snipeTaxBps: Number(snipe) };
    }
  }

  let pool: { buyBps: number; sellBps: number } | null = null;
  if (opts.poolCost) {
    try {
      pool = await opts.poolCost(facts.address);
    } catch {
      return { result: result("honeypot", "unavailable", "check_transfer_sim_unavailable", true, { reason: "pool_cost" }), pools };
    }
  }

  try {
    const sim = await probeTransfer(opts.client, facts.address, holder, probeAmount(holder.balance, facts.totalSupply));
    const buyCost = sim.buyTaxBps + curveFees.feeBps + curveFees.creatorTaxBps + curveFees.snipeTaxBps + (pool?.buyBps ?? 0);
    const sellCost = sim.sellTaxBps + curveFees.feeBps + (pool?.sellBps ?? 0);
    const params: CodeParams = {
      buyCostBps: buyCost,
      sellCostBps: sellCost,
      buyTaxBps: sim.buyTaxBps,
      sellTaxBps: sim.sellTaxBps,
      holder: holder.role,
      ...(template.curve ? { curveFeeBps: curveFees.feeBps, creatorTaxBps: curveFees.creatorTaxBps, snipeTaxBps: curveFees.snipeTaxBps } : {}),
    };
    if (!sim.sentOk || !sim.returnOk || sim.received === 0n) return { result: result("honeypot", "fail", "check_transfer_blocked", true, params), pools };
    if (buyCost > opts.taxThresholdBps || sellCost > opts.taxThresholdBps) {
      return { result: result("honeypot", "fail", "check_transfer_tax_high", true, { ...params, thresholdBps: opts.taxThresholdBps }), pools };
    }
    return { result: result("honeypot", "pass", "check_transfer_sim", true, params), pools };
  } catch {
    return { result: result("honeypot", "unavailable", "check_transfer_sim_unavailable", true, { reason: "simulation_error" }), pools };
  }
}

/** Explorer pages read at most per check: enough for ten holders after the protocol exclusions. */
const EXPLORER_MAX_PAGES = 4;

async function explorerHolders(opts: CheckOptions, facts: TokenFacts, excluded: ReadonlySet<Address>, signal: AbortSignal): Promise<{ holders: HolderBalance[]; total: number | null } | null> {
  const base = opts.explorerApiUrl;
  if (!base) return null;
  const apiKey = opts.explorerApiKey ?? undefined;
  const auth = apiKey ? { apiKey } : {};
  const count = explorerHolderCount(base, facts.address, opts.sourceTimeoutMs, { signal, ...auth }).catch(() => null);
  const holders: HolderBalance[] = [];
  let cursor: ExplorerCursor | null = null;
  for (let page = 0; page < EXPLORER_MAX_PAGES; page += 1) {
    const next: HolderPage = await explorerHolderPage(base, facts.address, opts.sourceTimeoutMs, { signal, ...auth, cursor });
    holders.push(...next.holders);
    const counted = holders.filter((h) => !excluded.has(h.address)).length;
    if (!next.next || counted >= 10) break;
    cursor = next.next;
  }
  return holders.length > 0 ? { holders, total: await count } : null;
}

/**
 * Top-10 concentration from the first source that answers: the host's Transfer index (complete,
 * with funding clusters), the explorer's holder list (largest holders, no clusters), then a replay
 * of the archive Transfer logs. Fails closed when none answers.
 */
export async function checkHolders(opts: CheckOptions, facts: TokenFacts, excluded: ReadonlySet<Address>): Promise<CheckResult> {
  if (facts.totalSupply === null || facts.totalSupply === 0n) return result("holders", "unavailable", "check_holders_unavailable", true, { reason: "supply" });
  const signal = AbortSignal.timeout(opts.sourceTimeoutMs);
  let indexing: { progress: number | null } | null = null;

  if (opts.holders) {
    try {
      const lookup = await opts.holders(facts.address);
      if (lookup.status === "ready" && lookup.snapshot.holders.length > 0) {
        const { holders, firstIn, source } = lookup.snapshot;
        const replay: Replay = { balances: new Map(holders.map((h) => [h.address, h.balance])), firstIn: new Map(firstIn) };
        return holdersResult(opts, analyzeHolders(holders, facts.totalSupply, excluded, replay), source, null);
      }
      if (lookup.status === "indexing") indexing = { progress: lookup.progress };
    } catch {
      // Fall through to the explorer holders list.
    }
  }
  try {
    const listed = await explorerHolders(opts, facts, excluded, signal);
    if (listed) return holdersResult(opts, analyzeHolders(listed.holders, facts.totalSupply, excluded, null), "explorer_holders", listed.total);
  } catch {
    // Fall through to the archive logs.
  }
  if (opts.logs) {
    try {
      const history = await opts.logs.getLogs({ address: facts.address, topics: [TRANSFER_TOPIC] }, { signal, timeoutMs: opts.sourceTimeoutMs });
      if (history.status === "ok" && history.logs.length > 0) {
        const replay = replayTransfers(history.logs);
        return holdersResult(opts, analyzeHolders(holdersFromReplay(replay), facts.totalSupply, excluded, replay), opts.logs.kind, null);
      }
    } catch {
      // Reported as unavailable below.
    }
  }
  if (indexing) return result("holders", "unavailable", "check_holders_indexing", true, indexing.progress === null ? {} : { progress: indexing.progress });
  return result("holders", "unavailable", "check_holders_unavailable", true);
}

function holdersResult(opts: CheckOptions, analysis: ReturnType<typeof analyzeHolders>, source: string, total: number | null): CheckResult {
  const params: CodeParams = {
    top10Bps: analysis.top10Bps,
    thresholdBps: opts.top10ThresholdBps,
    holders: total ?? analysis.holdersCounted,
    clustered: analysis.clustered,
    source,
  };
  return analysis.top10Bps > opts.top10ThresholdBps
    ? result("holders", "fail", "check_holders_concentrated", true, params)
    : result("holders", "pass", "check_holders_ok", true, params);
}

/**
 * Blocks after the launch block searched for exemption events. The curve emits them in the launch
 * transaction (observed on chain 4663, 2026-12-09); the margin covers a late first block.
 */
export const SNIPE_EXEMPT_WINDOW_BLOCKS = 50_000n;

export async function checkSnipeExemptions(
  opts: CheckOptions,
  facts: TokenFacts,
  template: TemplateOutcome,
  launchBlock: bigint | null = null,
): Promise<CheckResult> {
  if (template.template?.id !== "venue_1_v2_token" || !template.curve) return result("snipe_exemptions", "skipped", "check_not_applicable", false);
  if (!opts.logs) return result("snipe_exemptions", "unavailable", "check_snipe_exemptions_unavailable", true);
  try {
    const signal = AbortSignal.timeout(opts.sourceTimeoutMs);
    const range = launchBlock === null ? {} : { fromBlock: launchBlock, toBlock: launchBlock + SNIPE_EXEMPT_WINDOW_BLOCKS };
    const events = await opts.logs.getLogs({ address: template.curve, topics: [opts.config.snipeExemptTopic], ...range }, { signal, timeoutMs: opts.sourceTimeoutMs });
    // A full-history scan that finds nothing is treated as unread; a bounded launch window that finds nothing means no exemptions.
    if (events.status !== "ok" || (events.logs.length === 0 && launchBlock === null)) return result("snipe_exemptions", "unavailable", "check_snipe_exemptions_unavailable", true);
    const exempt = new Set<Address>();
    for (const log of events.logs) {
      const topic = log.topics[1];
      if (topic) exempt.add(wordToAddress(topic));
    }
    const extra = [...exempt].filter((a) => a !== template.creator);
    const balances = await Promise.all(
      [...exempt].map((a) =>
        opts.client
          .readContract({ address: facts.address, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [a] })
          .catch(() => 0n),
      ),
    );
    const held = balances.reduce((s, b) => s + b, 0n);
    const shareBps = facts.totalSupply && facts.totalSupply > 0n ? Number((held * 10_000n) / facts.totalSupply) : 0;
    const params: CodeParams = { exemptWallets: extra.length, exemptShareBps: shareBps, maxWallets: opts.maxExemptWallets, maxShareBps: opts.maxExemptShareBps };
    return extra.length > opts.maxExemptWallets || shareBps > opts.maxExemptShareBps
      ? result("snipe_exemptions", "fail", "check_snipe_exemptions_high", true, params)
      : result("snipe_exemptions", "pass", "check_snipe_exemptions_ok", true, params);
  } catch {
    return result("snipe_exemptions", "unavailable", "check_snipe_exemptions_unavailable", true);
  }
}

function normalizeTicker(text: string): string {
  return skeleton(text).toUpperCase().replace(/[^A-Z0-9]/g, "");
}

const ISSUER_NAME_MARK = "robinhoodtoken";

export function checkCloneTicker(config: EngineConfig, facts: TokenFacts): CheckResult {
  if (facts.symbol === null) return result("clone_ticker", "unavailable", "check_metadata_unavailable", true);
  const normalized = normalizeTicker(facts.symbol);
  for (const [symbol] of config.mainSymbols) {
    if (normalized === normalizeTicker(symbol)) return result("clone_ticker", "fail", "check_clone_ticker", true, { symbol: facts.symbol, imitates: symbol });
  }
  if (facts.name !== null && skeleton(facts.name).replace(/[^a-z0-9]/g, "").includes(ISSUER_NAME_MARK)) {
    return result("clone_ticker", "fail", "check_clone_ticker", true, { symbol: facts.symbol, imitates: "issuer_name" });
  }
  return result("clone_ticker", "pass", "check_ticker_unique", true, { symbol: facts.symbol });
}

export function resolveMinimalProxy(code: Hex): Address | null {
  return minimalProxyTarget(code);
}
