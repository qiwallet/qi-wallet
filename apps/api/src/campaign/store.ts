import { getAddress, type Address, type Hex, type PublicClient } from "viem";
import { z } from "zod";
import { errorKind, type Logger } from "@qi/core";
import type { BridgeStatusResponse } from "../bridge";
import { V4 } from "../launchpad/contracts";
import { readJsonFile, ThrottledWriter } from "../persist";
import { roundAt, roundsAt, selectRound, type CampaignConfig, type CampaignRules, type Round } from "./config";
import { BridgeQuoteBook, MAX_BRIDGE_QUOTES } from "./quotes";
import { shortAddress, standings, type Standing, type Tally } from "./standings";
import { verifyTrade, type TradeCheck } from "./verify";

export interface CampaignTotals {
  /** Wei credited in the round, every participant included. */
  volumeWei: string;
  participants: number;
  /** Credited records: trades and bridge-ins. */
  trades: number;
}

export interface LeaderboardRow {
  rank: number;
  /** Shortened checksummed address. */
  address: string;
  volumeWei: string;
  sharePct: number;
  estimatedReward: number;
}

export interface CampaignResponse {
  token: string;
  allocation: { total: number; staking: number; volume: number };
  round: Round | null;
  rounds: Round[];
  rules: CampaignRules;
  totals: CampaignTotals;
  leaderboard: LeaderboardRow[];
}

export interface CampaignLookupResponse {
  round: number | null;
  volumeWei: string;
  trades: number;
  rank: number | null;
  sharePct: number;
  estimatedReward: number;
  eligible: boolean;
}

export type RecordRequest = { kind: "trade"; hash: Hex } | { kind: "bridge"; requestId: Hex };

export type RecordReason = "duplicate" | "not_ours" | "pending" | "outside_round" | "failed";

export interface RecordResponse {
  credited: boolean;
  /** Wei credited by this record, or earlier for a duplicate; "0" otherwise. */
  volumeWei: string;
  reason?: RecordReason;
}

export interface ExportRow {
  rank: number | null;
  address: Address;
  volumeWei: string;
  trades: number;
  sharePct: number;
  estimatedReward: number;
  eligible: boolean;
}

export interface CampaignExportResponse {
  token: string;
  round: Round;
  rules: CampaignRules;
  totals: CampaignTotals;
  rows: ExportRow[];
}

export interface CampaignApi {
  summary(): Promise<CampaignResponse>;
  lookup(address: Address): Promise<CampaignLookupResponse>;
  record(request: RecordRequest): Promise<RecordResponse>;
  /** Null for a round id the config does not define. */
  exportRound(round: number): Promise<CampaignExportResponse | null>;
}

export interface CampaignOptions {
  config: CampaignConfig;
  client: PublicClient;
  isEthLaunchPool: (poolId: Hex) => boolean | null;
  bridgeStatus: (requestId: Hex) => Promise<BridgeStatusResponse>;
  /** `${DATA_DIR}/campaign.json`, or null to keep campaign state in memory only. */
  file: string | null;
  logger: Logger;
  now?: () => number;
}

interface Credit {
  address: Address;
  volume: bigint;
  round: number;
  /** Unix seconds: block time for a trade, credit time for a bridge-in. */
  at: number;
}

const LEADERBOARD_SIZE = 20;
const SAVE_INTERVAL_MS = 5_000;
const CREDIT_KEY = /^(trade|bridge):0x[0-9a-f]{64}$/;

const Digits = z.string().regex(/^[0-9]{1,78}$/);
const StoredAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/)
  .transform((a) => getAddress(a.toLowerCase()));
const Stored = z.object({
  version: z.literal(1),
  credits: z
    .array(z.object({ key: z.string().regex(CREDIT_KEY), address: StoredAddress, volumeWei: Digits, round: z.number().int().positive(), at: z.number().int().nonnegative() }))
    .max(5_000_000),
  quotes: z.array(z.object({ requestId: z.string().regex(/^0x[0-9a-f]{64}$/), recipient: StoredAddress, amountOut: Digits, at: z.number().nonnegative() })).max(MAX_BRIDGE_QUOTES),
});

const outcome = (reason: RecordReason, volume = 0n): RecordResponse => ({ credited: false, volumeWei: volume.toString(), reason });

/**
 * Volume campaign state. Credits are keyed by transaction hash or bridge request id, so a record
 * is counted once; full addresses are kept for the payout and never logged.
 */
export class CampaignStore implements CampaignApi {
  private readonly credits = new Map<string, Credit>();
  private readonly tallies = new Map<number, Map<Address, Tally>>();
  private readonly quotes: BridgeQuoteBook;
  private readonly writer: ThrottledWriter | null;
  private readonly ready: Promise<void>;
  private readonly now: () => number;

  constructor(private readonly options: CampaignOptions) {
    this.now = options.now ?? Date.now;
    this.quotes = new BridgeQuoteBook(this.now);
    this.writer = options.file
      ? new ThrottledWriter(options.file, () => this.serialize(), SAVE_INTERVAL_MS, (error) => options.logger.warn({ kind: errorKind(error) }, "campaign save failed"))
      : null;
    this.ready = this.load();
  }

  rememberBridgeQuote(requestId: Hex, recipient: Address, amountOut: bigint): void {
    this.quotes.remember(requestId, recipient, amountOut);
    this.writer?.schedule();
  }

