import { getAddress, zeroAddress, type Address, type Hex } from "viem";
import type { HolderBalance, RawLog } from "@qi/core";

export const TRANSFER_TOPIC: Hex = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const DEAD: Address = "0x000000000000000000000000000000000000dEaD";

export interface HolderAnalysis {
  /** Share of circulating supply held by the ten largest holders (or clusters), in basis points. */
  top10Bps: number;
  holdersCounted: number;
  clustered: boolean;
  clusters: number;
}

function topicAddress(topic: Hex | undefined): Address | null {
  if (!topic || topic.length !== 66) return null;
  return getAddress(`0x${topic.slice(26)}`);
}

export interface Replay {
  balances: Map<Address, bigint>;
  /** Transaction and sender of each holder's first incoming transfer. */
  firstIn: Map<Address, { tx: Hex; from: Address }>;
}

/** Applies Transfer logs, in chain order, to balances rebuilt so far; other logs are ignored. */
export function applyTransfers(replay: Replay, logs: readonly RawLog[]): void {
  const { balances, firstIn } = replay;
  for (const log of logs) {
    if (log.topics[0] !== TRANSFER_TOPIC || log.topics.length !== 3) continue;
    const from = topicAddress(log.topics[1]);
    const to = topicAddress(log.topics[2]);
    if (!from || !to) continue;
    let value: bigint;
    try {
      value = log.data === "0x" ? 0n : BigInt(log.data);
    } catch {
      continue;
    }
    if (from !== zeroAddress) balances.set(from, (balances.get(from) ?? 0n) - value);
    balances.set(to, (balances.get(to) ?? 0n) + value);
    if (value > 0n && !firstIn.has(to)) firstIn.set(to, { tx: log.transactionHash, from });
  }
}

/** Rebuilds balances from the complete Transfer history of one token. */
export function replayTransfers(logs: readonly RawLog[]): Replay {
  const replay: Replay = { balances: new Map(), firstIn: new Map() };
  applyTransfers(replay, logs);
  return replay;
}

class UnionFind {
  private readonly parent = new Map<string, string>();
  find(x: string): string {
    let root = this.parent.get(x) ?? x;
    while (root !== (this.parent.get(root) ?? root)) root = this.parent.get(root) ?? root;
    this.parent.set(x, root);
    return root;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

function sumTop(values: bigint[], n: number): bigint {
  return [...values]
    .sort((a, b) => (a === b ? 0 : a > b ? -1 : 1))
    .slice(0, n)
    .reduce((s, v) => s + v, 0n);
}

function toBps(part: bigint, whole: bigint): number {
  if (whole <= 0n) return 10_000;
  const v = Number((part * 10_000n) / whole);
  return v > 10_000 ? 10_000 : v;
}

/**
 * A sender or transaction that is the first source of more holders than this is a hub (an exchange
 * wallet, a router, a public airdrop) rather than one owner splitting a supply, so it links nobody.
 * Supply-splitting rings seen on chain 4663 used 15 to 25 wallets.
 */
export const CLUSTER_HUB_FANOUT = 200;

/**
 * Top-10 concentration excluding protocol holders. With a replayed history, holders that first
 * received tokens in the same transaction, or from the same non-protocol sender, are merged into
 * one cluster, so a supply split across fresh wallets still counts as one holder. Hubs (see
 * CLUSTER_HUB_FANOUT) are not used as links.
 */
export function analyzeHolders(
  holders: readonly HolderBalance[],
  totalSupply: bigint,
  excluded: ReadonlySet<Address>,
  replay: Replay | null,
): HolderAnalysis {
  const burned = holders.filter((h) => h.address === zeroAddress || h.address === DEAD).reduce((s, h) => s + h.balance, 0n);
  const circulating = totalSupply - burned;
  const counted = holders.filter((h) => h.balance > 0n && !excluded.has(h.address) && h.address !== zeroAddress && h.address !== DEAD);
  const rawTop = sumTop(counted.map((h) => h.balance), 10);

  if (!replay) {
    return { top10Bps: toBps(rawTop, circulating), holdersCounted: counted.length, clustered: false, clusters: counted.length };
  }

  const txFanout = new Map<string, number>();
  const senderFanout = new Map<string, number>();
  for (const h of counted) {
    const first = replay.firstIn.get(h.address);
    if (!first) continue;
    txFanout.set(first.tx, (txFanout.get(first.tx) ?? 0) + 1);
    senderFanout.set(first.from, (senderFanout.get(first.from) ?? 0) + 1);
  }

  const uf = new UnionFind();
  const byTx = new Map<string, Address>();
  const bySender = new Map<string, Address>();
  for (const h of counted) {
    const first = replay.firstIn.get(h.address);
    if (!first) continue;
    if ((txFanout.get(first.tx) ?? 0) <= CLUSTER_HUB_FANOUT) {
      const txKey = byTx.get(first.tx);
      if (txKey) uf.union(h.address, txKey);
      else byTx.set(first.tx, h.address);
    }
    if (first.from !== zeroAddress && !excluded.has(first.from) && (senderFanout.get(first.from) ?? 0) <= CLUSTER_HUB_FANOUT) {
      const senderKey = bySender.get(first.from);
      if (senderKey) uf.union(h.address, senderKey);
      else bySender.set(first.from, h.address);
    }
  }
  const clusterBalances = new Map<string, bigint>();
  for (const h of counted) {
    const root = uf.find(h.address);
    clusterBalances.set(root, (clusterBalances.get(root) ?? 0n) + h.balance);
  }
  const clusterTop = sumTop([...clusterBalances.values()], 10);
  const top = clusterTop > rawTop ? clusterTop : rawTop;
  return { top10Bps: toBps(top, circulating), holdersCounted: counted.length, clustered: true, clusters: clusterBalances.size };
}

export function holdersFromReplay(replay: Replay): HolderBalance[] {
  return [...replay.balances.entries()]
    .filter(([, b]) => b > 0n)
    .map(([address, balance]) => ({ address, balance, isContract: null }))
    .sort((a, b) => (a.balance === b.balance ? 0 : a.balance > b.balance ? -1 : 1));
}
