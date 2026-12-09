import type { ChainReport, Finding, RadarReport } from "./types";

/**
 * Risk scores, 0 best and 100 worst. The weights are part of the public methodology and change
 * only with a documented version bump.
 */
export const SCORE_WEIGHTS = {
  quantum: {
    contractOnly: 20,
    keyUnexposed: 25,
    firstExposedChain: 60,
    eachMoreExposedChain: 10,
    exposedCap: 90,
    delegated: 10,
  },
  drain: {
    unknownDelegate: 100,
    knownDelegate: 15,
    unlimitedUnknownEach: 20,
    unlimitedUnknownCap: 60,
    nftAllUnknownEach: 25,
    nftAllUnknownCap: 50,
    poisoning: 20,
  },
  approval: {
    unlimitedUnknown: 25,
    unlimitedKnown: 10,
    limitedUnknown: 8,
    limitedKnown: 2,
    nftAllUnknown: 30,
    nftAllKnown: 10,
  },
} as const;

const cap = (n: number): number => Math.max(0, Math.min(100, Math.round(n)));

export function quantumScore(chains: readonly ChainReport[]): number {
  const ok = chains.filter((c) => c.ok);
  if (ok.length === 0) return 0;
  const w = SCORE_WEIGHTS.quantum;
  if (ok.every((c) => c.accountType === "contract")) return w.contractOnly;
  const exposed = ok.filter((c) => c.publicKeyExposed === true && c.accountType !== "contract").length;
  let score = exposed === 0 ? w.keyUnexposed : Math.min(w.exposedCap, w.firstExposedChain + w.eachMoreExposedChain * (exposed - 1));
  if (ok.some((c) => c.accountType === "delegated")) score += w.delegated;
  return cap(score);
}

export function drainScore(chains: readonly ChainReport[]): number {
  const w = SCORE_WEIGHTS.drain;
  if (chains.some((c) => c.delegate && !c.delegate.known)) return w.unknownDelegate;
  let score = 0;
  if (chains.some((c) => c.delegate?.known)) score += w.knownDelegate;
  const items = chains.flatMap((c) => c.approvals.items);
  const unlimitedUnknown = items.filter((i) => i.amount === "unlimited" && !i.knownSpender).length;
  const nftUnknown = items.filter((i) => i.kind === "nft_all" && !i.knownSpender).length;
  score += Math.min(w.unlimitedUnknownCap, unlimitedUnknown * w.unlimitedUnknownEach);
  score += Math.min(w.nftAllUnknownCap, nftUnknown * w.nftAllUnknownEach);
  if (chains.some((c) => c.poisoning.suspects.length > 0)) score += w.poisoning;
  return cap(score);
}

export function approvalScore(chains: readonly ChainReport[]): number {
  const w = SCORE_WEIGHTS.approval;
  let score = 0;
  for (const item of chains.flatMap((c) => c.approvals.items)) {
    if (item.kind === "nft_all") score += item.knownSpender ? w.nftAllKnown : w.nftAllUnknown;
    else if (item.amount === "unlimited") score += item.knownSpender ? w.unlimitedKnown : w.unlimitedUnknown;
    else score += item.knownSpender ? w.limitedKnown : w.limitedUnknown;
  }
  return cap(score);
}

const list = (chains: readonly ChainReport[]): string => chains.map((c) => String(c.chainId)).join(", ");