  async summary(): Promise<CampaignResponse> {
    await this.ready;
    const { config } = this.options;
    const rounds = roundsAt(config, this.nowSeconds());
    const round = selectRound(rounds);
    const ranked = round ? this.standingsFor(round) : [];
    return {
      token: config.token,
      allocation: { ...config.allocation },
      round,
      rounds,
      rules: { topN: config.rules.topN, maxSharePct: config.rules.maxSharePct, minVolumeEth: config.rules.minVolumeEth },
      totals: totalsOf(ranked),
      leaderboard: ranked
        .filter((s) => s.eligible)
        .slice(0, LEADERBOARD_SIZE)
        .map((s) => ({ rank: s.rank ?? 0, address: shortAddress(s.address), volumeWei: s.volume.toString(), sharePct: s.sharePct, estimatedReward: s.estimatedReward })),
    };
  }

  async lookup(address: Address): Promise<CampaignLookupResponse> {
    await this.ready;
    const round = selectRound(roundsAt(this.options.config, this.nowSeconds()));
    const own = round ? this.standingsFor(round).find((s) => s.address === address) : undefined;
    if (!own) return { round: round?.id ?? null, volumeWei: "0", trades: 0, rank: null, sharePct: 0, estimatedReward: 0, eligible: false };
    return { round: round?.id ?? null, volumeWei: own.volume.toString(), trades: own.trades, rank: own.rank, sharePct: own.sharePct, estimatedReward: own.estimatedReward, eligible: own.eligible };
  }

  async record(request: RecordRequest): Promise<RecordResponse> {
    await this.ready;
    const id = (request.kind === "trade" ? request.hash : request.requestId).toLowerCase() as Hex;
    const key = `${request.kind}:${id}`;
    const earlier = this.credits.get(key);
    if (earlier) return outcome("duplicate", earlier.volume);
    const check = request.kind === "trade" ? await this.checkTrade(id) : await this.checkBridge(id);
    if (check.outcome !== "credit") return outcome(check.outcome);
    const round = roundAt(this.options.config, check.timestamp);
    if (round === null) return outcome("outside_round");
    // A concurrent call for the same record may have finished while this one was reading the chain.
    const raced = this.credits.get(key);
    if (raced) return outcome("duplicate", raced.volume);
    this.credit(key, { address: check.address, volume: check.volume, round, at: check.timestamp });
    if (request.kind === "bridge") this.quotes.delete(id);
    this.writer?.schedule();
    return { credited: true, volumeWei: check.volume.toString() };
  }

  async exportRound(roundId: number): Promise<CampaignExportResponse | null> {
    await this.ready;
    const { config } = this.options;
    const round = roundsAt(config, this.nowSeconds()).find((r) => r.id === roundId);
    if (!round) return null;
    const ranked = this.standingsFor(round);
    return {
      token: config.token,
      round,
      rules: { topN: config.rules.topN, maxSharePct: config.rules.maxSharePct, minVolumeEth: config.rules.minVolumeEth },
      totals: totalsOf(ranked),
      rows: ranked.map((s) => ({ rank: s.rank, address: s.address, volumeWei: s.volume.toString(), trades: s.trades, sharePct: s.sharePct, estimatedReward: s.estimatedReward, eligible: s.eligible })),
    };
  }

  async flush(): Promise<void> {
    await this.ready;
    await this.writer?.flush();
  }

  private checkTrade(hash: Hex): Promise<TradeCheck> {
    return verifyTrade({ client: this.options.client, router: V4.router, poolManager: V4.poolManager, isEthLaunchPool: this.options.isEthLaunchPool }, hash);
  }

  private async checkBridge(requestId: Hex): Promise<TradeCheck> {
    const quote = this.quotes.get(requestId);
    if (!quote) return { outcome: "not_ours" };
    const { status } = await this.options.bridgeStatus(requestId);
    if (status === "success") return { outcome: "credit", address: quote.recipient, volume: quote.amountOut, timestamp: this.nowSeconds() };
    return { outcome: status === "failed" || status === "refunded" ? "failed" : "pending" };
  }

  private credit(key: string, credit: Credit): void {
    this.credits.set(key, credit);
    let round = this.tallies.get(credit.round);
    if (!round) {
      round = new Map();
      this.tallies.set(credit.round, round);
    }
    const tally = round.get(credit.address);
    if (tally) {
      tally.volume += credit.volume;
      tally.trades += 1;
      tally.firstAt = Math.min(tally.firstAt, credit.at);
    } else {
      round.set(credit.address, { volume: credit.volume, trades: 1, firstAt: credit.at });
    }
  }

  private standingsFor(round: Round): Standing[] {
    const { config } = this.options;
    return standings(this.tallies.get(round.id) ?? new Map(), config.rules, config.minVolumeWei, round.pool);
  }

  private nowSeconds(): number {
    return Math.floor(this.now() / 1000);
  }

  private serialize(): unknown {
    return {
      version: 1,
      credits: [...this.credits.entries()].map(([key, c]) => ({ key, address: c.address, volumeWei: c.volume.toString(), round: c.round, at: c.at })),
      quotes: this.quotes.serialize(),
    };
  }

  private async load(): Promise<void> {
    if (!this.options.file) return;
    const raw = await readJsonFile(this.options.file);
    if (raw === null) return;
    const parsed = Stored.safeParse(raw);
    if (!parsed.success) {
      this.options.logger.warn({ issues: parsed.error.issues.length }, "campaign file ignored");
      return;
    }
    for (const c of parsed.data.credits) if (!this.credits.has(c.key)) this.credit(c.key, { address: c.address, volume: BigInt(c.volumeWei), round: c.round, at: c.at });
    this.quotes.restore(parsed.data.quotes);
    this.options.logger.info({ credits: this.credits.size }, "campaign state loaded");
  }
}

function totalsOf(ranked: readonly Standing[]): CampaignTotals {
  let volume = 0n;
  let trades = 0;
  for (const s of ranked) {
    volume += s.volume;
    trades += s.trades;
  }
  return { volumeWei: volume.toString(), participants: ranked.length, trades };
}
