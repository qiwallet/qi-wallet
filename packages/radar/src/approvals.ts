import { getAddress, pad, parseAbi, toEventSelector, type Address, type Hex, type PublicClient } from "viem";
import type { ChainConfig, LogsSource, RawLog, SourceStatus } from "@qi/core";
import type { ApprovalItem, ApprovalKind } from "./types";

export const TOPICS = {
  approval: toEventSelector("Approval(address,address,uint256)"),
  approvalForAll: toEventSelector("ApprovalForAll(address,address,bool)"),
  permit2Approval: toEventSelector("Approval(address,address,address,uint160,uint48)"),
  permit2Permit: toEventSelector("Permit(address,address,address,uint160,uint48,uint48)"),
  transfer: toEventSelector("Transfer(address,address,uint256)"),
} as const;

const ABI = parseAbi([
  "function allowance(address owner, address spender) view returns (uint256)",
  "function isApprovedForAll(address owner, address operator) view returns (bool)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);
/** Decimals above this are treated as unknown rather than trusted for display. */
const MAX_DECIMALS = 36;
const PERMIT2_ABI = parseAbi(["function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)"]);

const UNLIMITED = 2n ** 128n;

export function ownerTopic(owner: Address): Hex {
  return pad(owner).toLowerCase() as Hex;
}

function topicAddress(topic: Hex | undefined): Address | null {
  return topic && topic.length === 66 ? getAddress(`0x${topic.slice(26)}`) : null;
}

interface Pair {
  kind: ApprovalKind;
  token: Address;
  spender: Address;
}

/** (token, spender) pairs ever approved by `owner`, from Approval, ApprovalForAll and allowance-contract events. */
export function approvalPairs(logs: readonly RawLog[], permit2: Address): Pair[] {
  const seen = new Map<string, Pair>();
  for (const log of logs) {
    let pair: Pair | null = null;
    if (log.topics[0] === TOPICS.approval && log.topics.length === 3) {
      const spender = topicAddress(log.topics[2]);
      if (spender) pair = { kind: "erc20", token: log.address, spender };
    } else if (log.topics[0] === TOPICS.approvalForAll && log.topics.length === 3) {
      const operator = topicAddress(log.topics[2]);
      if (operator) pair = { kind: "nft_all", token: log.address, spender: operator };
    } else if ((log.topics[0] === TOPICS.permit2Approval || log.topics[0] === TOPICS.permit2Permit) && log.address === permit2) {
      const token = topicAddress(log.topics[2]);
      const spender = topicAddress(log.topics[3]);
      if (token && spender) pair = { kind: "allowance_contract", token, spender };
    }
    if (pair) seen.set(`${pair.kind}:${pair.token}:${pair.spender}`, pair);
  }
  return [...seen.values()];
}

export interface ApprovalsResult {
  status: SourceStatus;
  items: ApprovalItem[];
}

function worst(a: SourceStatus, b: SourceStatus): SourceStatus {
  const rank: Record<SourceStatus, number> = { ok: 0, partial: 1, unavailable: 2 };
  return rank[a] >= rank[b] ? a : b;
}

/** Current, non-zero permissions granted by `owner`: candidate pairs from logs, confirmed by multicall. */
export async function readApprovals(
  client: PublicClient,
  chain: ChainConfig,
  logs: LogsSource,
  owner: Address,
  nowSeconds: number,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<ApprovalsResult> {
  const topic = ownerTopic(owner);
  const queries = await Promise.allSettled([
    logs.getLogs({ topics: [TOPICS.approval, topic] }, { signal, timeoutMs }),
    logs.getLogs({ topics: [TOPICS.approvalForAll, topic] }, { signal, timeoutMs }),
    logs.getLogs({ address: chain.permit2, topics: [TOPICS.permit2Approval, topic] }, { signal, timeoutMs }),
    logs.getLogs({ address: chain.permit2, topics: [TOPICS.permit2Permit, topic] }, { signal, timeoutMs }),
  ]);
  let status: SourceStatus = "ok";
  const all: RawLog[] = [];
  for (const q of queries) {
    if (q.status === "rejected") return { status: "unavailable", items: [] };
    status = worst(status, q.value.status);
    all.push(...q.value.logs);
  }

  const pairs = approvalPairs(all, chain.permit2);
  if (pairs.length === 0) return { status, items: [] };

  const reads = await client.multicall({
    allowFailure: true,
    contracts: pairs.map((p) =>
      p.kind === "erc20"
        ? { address: p.token, abi: ABI, functionName: "allowance" as const, args: [owner, p.spender] as const }
        : p.kind === "nft_all"
          ? { address: p.token, abi: ABI, functionName: "isApprovedForAll" as const, args: [owner, p.spender] as const }
          : { address: chain.permit2, abi: PERMIT2_ABI, functionName: "allowance" as const, args: [owner, p.token, p.spender] as const },
    ),
  });

  const active: { pair: Pair; amount: string }[] = [];
  reads.forEach((r, i) => {
    const pair = pairs[i]!;
    if (r.status !== "success") return;
    if (pair.kind === "erc20" && typeof r.result === "bigint" && r.result > 0n) {
      active.push({ pair, amount: r.result >= UNLIMITED ? "unlimited" : r.result.toString() });
    } else if (pair.kind === "nft_all" && r.result === true) {
      active.push({ pair, amount: "all" });
    } else if (pair.kind === "allowance_contract" && Array.isArray(r.result)) {
      const [amount, expiration] = r.result as readonly [bigint, number, number];
      if (amount > 0n && expiration > nowSeconds) active.push({ pair, amount: amount === 2n ** 160n - 1n || amount >= UNLIMITED ? "unlimited" : amount.toString() });
    }
  });
  if (active.length === 0) return { status, items: [] };

  // Symbol and decimals in one multicall: two reads per token, symbol first.
  const tokens = [...new Set(active.map((a) => a.pair.token))];
  const meta = await client
    .multicall({
      allowFailure: true,
      contracts: tokens.flatMap((t) => [
        { address: t, abi: ABI, functionName: "symbol" as const },
        { address: t, abi: ABI, functionName: "decimals" as const },
      ]),
    })
    .catch(() => tokens.flatMap(() => [{ status: "failure" as const }, { status: "failure" as const }]));
  const symbolOf = new Map<Address, string | null>();
  const decimalsOf = new Map<Address, number | null>();
  tokens.forEach((t, i) => {
    const s = meta[2 * i];
    const d = meta[2 * i + 1];
    symbolOf.set(t, s && s.status === "success" && typeof s.result === "string" ? s.result.slice(0, 32) : null);
    const decimals = d && d.status === "success" ? Number(d.result) : NaN;
    decimalsOf.set(t, Number.isInteger(decimals) && decimals >= 0 && decimals <= MAX_DECIMALS ? decimals : null);
  });

  const known = new Set(chain.knownSpenders.map((s) => s.address));
  return {
    status,
    items: active.map(({ pair, amount }) => ({
      token: pair.token,
      symbol: symbolOf.get(pair.token) ?? null,
      decimals: decimalsOf.get(pair.token) ?? null,
      spender: pair.spender,
      kind: pair.kind,
      amount,
      knownSpender: known.has(pair.spender),
    })),
  };
}
