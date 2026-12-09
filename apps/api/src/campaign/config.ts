import { parseEther } from "viem";
import { z } from "zod";
import raw from "../../../../config/campaign.json" with { type: "json" };
import { ConfigError } from "../env";

/** Plain decimal with at most 18 fraction digits, so it converts to wei without rounding. */
const DECIMAL_ETH = /^(0|[1-9][0-9]*)(\.[0-9]{1,18})?$/;

const RoundSchema = z.object({
  id: z.number().int().positive(),
  start: z.iso.datetime(),
  end: z.iso.datetime(),
  pool: z.number().int().positive(),
});

const CampaignSchema = z
  .object({
    token: z.string().regex(/^[A-Z0-9]{2,11}$/),
    allocation: z.object({
      total: z.number().int().positive(),
      staking: z.number().int().nonnegative(),
      volume: z.number().int().nonnegative(),
    }),
    rounds: z.array(RoundSchema).max(520),
    rules: z.object({
      topN: z.number().int().min(1).max(10_000),
      maxSharePct: z.number().gt(0).max(100),
      minVolumeEth: z
        .number()
        .nonnegative()
        .refine((v) => DECIMAL_ETH.test(String(v))),
    }),
  })
  .superRefine((c, ctx) => {
    if (c.allocation.staking + c.allocation.volume > c.allocation.total) ctx.addIssue({ code: "custom", path: ["allocation"], message: "parts exceed total" });
    if (c.rounds.reduce((sum, r) => sum + r.pool, 0) > c.allocation.volume) ctx.addIssue({ code: "custom", path: ["rounds"], message: "round pools exceed the volume allocation" });
    const ids = new Set<number>();
    c.rounds.forEach((r, i) => {
      if (ids.has(r.id)) ctx.addIssue({ code: "custom", path: ["rounds", i, "id"], message: "duplicate id" });
      ids.add(r.id);
      if (Date.parse(r.start) >= Date.parse(r.end)) ctx.addIssue({ code: "custom", path: ["rounds", i], message: "start must be before end" });
      const previous = c.rounds[i - 1];
      if (previous && Date.parse(r.start) < Date.parse(previous.end)) ctx.addIssue({ code: "custom", path: ["rounds", i], message: "rounds must be ordered and must not overlap" });
    });
  });

export type RoundStatus = "upcoming" | "live" | "ended";

export interface RoundWindow {
  id: number;
  /** Unix seconds, inclusive. */
  start: number;
  /** Unix seconds, exclusive. */
  end: number;
  /** Whole tokens set aside for this round. */
  pool: number;
}

export interface Round extends RoundWindow {
  status: RoundStatus;
}

export interface CampaignRules {
  topN: number;
  maxSharePct: number;
  minVolumeEth: number;
}

export interface CampaignConfig {
  token: string;
  allocation: { total: number; staking: number; volume: number };
  rounds: RoundWindow[];
  rules: CampaignRules;
  minVolumeWei: bigint;
}

const toSeconds = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

/** Validates a campaign definition; a bad file stops the service at startup. */
export function parseCampaignConfig(input: unknown): CampaignConfig {
  const parsed = CampaignSchema.safeParse(input);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new ConfigError(`invalid campaign config: ${keys}`);
  }
  const c = parsed.data;
  return {
    token: c.token,
    allocation: c.allocation,
    rounds: c.rounds.map((r) => ({ id: r.id, start: toSeconds(r.start), end: toSeconds(r.end), pool: r.pool })),
    rules: c.rules,
    minVolumeWei: parseEther(String(c.rules.minVolumeEth)),
  };
}

/** The campaign bundled from config/campaign.json; a change ships with the next api deploy. */
export function loadCampaignConfig(): CampaignConfig {
  return parseCampaignConfig(raw);
}

export function roundStatus(round: RoundWindow, nowSeconds: number): RoundStatus {
  if (nowSeconds < round.start) return "upcoming";
  return nowSeconds < round.end ? "live" : "ended";
}

export function roundsAt(config: CampaignConfig, nowSeconds: number): Round[] {
  return config.rounds.map((r) => ({ ...r, status: roundStatus(r, nowSeconds) }));
}

/** The live round, else the next upcoming one, else the last one that ended. */
export function selectRound(rounds: readonly Round[]): Round | null {
  return rounds.find((r) => r.status === "live") ?? rounds.find((r) => r.status === "upcoming") ?? rounds.findLast((r) => r.status === "ended") ?? null;
}

/** Id of the round whose window contains the timestamp, or null between and outside rounds. */
export function roundAt(config: CampaignConfig, timestampSeconds: number): number | null {
  return config.rounds.find((r) => timestampSeconds >= r.start && timestampSeconds < r.end)?.id ?? null;
}
