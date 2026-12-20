import { getAddress, parseAbi, zeroAddress, type Address, type PublicClient } from "viem";
import { errorKind, noopLogger, type CheckCode, type CheckId, type Logger, type LogsSource } from "@qi/core";
import {
  checkCloneTicker,
  checkHolders,
  checkHoneypot,
  checkOwnerAndSelectors,
  checkProxy,
  checkSnipeExemptions,
  checkTemplate,
  resolveMinimalProxy,
  result,
  type CheckOptions,
  type TokenFacts,
} from "./checks";
import { ENGINE_CONFIG, RULE_VERSION, type EngineConfig } from "./config";
import type { CheckResult, HolderSource, PoolCostSource, TokenInfo, TokenOrigin, TokenVerdict } from "./types";

/** A user-requested scan reuses a verdict younger than this instead of starting another. */
export const FRESH_MIN_AGE_MS = 10_000;

export interface RiskEngineOptions {
  client: PublicClient;
  logs?: LogsSource | null;
  /** Complete holder lists kept by the host; tried before the explorer and the archive logs. */
  holders?: HolderSource | null;
  /** Cost of trading the token's own pool, which a transfer probe cannot see. */
  poolCost?: PoolCostSource | null;
  explorerApiUrl?: string | null;
  explorerApiKey?: string | null;
  logger?: Logger;
  config?: EngineConfig;
  now?: () => number;
  cacheTtlMs?: number;
  taxThresholdBps?: number;
  top10ThresholdBps?: number;
  maxExemptWallets?: number;
  maxExemptShareBps?: number;
  sourceTimeoutMs?: number;
  /**
   * Answers whether a token was admitted from a launch event of a known launchpad factory. Such a
   * token is treated as a launchpad token even when its bytecode matches no recorded template.
   */
  launchpadOrigin?: (address: Address) => boolean | Promise<boolean>;
  /** Launch block of a listed token, so launch-time events are read from a bounded window. */
  launchBlock?: (address: Address) => number | bigint | null | Promise<number | bigint | null>;
}

export interface RiskEngine {
  /** `fresh` skips a cached verdict older than FRESH_MIN_AGE_MS, for a scan the user asks for. */
  checkToken(address: Address, options?: { fresh?: boolean }): Promise<TokenVerdict>;
}

const NATIVE_PLACEHOLDER: Address = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";

const ERC20 = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
]);

async function readInfo(client: PublicClient, address: Address): Promise<{ info: TokenInfo; totalSupply: bigint | null }> {
  const [name, symbol, decimals, totalSupply] = await Promise.all([
    client.readContract({ address, abi: ERC20, functionName: "name" }).catch(() => null),
    client.readContract({ address, abi: ERC20, functionName: "symbol" }).catch(() => null),
    client.readContract({ address, abi: ERC20, functionName: "decimals" }).catch(() => null),
    client.readContract({ address, abi: ERC20, functionName: "totalSupply" }).catch(() => null),
  ]);
  return {
    info: { address, name, symbol, decimals, totalSupply: totalSupply === null ? null : totalSupply.toString() },
    totalSupply,
  };
}

function verdictOf(results: readonly CheckResult[]): { verdict: "PASS" | "REJECT"; reasons: CheckCode[] } {
  const mandatory = results.filter((r) => r.mandatory);
  const failing = mandatory.filter((r) => r.check.status !== "pass");
  return { verdict: mandatory.length > 0 && failing.length === 0 ? "PASS" : "REJECT", reasons: failing.map((r) => r.check.code) };
}

/** Distribution checks that inform but never block a token proven to come from a launch template. */
const ADVISORY_FOR_LAUNCHPAD: ReadonlySet<CheckId> = new Set<CheckId>(["holders", "clone_ticker", "snipe_exemptions"]);

/**
 * Launchpad policy: the template already rules out contract-level traps, so distribution findings
 * become warnings and a simulation that could not run does not block. A measured trap (transfer
 * blocked or tax above the threshold) still rejects.
 */
