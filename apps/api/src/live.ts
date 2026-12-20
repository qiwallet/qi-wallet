import { decodeEventLog, formatEther, getAddress, toEventSelector, type Address, type Hex, type PublicClient } from "viem";
import { errorKind, QUANTUM_VAULT_V3_ABI, type Logger } from "@qi/core";
import type { ChainLog, LogsClient } from "./logs/client";

export type LiveKind = "exposed" | "smart-account" | "deploy" | "quantum";
export type QuantumAction = "open" | "rotate" | "transfer" | "withdraw";

export interface LiveEvent {
  hash: Hex;
  block: number;
  /** Unix seconds. */
  time: number;
  from: Address;
  to: Address | null;
  /** Ether as a decimal string. */
  valueEth: string;
  kind: LiveKind;
  /** Present on quantum vault events only. */
  action?: QuantumAction;
}

export interface LiveStats {
  txSeen: number;
  uniqueSigners: number;
  smartAccountOps: number;
  /** Unix seconds when counting started. */
  since: number;
}

export interface LiveResponse {
  block: number;
  /** Unix seconds of this snapshot. */
  at: number;
  events: LiveEvent[];
  stats: LiveStats;
}

export interface LiveApi {
  snapshot(): Promise<LiveResponse>;
}

const SNAPSHOT_TTL_MS = 2_500;
const EVENT_COUNT = 24;
const FETCH_BUDGET = 80;
const WAVE = 20;
const MAX_DEPTH = 2_400;
const VAULT_LOOKBACK = 300n;
const MAX_SIGNERS = 200_000;
const MAX_QUANTUM_EVENTS = 50;
// Signed transaction envelopes: legacy, access list, dynamic fee, blob and set code. The chain's
// own system transactions (0x64 to 0x6a, including the per-block internal 0x6a) carry no signature.
const SIGNED_TYPES = new Set([0, 1, 2, 3, 4]);

interface RawTransaction {
  hash?: unknown;
  from?: unknown;
  to?: unknown;
  value?: unknown;
  type?: unknown;
}

interface RawBlock {
  number?: unknown;
  timestamp?: unknown;
  transactions?: unknown;
}

interface BlockSummary {
  time: number;
  events: LiveEvent[];
}

const isHexQuantity = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-f]+$/i.test(v);

/** Kind of a transaction for the feed, or null for transactions that carry no user signature. */
export function classifyTransaction(type: number, to: string | null, entryPoints: ReadonlySet<string>): Exclude<LiveKind, "quantum"> | null {
  if (!SIGNED_TYPES.has(type)) return null;
  if (to === null) return "deploy";
  return entryPoints.has(to.toLowerCase()) ? "smart-account" : "exposed";
}

export function summarizeBlock(raw: RawBlock, entryPoints: ReadonlySet<string>): { number: number; summary: BlockSummary } | null {
  if (!isHexQuantity(raw.number) || !isHexQuantity(raw.timestamp) || !Array.isArray(raw.transactions)) return null;
  const number = Number(BigInt(raw.number));
  const time = Number(BigInt(raw.timestamp));
  const events: LiveEvent[] = [];
  for (const tx of raw.transactions as RawTransaction[]) {
    if (typeof tx !== "object" || tx === null || !isHexQuantity(tx.type) || typeof tx.hash !== "string" || typeof tx.from !== "string") continue;
    const to = typeof tx.to === "string" && /^0x[0-9a-fA-F]{40}$/.test(tx.to) ? getAddress(tx.to.toLowerCase()) : null;
    const kind = classifyTransaction(Number(BigInt(tx.type)), to, entryPoints);
    if (!kind) continue;
    events.push({
      hash: tx.hash as Hex,
      block: number,
      time,
      from: getAddress(tx.from.toLowerCase()),
      to,
      valueEth: formatEther(isHexQuantity(tx.value) ? BigInt(tx.value) : 0n),
      kind,
    });
  }
  // Newest first within the block, matching the order of the whole feed.
  events.reverse();
  return { number, summary: { time, events } };
}

const QUANTUM_EVENTS = ["VaultOpened", "KeyRotated", "TransferredToVault", "Withdrawn"] as const;
const QUANTUM_TOPICS = QUANTUM_EVENTS.map((name) => {
  const item = QUANTUM_VAULT_V3_ABI.find((e) => e.type === "event" && e.name === name);
  if (!item || item.type !== "event") throw new Error(`missing vault event ${name}`);
  return toEventSelector(item);
});

