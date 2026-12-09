import { api, type Campaign, type CampaignRound } from "./api";
import { toMs } from "./format";
import { store } from "./store";

export const SUPPLY = 1_000_000_000;

/** Shown until the API answers; the API stays the source of truth once it does. */
export const ALLOCATION: Campaign["allocation"] = { total: 10_000_000, staking: 3_000_000, volume: 7_000_000 };

export type CampaignState = { data: Campaign | null; failed: boolean };

export const campaignStore = store<CampaignState>({ data: null, failed: false });

/** Never throws: a failed refresh keeps the last good answer, so a blip never blanks the UI. */
export async function loadCampaign(): Promise<void> {
  try {
    const data = await api.campaign();
    campaignStore.set({ data, failed: false });
  } catch {
    campaignStore.set((s) => (s.data ? s : { data: null, failed: true }));
  }
}

export type Phase = CampaignRound["status"];

/** Derived from the clock so a countdown that reaches zero flips state before the next poll. */
export function phaseOf(round: CampaignRound, now: number): Phase {
  if (now < toMs(round.start)) return "upcoming";
  return now < toMs(round.end) ? "live" : "ended";
}

export const PHASE_LABEL: Record<Phase, string> = { live: "Live", upcoming: "Next", ended: "Ended" };

export function countdownParts(ms: number): [string, string][] {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number): string => String(n).padStart(2, "0");
  return [
    [String(Math.floor(s / 86_400)), "d"],
    [pad(Math.floor((s % 86_400) / 3_600)), "h"],
    [pad(Math.floor((s % 3_600) / 60)), "m"],
    [pad(s % 60), "s"],
  ];
}

export function untilTarget(round: CampaignRound, phase: Phase, now: number): number {
  return (phase === "upcoming" ? toMs(round.start) : toMs(round.end)) - now;
}

export const qiw = (n: number): string => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function pct(n: number): string {
  if (n <= 0) return "0%";
  if (n < 0.01) return "<0.01%";
  return `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}
