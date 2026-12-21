import { join } from "node:path";
import type { PublicClient } from "viem";
import { archiveRpcLogs, contract4663, createChainClient, explorerLogs, type Logger, type LogsSource } from "@qi/core";
import { createRadar, type Radar } from "@qi/radar";
import { createRiskEngine, type RiskEngine } from "@qi/risk-engine";
import { createBridge, type BridgeApi } from "./bridge";
import { loadCampaignConfig } from "./campaign/config";
import { attributedBridge } from "./campaign/quotes";
import { CampaignStore, type CampaignApi } from "./campaign/store";
import type { AppConfig, ChainEnv } from "./env";
import { createCandles } from "./launchpad/candles";
import { EthUsdSource } from "./launchpad/eth-usd";
import { LaunchpadFeed } from "./launchpad/feed";
import { FeedSync } from "./launchpad/feed-sync";
import { HolderIndex } from "./launchpad/holders";
import { LaunchpadIndexer } from "./launchpad/indexer";
import { LogoProxy, sharpResizer } from "./launchpad/logos";
import { StealthFeed, type StealthApi } from "./stealth";
import { VaultKeys, type VaultKeysApi } from "./vault-keys";
import { createTrader } from "./launchpad/trade";
import type { LaunchpadApi } from "./launchpad/types";
import { LiveFeed, type LiveApi } from "./live";
import { LogsClient } from "./logs/client";
import { EthUsdFeed, type PriceApi } from "./price";
import { ReferralStore, type ReferralApi } from "./referral";
import { createWallet, type WalletApi } from "./wallet";

export interface HealthTarget {
  chainId: number;
  client: PublicClient;
}

export interface Services {
  radar: Radar;
  riskEngine: RiskEngine;
  health: HealthTarget[];
  launchpad: LaunchpadApi;
  live: LiveApi;
  stealth: StealthApi;
  vaultKeys: VaultKeysApi;
  wallet: WalletApi;
  bridge: BridgeApi;
  referrals: ReferralApi;
  price: PriceApi;
  campaign: CampaignApi;
}

/** Services plus the background work that starts after the server listens. */
export interface Runtime {
  services: Services;
  start(): void;
  stop(): Promise<void>;
}

/** Block span of one holder-history request before it adapts to the provider's limit. */
const HOLDER_MAX_SPAN = 2_000_000n;
/** Block of 2026-12-20, before the app offered Quantum Stealth: no earlier announcement can be for a Qi Wallet user. */
const STEALTH_FROM_BLOCK = 142_700_000n;
/** Deploy block of Quantum Vault v3 in config/contracts/4663.json. */
const VAULT_FROM_BLOCK = 141_919_426n;
/** Top tokens by market cap whose holders are kept current without a request. */
const HOLDER_WARM_TOKENS = 20;

export function logsSourceFor(env: ChainEnv): LogsSource | null {
  if (env.archiveRpcUrl) return archiveRpcLogs({ url: env.archiveRpcUrl, ...(env.archiveMaxRange ? { maxRange: env.archiveMaxRange } : {}) });
  if (env.explorerApiUrl) return explorerLogs({ baseUrl: env.explorerApiUrl, maxPages: 3, ...(env.explorerApiKey ? { apiKey: env.explorerApiKey } : {}) });
  return null;
}

/**
 * Radar looks an owner up across every contract at once. Archive RPCs allow that only for short block
 * spans, so the explorer comes first; the archive RPC stays the fallback where no explorer is set.
 */
export function radarLogsFor(env: ChainEnv): LogsSource | null {
  return env.explorerApiUrl ? logsSourceFor({ ...env, archiveRpcUrl: null }) : logsSourceFor(env);
}

