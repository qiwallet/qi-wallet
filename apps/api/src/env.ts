import { getAddress, type Address } from "viem";
import { z } from "zod";
import { CHAINS, getChain, type ChainConfig } from "@qi/core";
import type { MindOptions } from "./mind/routes";

const url = z.url({ protocol: /^https?$/ });
/** Platforms often set unused variables to an empty string; treat that as unset. */
const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), schema.optional());

const DEFAULT_LOGS_RPC_URLS = "https://rpc.mainnet.chain.robinhood.com,https://robinhood.drpc.org";
const DEFAULT_BRIDGE_API_URL = "https://api.relay.link";
/** Testnet endpoint read and checked on 2026-12-09 (eth_chainId 46630), see config/contracts/46630.json. */
const DEFAULT_RPC_URLS_46630 = "https://robinhood-sepolia-rpc.publicnode.com";
/** Chain id of the testnet that runs the Quantum Vault. */
export const TESTNET_CHAIN_ID = 46630;

const BaseEnv = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  HOST: z.string().min(1).default("0.0.0.0"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** Proxy hops to trust for the client IP (1 behind a single platform proxy). */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  RADAR_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(30),
  DECODE_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(120),
  /** Wallet JSON-RPC proxy requests per minute per client. */
  RPC_PROXY_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(300),
  /** Comma-separated testnet 46630 endpoints for the wallet proxy, tried in order. */
  RPC_URL_46630: z.string().default(DEFAULT_RPC_URLS_46630),
  RADAR_CHAINS: z.string().default("4663,1,8453,42161"),
  RADAR_CHAIN_TIMEOUT_MS: z.coerce.number().int().min(500).max(10_000).default(4000),
  RISK_TAX_THRESHOLD_BPS: z.coerce.number().int().min(0).max(10_000).default(1000),
  RISK_TOP10_THRESHOLD_BPS: z.coerce.number().int().min(0).max(10_000).default(3000),
  WEB_DIST: z.string().optional(),
  /** Comma-separated eth_getLogs endpoints for chain 4663, tried in order. */
  LOGS_RPC_URLS_4663: z.string().default(DEFAULT_LOGS_RPC_URLS),
  LAUNCHPAD_INDEXER: z.enum(["on", "off"]).default("on"),
  /** Origin of the launchpad public data service (market caps, prices, candles); unset prices from chain only. */
  LAUNCHPAD_DATA_URL: optional(z.url({ protocol: /^https$/ })),
  /** Directory for launchpad.db, holders.json, referrals.json and campaign.json; unset keeps state in memory only. */
  DATA_DIR: optional(z.string().min(1)),
  QUANTUM_VAULT_ADDRESS: optional(z.string().regex(/^0x[0-9a-fA-F]{40}$/)),
  BRIDGE_API_URL: optional(url),
  BRIDGE_API_KEY: optional(z.string().min(1)),
  RELAY_API_KEY: optional(z.string().min(1)),
  /** Bearer token for the campaign payout export; unset keeps the export closed. */
  CAMPAIGN_ADMIN_TOKEN: optional(z.string().trim().min(32).max(512)),
  /** Public host name, for example qiwallet.tech: www and the platform address redirect to it. */
  CANONICAL_HOST: optional(z.string().trim().toLowerCase().regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/)),
  /** Qi Mind model endpoint (Responses wire format), its key and model; chat is off unless all three are set. */
  MIND_API_URL: optional(z.url({ protocol: /^https$/ })),
  MIND_API_KEY: optional(z.string().trim().min(16).max(512)),
  MIND_MODEL: optional(z.string().trim().regex(/^[A-Za-z0-9._:-]{1,64}$/)),
  /** Comma-separated server-side tool types the model may call (searches); empty means none. */
  MIND_TOOLS: z.string().default(""),
  MIND_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(600).default(6),
  MIND_DAILY_PER_CLIENT: z.coerce.number().int().min(1).max(10_000).default(60),
  MIND_DAILY_BUDGET_USD: z.coerce.number().min(0).max(100_000).default(15),
  MIND_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(256).max(32_000).default(4000),
  MIND_REASONING_EFFORT: optional(z.enum(["low", "medium", "high"])),
  MIND_MAX_TOOL_CALLS: optional(z.coerce.number().int().min(1).max(20)),
});

