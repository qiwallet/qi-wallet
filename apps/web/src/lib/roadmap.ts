/** Dated public facts about moving accounts off today's signatures. Update when a source changes; never guess a date. */
export type RoadmapItem = { date: string; title: string; text: string; state: "live" | "scheduled" | "target" | "plan" };

export const ROADMAP: RoadmapItem[] = [
  { date: "2026-12-19", title: "Quantum Key in the vault", text: "Qi Wallet's vault checks a leanSPHINCS signature on every transfer, on chain 4663.", state: "live" },
  { date: "2026-12-17", title: "Account migration scheduled", text: "Layer 1 core developers schedule EIP-7851 and EIP-8151 for the Hegotá upgrade, next to EIP-8141 frame transactions. No activation date.", state: "scheduled" },
  { date: "2026-12-17", title: "Plan for chain 4663's stack", text: "A seven-step plan for 2027: add a hash-based key to the same address. leanSPHINCS leads. Each chain decides for itself.", state: "plan" },
  { date: "2026-12-29", title: "Hegotá spec freeze", text: "The target date for freezing what the upgrade contains.", state: "target" },
];

export const ROADMAP_STATE: Record<RoadmapItem["state"], string> = { live: "Live", scheduled: "Scheduled", target: "Target", plan: "Plan" };