export function createServices(config: AppConfig, logger: Logger): Runtime {
  const clients = new Map<number, PublicClient>();
  const clientFor = (env: ChainEnv, timeoutMs: number): PublicClient => {
    const existing = clients.get(env.chain.chainId);
    if (existing) return existing;
    const client = createChainClient(env.chain, env.rpcUrls, { timeoutMs, retryCount: 0 });
    clients.set(env.chain.chainId, client);
    return client;
  };

  const radar = createRadar({
    logger,
    chainTimeoutMs: config.radarChainTimeoutMs,
    chains: config.radarChains.map((env) => ({ chain: env.chain, client: clientFor(env, config.radarChainTimeoutMs), logs: radarLogsFor(env) })),
  });

  const primaryClient = clientFor(config.primary, 6000);
  const riskEngine = createRiskEngine({
    client: primaryClient,
    logs: logsSourceFor(config.primary),
    explorerApiUrl: config.primary.explorerApiUrl,
    explorerApiKey: config.primary.explorerApiKey,
    logger,
    taxThresholdBps: config.taxThresholdBps,
    top10ThresholdBps: config.top10ThresholdBps,
    launchpadOrigin: (address) => indexer?.isLaunched(address) ?? false,
    launchBlock: (address) => indexer?.launchBlock(address) ?? null,
    holders: async (address) => holderIndex.lookup(address),
    poolCost: (address) => trader.poolCost(address),
  });

  // Background readers get their own client: longer timeouts for large Multicall3 batches.
  const chainClient = createChainClient(config.primary.chain, config.primary.rpcUrls, { timeoutMs: 15_000, retryCount: 1 });
  const multicall3 = config.primary.chain.multicall3;
  const logs = new LogsClient({ urls: config.logsRpcUrls });
  const ethUsd = new EthUsdFeed(new EthUsdSource(chainClient, multicall3), logger);
  const indexer = new LaunchpadIndexer({
    client: chainClient,
    logs,
    multicall3,
    logger,
    dataFile: config.dataDir ? join(config.dataDir, "launchpad.db") : null,
    savedFile: config.dataDir ? join(config.dataDir, "launchpad.json") : null,
    ethUsd: () => ethUsd.current(),
  });
  // Its own logs client: one token's Transfer history at a time, in wide windows that shrink on refusal.
  const holderIndex = new HolderIndex({
    logs: new LogsClient({ urls: config.logsRpcUrls, maxSpan: HOLDER_MAX_SPAN }),
    launchBlock: (token) => indexer.launchBlock(token),
    // Other tokens have no known deploy block: their whole history is read, on request only.
    unlistedFrom: 0n,
    warm: () => indexer.topAddresses(HOLDER_WARM_TOKENS),
    dataFile: config.dataDir ? join(config.dataDir, "holders.json") : null,
    logger,
  });
  const feed = config.launchpadDataUrl ? new LaunchpadFeed({ baseUrl: config.launchpadDataUrl }) : null;
  const feedSync = feed ? new FeedSync(feed, indexer, logger) : null;
  const logos = new LogoProxy({ source: (token) => indexer.logoSource(token), dir: config.dataDir ? join(config.dataDir, "logos") : null, logger, resize: sharpResizer() });
  const candles = createCandles({ feed, logs, client: chainClient, context: (token) => indexer.candleContext(token) });
  const trader = createTrader({ client: chainClient, multicall3, tradable: (token) => indexer.tradable(token) });
  const referrals = new ReferralStore(config.dataDir ? join(config.dataDir, "referrals.json") : null, logger);
  const bridge = createBridge(config.bridge);
  const campaign = new CampaignStore({
    config: loadCampaignConfig(),
    client: chainClient,
    isEthLaunchPool: (poolId) => indexer.isEthLaunchPool(poolId),
    bridgeStatus: (requestId) => bridge.status(requestId),
    file: config.dataDir ? join(config.dataDir, "campaign.json") : null,
    logger,
  });

  const stealth = new StealthFeed({
    logs: new LogsClient({ urls: config.logsRpcUrls, maxSpan: HOLDER_MAX_SPAN }),
    announcer: contract4663("erc5564Announcer"),
    fromBlock: STEALTH_FROM_BLOCK,
    file: config.dataDir ? join(config.dataDir, "stealth.json") : null,
    logger,
  });

  const vaultKeys = new VaultKeys({
    logs: new LogsClient({ urls: config.logsRpcUrls, maxSpan: HOLDER_MAX_SPAN }),
    vault: contract4663("quantumVault"),
    fromBlock: VAULT_FROM_BLOCK,
    logger,
  });

  const services: Services = {
    stealth,
    vaultKeys,
    radar,
    riskEngine,
    health: [...clients.entries()].map(([chainId, client]) => ({ chainId, client })),
    launchpad: {
      health: () => indexer.health(),
      ready: () => indexer.ready(),
      list: (query) => indexer.list(query),
      detail: async (token) => {
        await indexer.open(token);
        return indexer.detail(token);
      },
      candles: async (token, tf) => {
        await indexer.open(token);
        return candles(token, tf);
      },
      logo: (token) => logos.get(token),
      quote: async (request) => {
        await indexer.openForTrade(request.token);
        return trader.quote(request);
      },
      swap: async (request) => {
        await indexer.openForTrade(request.token);
        return trader.swap(request);
      },
    },
    live: new LiveFeed({
      client: chainClient,
      logs,
      entryPoints: [contract4663("entryPointV07"), contract4663("entryPointV08"), contract4663("entryPointV09")],
      vault: config.quantumVault,
      logger,
    }),
    wallet: createWallet({
      client: chainClient,
      multicall3,
      tokens: () => indexer.balanceTokens(),
      token: (address) => indexer.balanceToken(address),
      ethUsd: () => ethUsd.current(),
    }),
    bridge: attributedBridge(bridge, campaign),
    referrals,
    price: ethUsd,
    campaign,
  };

  return {
    services,
    start() {
      ethUsd.start();
      if (config.launchpadIndexer) {
        indexer.start();
        feedSync?.start();
        holderIndex.start();
      }
    },
    async stop() {
      ethUsd.stop();
      await Promise.all([indexer.stop(), feedSync?.stop(), holderIndex.stop(), referrals.flush(), campaign.flush(), stealth.flush()]);
    },
  };
}