/** A vault log as a feed event; time comes from the log or the caller. */
export function quantumEvent(log: ChainLog, vault: Address, time: number): LiveEvent | null {
  try {
    const parsed = decodeEventLog({ abi: QUANTUM_VAULT_V3_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
    const base = { hash: log.transactionHash, block: Number(log.blockNumber), time, kind: "quantum" as const };
    switch (parsed.eventName) {
      case "VaultOpened":
        return { ...base, from: parsed.args.owner, to: vault, valueEth: "0", action: "open" };
      case "KeyRotated":
        return { ...base, from: parsed.args.owner, to: vault, valueEth: "0", action: "rotate" };
      case "TransferredToVault":
        return { ...base, from: parsed.args.from, to: parsed.args.to, valueEth: formatEther(parsed.args.amount), action: "transfer" };
      case "Withdrawn":
        return { ...base, from: parsed.args.owner, to: parsed.args.to, valueEth: formatEther(parsed.args.amount), action: "withdraw" };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export interface LiveFeedOptions {
  client: PublicClient;
  logs: LogsClient;
  entryPoints: readonly Address[];
  vault: Address | null;
  logger: Logger;
  now?: () => number;
}

/**
 * Recent signed transactions on chain 4663, refreshed on demand at most every 2.5 s and shared by
 * every caller. Blocks are fetched once and reused; each refresh fetches at most 80 blocks.
 */
export class LiveFeed implements LiveApi {
  private readonly blocks = new Map<number, BlockSummary>();
  private readonly signers = new Set<string>();
  private readonly entryPoints: ReadonlySet<string>;
  private readonly now: () => number;
  private readonly since: number;
  private stats = { txSeen: 0, smartAccountOps: 0 };
  private quantum: LiveEvent[] = [];
  private vaultScanned: bigint | null = null;
  private last: { at: number; value: LiveResponse } | null = null;
  private inflight: Promise<LiveResponse> | null = null;

  constructor(private readonly options: LiveFeedOptions) {
    this.entryPoints = new Set(options.entryPoints.map((a) => a.toLowerCase()));
    this.now = options.now ?? Date.now;
    this.since = Math.floor(this.now() / 1000);
  }

  snapshot(): Promise<LiveResponse> {
    if (this.last && this.now() - this.last.at < SNAPSHOT_TTL_MS) return Promise.resolve(this.last.value);
    if (!this.inflight) {
      this.inflight = this.refresh().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async refresh(): Promise<LiveResponse> {
    const head = Number(await this.options.client.getBlockNumber());
    const floor = head - MAX_DEPTH + 1;
    let budget = FETCH_BUDGET;
    while (budget > 0) {
      const missing: number[] = [];
      let counted = 0;
      for (let n = head; n >= floor && missing.length < Math.min(WAVE, budget); n -= 1) {
        const block = this.blocks.get(n);
        if (!block) missing.push(n);
        else if ((counted += block.events.length) >= EVENT_COUNT) break;
      }
      if (missing.length === 0) break;
      budget -= missing.length;
      const fetched = await Promise.all(missing.map((n) => this.fetchBlock(n)));
      if (fetched.every((ok) => !ok)) break;
    }
    for (const n of this.blocks.keys()) if (n < floor) this.blocks.delete(n);
    if (this.options.vault) await this.refreshVault(BigInt(head)).catch((error: unknown) => this.options.logger.warn({ kind: errorKind(error) }, "vault events unavailable"));

    const events: LiveEvent[] = [];
    for (let n = head; n >= floor && events.length < EVENT_COUNT; n -= 1) {
      const block = this.blocks.get(n);
      if (block) events.push(...block.events);
    }
    const merged = [...events, ...this.quantum.filter((e) => e.block >= floor)].sort((a, b) => b.block - a.block).slice(0, EVENT_COUNT);
    const value: LiveResponse = {
      block: head,
      at: Math.floor(this.now() / 1000),
      events: merged,
      stats: { txSeen: this.stats.txSeen, uniqueSigners: this.signers.size, smartAccountOps: this.stats.smartAccountOps, since: this.since },
    };
    this.last = { at: this.now(), value };
    return value;
  }

  private async fetchBlock(n: number): Promise<boolean> {
    try {
      const raw = (await this.options.client.request({ method: "eth_getBlockByNumber", params: [`0x${n.toString(16)}`, true] })) as RawBlock | null;
      const parsed = raw ? summarizeBlock(raw, this.entryPoints) : null;
      if (!parsed || this.blocks.has(parsed.number)) return parsed !== null;
      this.blocks.set(parsed.number, parsed.summary);
      for (const e of parsed.summary.events) {
        this.stats.txSeen += 1;
        if (e.kind === "smart-account") this.stats.smartAccountOps += 1;
        if (this.signers.size < MAX_SIGNERS) this.signers.add(e.from.slice(2, 18).toLowerCase());
      }
      return true;
    } catch {
      return false;
    }
  }

  private async refreshVault(head: bigint): Promise<void> {
    const vault = this.options.vault;
    if (!vault) return;
    const start = this.vaultScanned === null || head - this.vaultScanned > VAULT_LOOKBACK ? head - VAULT_LOOKBACK + 1n : this.vaultScanned + 1n;
    if (start > head) return;
    const logs = await this.options.logs.range({ address: vault, topics: [QUANTUM_TOPICS] }, start, head);
    for (const log of logs) {
      const time = log.blockTimestamp ?? this.blocks.get(Number(log.blockNumber))?.time ?? (await this.blockTime(log.blockNumber));
      const event = time === null ? null : quantumEvent(log, vault, time);
      if (event) this.quantum.push(event);
    }
    this.quantum = this.quantum.sort((a, b) => b.block - a.block).slice(0, MAX_QUANTUM_EVENTS);
    this.vaultScanned = head;
  }

  private async blockTime(blockNumber: bigint): Promise<number | null> {
    const block = await this.options.client.getBlock({ blockNumber }).catch(() => null);
    return block ? Number(block.timestamp) : null;
  }
}
