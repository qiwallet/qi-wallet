import { getAddress, type Address, type Hex } from "viem";
import { findLookAlike, type LogsSource, type RawLog, type SourceStatus } from "@qi/core";
import { ownerTopic, TOPICS } from "./approvals";
import type { PoisoningSuspect } from "./types";

function topicAddress(topic: Hex | undefined): Address | null {
  return topic && topic.length === 66 ? getAddress(`0x${topic.slice(26)}`) : null;
}

function value(log: RawLog): bigint {
  return log.data === "0x" || log.data.length < 3 ? 0n : BigInt(log.data.slice(0, 66));
}

/**
 * Poisoning traces in token transfer history: transfers from, or zero-value transfers to, an
 * address that imitates one the owner really paid.
 */
export function findPoisoning(owner: Address, outgoing: readonly RawLog[], incoming: readonly RawLog[]): PoisoningSuspect[] {
  const paid = new Set<Address>();
  for (const log of outgoing) {
    const to = topicAddress(log.topics[2]);
    if (to && value(log) > 0n && to !== owner) paid.add(to);
  }
  const counterparties = [...paid];
  const suspects = new Map<Address, PoisoningSuspect>();

  for (const log of incoming) {
    const from = topicAddress(log.topics[1]);
    if (!from || paid.has(from) || suspects.has(from)) continue;
    const match = findLookAlike(from, counterparties, 4);
    if (match) suspects.set(from, { address: from, imitates: match.target, token: log.address, zeroValue: value(log) === 0n });
  }
  for (const log of outgoing) {
    const to = topicAddress(log.topics[2]);
    if (!to || value(log) !== 0n || paid.has(to) || suspects.has(to)) continue;
    const match = findLookAlike(to, counterparties, 4);
    if (match) suspects.set(to, { address: to, imitates: match.target, token: log.address, zeroValue: true });
  }
  return [...suspects.values()];
}

export async function readPoisoning(
  logs: LogsSource,
  owner: Address,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<{ status: SourceStatus; suspects: PoisoningSuspect[] }> {
  const topic = ownerTopic(owner);
  const [out, inc] = await Promise.allSettled([
    logs.getLogs({ topics: [TOPICS.transfer, topic] }, { signal, timeoutMs }),
    logs.getLogs({ topics: [TOPICS.transfer, null, topic] }, { signal, timeoutMs }),
  ]);
  if (out.status === "rejected" || inc.status === "rejected") return { status: "unavailable", suspects: [] };
  const erc20 = (l: RawLog) => l.topics.length === 3;
  const suspects = findPoisoning(owner, out.value.logs.filter(erc20), inc.value.logs.filter(erc20));
  const status: SourceStatus = out.value.status === "ok" && inc.value.status === "ok" ? "ok" : "partial";
  return { status, suspects };
}