export interface ChainEnv {
  chain: ChainConfig;
  /** First of `rpcUrls`. */
  rpcUrl: string;
  /** The chain RPC env var may list several URLs, comma separated, tried in order. */
  rpcUrls: readonly string[];
  archiveRpcUrl: string | null;
  archiveMaxRange: bigint | null;
  explorerApiUrl: string | null;
  explorerApiKey: string | null;
}

export interface AppConfig {
  port: number;
  host: string;
  logLevel: z.infer<typeof BaseEnv>["LOG_LEVEL"];
  trustProxy: number;
  radarRateLimit: number;
  decodeRateLimit: number;
  radarChainTimeoutMs: number;
  taxThresholdBps: number;
  top10ThresholdBps: number;
  webDist: string | null;
  primary: ChainEnv;
  radarChains: ChainEnv[];
  logsRpcUrls: string[];
  launchpadIndexer: boolean;
  launchpadDataUrl: string | null;
  dataDir: string | null;
  quantumVault: Address | null;
  bridge: { apiUrl: string; apiKey: string | null };
  campaignAdminToken: string | null;
  canonicalHost: string | null;
  rpcProxy: { rateLimit: number; upstreams: Map<number, string[]> };
  mind: MindOptions | null;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

function optionalUrl(env: NodeJS.ProcessEnv, key: string): string | null {
  const raw = env[key]?.trim();
  if (!raw || raw.toLowerCase() === "off") return null;
  const parsed = url.safeParse(raw);
  if (!parsed.success) throw new ConfigError(`${key} is not an http(s) URL`);
  return parsed.data;
}

function urlList(env: NodeJS.ProcessEnv, key: string): string[] | null {
  const raw = env[key]?.trim();
  if (!raw || raw.toLowerCase() === "off") return null;
  const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0 || parts.some((p) => !url.safeParse(p).success)) throw new ConfigError(`${key} must list http(s) URLs`);
  return parts;
}

function chainEnv(env: NodeJS.ProcessEnv, chain: ChainConfig): ChainEnv {
  const rpcUrls = urlList(env, chain.rpcEnv) ?? [chain.defaultRpc];
  const rpcUrl = rpcUrls[0]!;
  const explorerRaw = env[chain.explorerApiEnv]?.trim();
  const explorerApiUrl = explorerRaw?.toLowerCase() === "off" ? null : (optionalUrl(env, chain.explorerApiEnv) ?? chain.defaultExplorerApi);
  const rangeRaw = env[`ARCHIVE_LOGS_MAX_RANGE_${chain.chainId}`]?.trim();
  if (rangeRaw && !/^[1-9][0-9]*$/.test(rangeRaw)) throw new ConfigError(`ARCHIVE_LOGS_MAX_RANGE_${chain.chainId} must be a positive integer`);
  return {
    chain,
    rpcUrl,
    rpcUrls,
    archiveRpcUrl: optionalUrl(env, chain.archiveRpcEnv),
    archiveMaxRange: rangeRaw ? BigInt(rangeRaw) : null,
    explorerApiUrl,
    explorerApiKey: env[`EXPLORER_API_KEY_${chain.chainId}`]?.trim() || null,
  };
}

