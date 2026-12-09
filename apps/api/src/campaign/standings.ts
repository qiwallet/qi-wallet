import type { Address } from "viem";
import type { CampaignRules } from "./config";

/** Credited activity of one address in one round. */
export interface Tally {
  /** Wei. */
  volume: bigint;
  trades: number;
  /** Unix seconds of the first credit; the earlier address ranks higher on equal volume. */
  firstAt: number;
}

export interface Standing {
  address: Address;
  volume: bigint;
  trades: number;
  /** 1-based position among addresses at or above the minimum volume; null below it. */
  rank: number | null;
  /** Inside the top N at or above the minimum volume. */
  eligible: boolean;
  /** Percent of the round pool, capped, four decimals; 0 when not eligible. */
  sharePct: number;
  /** Whole tokens with two decimals, rounded down; 0 when not eligible. */
  estimatedReward: number;
}

const SHARE_SCALE = 10n ** 12n;
const PCT_SCALE = 10n ** 10n;

/**
 * Ranks a round. Among addresses with volume at or above the minimum, the top N by volume share
 * the pool in proportion to their volume over the top-N total; each share is capped at maxSharePct
 * and the capped excess stays undistributed.
 */
export function standings(tallies: ReadonlyMap<Address, Tally>, rules: CampaignRules, minVolumeWei: bigint, pool: number): Standing[] {
  const sorted = [...tallies.entries()].sort(
    ([addrA, a], [addrB, b]) => (b.volume > a.volume ? 1 : b.volume < a.volume ? -1 : 0) || a.firstAt - b.firstAt || (addrA < addrB ? -1 : addrA > addrB ? 1 : 0),
  );
  const qualifies = (t: Tally) => t.volume > 0n && t.volume >= minVolumeWei;
  const top = sorted.filter(([, t]) => qualifies(t)).slice(0, rules.topN);
  const topTotal = top.reduce((sum, [, t]) => sum + t.volume, 0n);
  const cap = BigInt(Math.round(rules.maxSharePct * Number(PCT_SCALE)));
  let rank = 0;
  return sorted.map(([address, t]) => {
    const ranked = qualifies(t) ? ++rank : null;
    const eligible = ranked !== null && ranked <= rules.topN && topTotal > 0n;
    if (!eligible) return { address, volume: t.volume, trades: t.trades, rank: ranked, eligible: false, sharePct: 0, estimatedReward: 0 };
    const raw = (t.volume * SHARE_SCALE) / topTotal;
    const share = raw < cap ? raw : cap;
    return {
      address,
      volume: t.volume,
      trades: t.trades,
      rank: ranked,
      eligible: true,
      sharePct: Number((Number(share) / Number(PCT_SCALE)).toFixed(4)),
      estimatedReward: Number((BigInt(pool) * share * 100n) / SHARE_SCALE) / 100,
    };
  });
}

/** `0x1234…abcd` from a checksummed address. */
export function shortAddress(address: Address): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}