function forLaunchpad(r: CheckResult): CheckResult {
  if (ADVISORY_FOR_LAUNCHPAD.has(r.check.id)) {
    return { check: { ...r.check, status: r.check.status === "fail" ? "warn" : r.check.status }, mandatory: false };
  }
  if (r.check.id === "honeypot" && r.check.status === "unavailable") return { ...r, mandatory: false };
  return r;
}

/** Contract checks that become warnings for a token proven by its launch event but not by a template. */
const CONTRACT_FOR_LISTED: ReadonlySet<CheckId> = new Set<CheckId>(["proxy", "owner", "selectors"]);

/**
 * A token admitted from a verified launch event of a known launchpad factory: the launch event is
 * the provenance, so the template check passes with `check_launch_factory`, and contract findings
 * become warnings (the factory's own code may differ from every recorded template).
 */
function forListedLaunch(r: CheckResult): CheckResult {
  if (r.check.id === "template") {
    const template = r.check.params.template;
    return result("template", "pass", "check_launch_factory", true, typeof template === "string" ? { template } : {});
  }
  if (CONTRACT_FOR_LISTED.has(r.check.id)) {
    return { check: { ...r.check, status: r.check.status === "fail" ? "warn" : r.check.status }, mandatory: false };
  }
  return forLaunchpad(r);
}

/**
 * Token Risk Engine for chain 4663. PASS only when every mandatory check passes; a check whose
 * data source is unavailable fails closed. Tokens proven to come from a launch template keep only
 * the template, code and measured-trap checks mandatory (see `forLaunchpad`); every other token
 * keeps the full rule set. Results are cached for at most 60 seconds.
 */