/** Validates the environment at startup; a bad value stops the service instead of degrading silently. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = BaseEnv.safeParse(env);
  if (!parsed.success) {
    const keys = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new ConfigError(`invalid environment: ${keys}`);
  }
  const base = parsed.data;
  const ids = base.RADAR_CHAINS.split(",").map((s) => s.trim()).filter(Boolean);
  const radarChains = ids.map((id) => {
    const chain = getChain(Number(id));
    if (!chain || !/^[0-9]+$/.test(id)) throw new ConfigError(`RADAR_CHAINS lists an unknown chain: ${id}`);
    return chainEnv(env, chain);
  });
  const primaryChain = CHAINS[0]!;
  const logsRpcUrls = base.LOGS_RPC_URLS_4663.split(",").map((s) => s.trim()).filter(Boolean);
  if (logsRpcUrls.length === 0 || logsRpcUrls.some((u) => !url.safeParse(u).success)) throw new ConfigError("LOGS_RPC_URLS_4663 must list http(s) URLs");
  const testnetRpcUrls = base.RPC_URL_46630.split(",").map((s) => s.trim()).filter(Boolean);
  if (testnetRpcUrls.length === 0 || testnetRpcUrls.some((u) => !url.safeParse(u).success)) throw new ConfigError("RPC_URL_46630 must list http(s) URLs");
  const primary = radarChains.find((c) => c.chain.chainId === primaryChain.chainId) ?? chainEnv(env, primaryChain);
  return {
    port: base.PORT,
    host: base.HOST,
    logLevel: base.LOG_LEVEL,
    trustProxy: base.TRUST_PROXY,
    radarRateLimit: base.RADAR_RATE_LIMIT_PER_MINUTE,
    decodeRateLimit: base.DECODE_RATE_LIMIT_PER_MINUTE,
    radarChainTimeoutMs: base.RADAR_CHAIN_TIMEOUT_MS,
    taxThresholdBps: base.RISK_TAX_THRESHOLD_BPS,
    top10ThresholdBps: base.RISK_TOP10_THRESHOLD_BPS,
    webDist: base.WEB_DIST ?? null,
    primary,
    radarChains,
    logsRpcUrls,
    launchpadIndexer: base.LAUNCHPAD_INDEXER === "on",
    launchpadDataUrl: base.LAUNCHPAD_DATA_URL ?? null,
    dataDir: base.DATA_DIR ?? null,
    quantumVault: base.QUANTUM_VAULT_ADDRESS ? getAddress(base.QUANTUM_VAULT_ADDRESS.toLowerCase()) : null,
    bridge: { apiUrl: base.BRIDGE_API_URL ?? DEFAULT_BRIDGE_API_URL, apiKey: base.BRIDGE_API_KEY ?? base.RELAY_API_KEY ?? null },
    campaignAdminToken: base.CAMPAIGN_ADMIN_TOKEN ?? null,
    canonicalHost: base.CANONICAL_HOST ?? null,
    rpcProxy: {
      rateLimit: base.RPC_PROXY_RATE_LIMIT_PER_MINUTE,
      // The radar chains double as the networks Quantum Swap bridges from, so the built-in
      // wallet can send there too.
      upstreams: new Map([
        ...radarChains.filter((c) => c.chain.chainId !== primaryChain.chainId).map((c): [number, string[]] => [c.chain.chainId, [...c.rpcUrls]]),
        [primaryChain.chainId, [...new Set([...primary.rpcUrls, ...logsRpcUrls])]],
        [TESTNET_CHAIN_ID, testnetRpcUrls],
      ]),
    },
    mind:
      base.MIND_API_URL && base.MIND_API_KEY && base.MIND_MODEL
        ? {
            url: base.MIND_API_URL,
            apiKey: base.MIND_API_KEY,
            model: base.MIND_MODEL,
            tools: base.MIND_TOOLS.split(",").map((s) => s.trim()).filter((s) => /^[a-z0-9_]{1,40}$/.test(s)),
            maxOutputTokens: base.MIND_MAX_OUTPUT_TOKENS,
            reasoningEffort: base.MIND_REASONING_EFFORT ?? null,
            maxToolCalls: base.MIND_MAX_TOOL_CALLS ?? null,
            rateLimit: base.MIND_RATE_LIMIT_PER_MINUTE,
            dailyPerClient: base.MIND_DAILY_PER_CLIENT,
            dailyBudgetUsd: base.MIND_DAILY_BUDGET_USD,
          }
        : null,
  };
}