export function buildFindings(chains: readonly ChainReport[]): Finding[] {
  const findings: Finding[] = [];
  const ok = chains.filter((c) => c.ok);
  const down = chains.filter((c) => !c.ok);
  if (down.length > 0) findings.push({ code: "chain_unavailable", severity: "attention", category: "quantum", params: { chains: list(down) } });

  const exposed = ok.filter((c) => c.publicKeyExposed === true && c.accountType !== "contract");
  if (ok.length > 0 && ok.every((c) => c.accountType === "contract")) {
    findings.push({ code: "account_contract", severity: "safe", category: "quantum", params: { chains: list(ok) } });
  } else if (exposed.length > 0) {
    findings.push({ code: "quantum_key_exposed", severity: "attention", category: "quantum", params: { chains: list(exposed) } });
  } else if (ok.length > 0) {
    findings.push({ code: "quantum_key_not_exposed", severity: "safe", category: "quantum", params: { chains: list(ok) } });
  }

  const unknownDelegates = ok.filter((c) => c.delegate && !c.delegate.known);
  if (unknownDelegates.length > 0) {
    findings.push({ code: "delegation_unknown", severity: "blocked", category: "drain", params: { chains: list(unknownDelegates) } });
  }
  const knownDelegates = ok.filter((c) => c.delegate?.known);
  if (knownDelegates.length > 0) {
    findings.push({
      code: "delegation_known",
      severity: "attention",
      category: "drain",
      params: { chains: list(knownDelegates), label: knownDelegates[0]!.delegate!.label ?? "" },
    });
  }

  const byKind = (pred: (i: ChainReport["approvals"]["items"][number]) => boolean) => {
    const hits = ok.filter((c) => c.approvals.items.some(pred));
    return { count: ok.reduce((n, c) => n + c.approvals.items.filter(pred).length, 0), chains: list(hits) };
  };
  const groups = [
    { code: "approval_unlimited_unknown", severity: "blocked", pred: (i: ChainReport["approvals"]["items"][number]) => i.kind !== "nft_all" && i.amount === "unlimited" && !i.knownSpender },
    { code: "approval_nft_all_unknown", severity: "blocked", pred: (i: ChainReport["approvals"]["items"][number]) => i.kind === "nft_all" && !i.knownSpender },
    { code: "approval_unlimited_known", severity: "attention", pred: (i: ChainReport["approvals"]["items"][number]) => i.kind !== "nft_all" && i.amount === "unlimited" && i.knownSpender },
    { code: "approval_limited_unknown", severity: "attention", pred: (i: ChainReport["approvals"]["items"][number]) => i.kind !== "nft_all" && i.amount !== "unlimited" && !i.knownSpender },
    { code: "approval_nft_all_known", severity: "attention", pred: (i: ChainReport["approvals"]["items"][number]) => i.kind === "nft_all" && i.knownSpender },
  ] as const;
  for (const g of groups) {
    const { count, chains: where } = byKind(g.pred);
    if (count > 0) findings.push({ code: g.code, severity: g.severity, category: "approval", params: { count, chains: where } });
  }

  const approvalsDown = ok.filter((c) => c.approvals.status === "unavailable");
  const approvalsPartial = ok.filter((c) => c.approvals.status === "partial");
  if (approvalsDown.length > 0) findings.push({ code: "approvals_unavailable", severity: "attention", category: "approval", params: { chains: list(approvalsDown) } });
  if (approvalsPartial.length > 0) findings.push({ code: "approvals_partial", severity: "attention", category: "approval", params: { chains: list(approvalsPartial) } });
  if (ok.length > 0 && approvalsDown.length === 0 && approvalsPartial.length === 0 && ok.every((c) => c.approvals.items.length === 0)) {
    findings.push({ code: "approvals_none", severity: "safe", category: "approval", params: {} });
  }

  const poisoned = ok.filter((c) => c.poisoning.suspects.length > 0);
  if (poisoned.length > 0) {
    findings.push({
      code: "poisoning_suspects",
      severity: "attention",
      category: "drain",
      params: { count: poisoned.reduce((n, c) => n + c.poisoning.suspects.length, 0), chains: list(poisoned) },
    });
  }
  const poisoningDown = ok.filter((c) => c.poisoning.status === "unavailable");
  if (poisoningDown.length > 0) findings.push({ code: "poisoning_unavailable", severity: "attention", category: "drain", params: { chains: list(poisoningDown) } });
  else if (ok.length > 0 && poisoned.length === 0) findings.push({ code: "poisoning_none", severity: "safe", category: "drain", params: {} });

  return findings;
}

export function scoresOf(chains: readonly ChainReport[]): RadarReport["scores"] {
  return { quantum: quantumScore(chains), drain: drainScore(chains), approval: approvalScore(chains) };
}