export function createRiskEngine(options: RiskEngineOptions): RiskEngine {
  const config = options.config ?? ENGINE_CONFIG;
  const logger = options.logger ?? noopLogger;
  const now = options.now ?? Date.now;
  const ttl = Math.min(options.cacheTtlMs ?? 60_000, 60_000);
  const checkOptions: CheckOptions = {
    client: options.client,
    config,
    logs: options.logs ?? null,
    holders: options.holders ?? null,
    poolCost: options.poolCost ?? null,
    explorerApiUrl: options.explorerApiUrl ?? null,
    explorerApiKey: options.explorerApiKey ?? null,
    taxThresholdBps: options.taxThresholdBps ?? 1000,
    top10ThresholdBps: options.top10ThresholdBps ?? 3000,
    maxExemptWallets: options.maxExemptWallets ?? 5,
    maxExemptShareBps: options.maxExemptShareBps ?? 2000,
    sourceTimeoutMs: options.sourceTimeoutMs ?? 6000,
  };
  const cache = new Map<Address, { created: number; expires: number; value: Promise<TokenVerdict> }>();

  function finish(token: TokenInfo, origin: TokenOrigin, results: CheckResult[], checkedAt: number): TokenVerdict {
    const { verdict, reasons } = verdictOf(results);
    return {
      chainId: config.chainId,
      token,
      verdict,
      origin,
      ruleVersion: RULE_VERSION,
      checks: results.map((r) => r.check),
      reasons,
      checkedAt: new Date(checkedAt).toISOString(),
      cachedUntil: new Date(checkedAt + ttl).toISOString(),
    };
  }

  async function evaluate(address: Address): Promise<TokenVerdict> {
    const checkedAt = now();

    if (address === zeroAddress || address === NATIVE_PLACEHOLDER) {
      return finish(
        { address, name: "Ether", symbol: "ETH", decimals: 18, totalSupply: null },
        "main_asset",
        [result("main_asset", "pass", "check_main_asset", true, { kind: "native" })],
        checkedAt,
      );
    }

    const code = await options.client.getCode({ address }).catch(() => null);
    if (code === null) {
      return finish({ address, name: null, symbol: null, decimals: null, totalSupply: null }, "unknown", [result("code_present", "unavailable", "check_code_unavailable", true)], checkedAt);
    }
    if (code === undefined || code === "0x") {
      return finish({ address, name: null, symbol: null, decimals: null, totalSupply: null }, "unknown", [result("code_present", "fail", "check_no_code", true)], checkedAt);
    }

    const { info, totalSupply } = await readInfo(options.client, address);
    const codePresent = result("code_present", "pass", "check_code_present", true);

    const main = config.mainAssets.get(address);
    if (main) return finish(info, "main_asset", [codePresent, result("main_asset", "pass", "check_main_asset", true, { kind: main.kind })], checkedAt);

    const minimalProxyOf = resolveMinimalProxy(code);
    const logicCode = minimalProxyOf ? ((await options.client.getCode({ address: minimalProxyOf }).catch(() => undefined)) ?? "0x") : code;
    const facts: TokenFacts = { address, code, logicCode, minimalProxyOf, totalSupply, symbol: info.symbol, name: info.name };

    const results: CheckResult[] = [codePresent];
    const { result: templateResult, outcome } = await checkTemplate(checkOptions, facts);
    results.push(templateResult);

    const covered = templateResult.check.status === "pass";
    const origin = options.launchpadOrigin;
    const listed = !covered && origin ? await Promise.resolve().then(() => origin(address)).catch(() => false) : false;
    const contractChecks: Promise<CheckResult[]> = covered
      ? Promise.resolve([
          result("proxy", "skipped", "check_covered_by_template", false),
          result("owner", "skipped", "check_covered_by_template", false),
          result("selectors", "skipped", "check_covered_by_template", false),
        ])
      : Promise.all([checkProxy(checkOptions, facts), checkOwnerAndSelectors(checkOptions, facts)]).then(([p, os]) => [p, ...os]);

    const findLaunch = options.launchBlock;
    const launchBlock = findLaunch
      ? await Promise.resolve()
          .then(() => findLaunch(address))
          .then((block) => (block === null || block === undefined ? null : BigInt(block)))
          .catch(() => null)
      : null;
    const [contract, sim, snipe] = await Promise.all([
      contractChecks,
      checkHoneypot(checkOptions, facts, outcome),
      checkSnipeExemptions(checkOptions, facts, outcome, launchBlock),
    ]);
    results.push(...contract, sim.result);

    const excluded = new Set<Address>([...config.protocolHolders, address, ...sim.pools, ...(outcome.curve ? [outcome.curve] : [])]);
    results.push(await checkHolders(checkOptions, facts, excluded));
    results.push(snipe);
    results.push(checkCloneTicker(config, facts));
    if (covered) return finish(info, "launchpad", results.map(forLaunchpad), checkedAt);
    if (listed) return finish(info, "launchpad", results.map(forListedLaunch), checkedAt);
    return finish(info, "manual", results, checkedAt);
  }

  return {
    async checkToken(input: Address, request: { fresh?: boolean } = {}): Promise<TokenVerdict> {
      const address = getAddress(input);
      const t = now();
      for (const [key, entry] of cache) if (entry.expires <= t) cache.delete(key);
      const hit = cache.get(address);
      // A fresh scan still shares a verdict that is only seconds old, so repeated taps cost nothing.
      if (hit && !(request.fresh && t - hit.created >= FRESH_MIN_AGE_MS)) return hit.value;
      const value = evaluate(address).catch((error: unknown) => {
        logger.warn({ event: "risk_engine_error", kind: errorKind(error) }, "token check failed");
        cache.delete(address);
        return finish({ address, name: null, symbol: null, decimals: null, totalSupply: null }, "unknown", [result("code_present", "unavailable", "check_engine_error", true)], t);
      });
      cache.set(address, { created: t, expires: t + ttl, value });
      return value;
    },
  };
}
