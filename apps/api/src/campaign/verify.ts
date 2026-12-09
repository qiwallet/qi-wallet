import { decodeEventLog, getAddress, toEventSelector, TransactionNotFoundError, TransactionReceiptNotFoundError, type Address, type Hex, type PublicClient } from "viem";
import { hasAttribution } from "../launchpad/attribution";
import { SWAP_EVENT } from "../launchpad/contracts";
import { ApiFailure } from "../routing";

export type TradeCheck = { outcome: "credit"; address: Address; volume: bigint; timestamp: number } | { outcome: "pending" | "not_ours" | "failed" };

export interface TradeVerifierDeps {
  client: PublicClient;
  router: Address;
  poolManager: Address;
  /** True for an indexed launch pool paired with ETH, false for any other pool, null while unknown. */
  isEthLaunchPool: (poolId: Hex) => boolean | null;
}

interface ReceiptLog {
  address: Address;
  topics: readonly Hex[];
  data: Hex;
}

const SWAP_TOPIC = toEventSelector(SWAP_EVENT);

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * ETH-side volume in wei of the swaps a transaction made through the router in launch pools:
 * the sum of |amount0| over the pool manager's Swap logs. `unknownPool` is set when a swap went
 * through a pool the index cannot place yet.
 */
export function swapVolume(logs: readonly ReceiptLog[], deps: Pick<TradeVerifierDeps, "router" | "poolManager" | "isEthLaunchPool">): { volume: bigint; swaps: number; unknownPool: boolean } {
  let volume = 0n;
  let swaps = 0;
  let unknownPool = false;
  for (const log of logs) {
    if (!same(log.address, deps.poolManager) || log.topics[0] !== SWAP_TOPIC) continue;
    let args: { id: Hex; sender: Address; amount0: bigint };
    try {
      ({ args } = decodeEventLog({ abi: [SWAP_EVENT], data: log.data, topics: log.topics as [Hex, ...Hex[]] }));
    } catch {
      continue;
    }
    if (!same(args.sender, deps.router)) continue;
    const known = deps.isEthLaunchPool(args.id);
    if (known === null) unknownPool = true;
    if (known !== true) continue;
    volume += args.amount0 < 0n ? -args.amount0 : args.amount0;
    swaps += 1;
  }
  return { volume, swaps, unknownPool };
}

/**
 * Checks that a mined transaction is a swap built by this API: sent to the router, carrying the
 * attribution suffix, successful, and swapping in at least one launch pool paired with ETH.
 */
export async function verifyTrade(deps: TradeVerifierDeps, hash: Hex): Promise<TradeCheck> {
  let receipt: Awaited<ReturnType<PublicClient["getTransactionReceipt"]>>;
  try {
    receipt = await deps.client.getTransactionReceipt({ hash });
  } catch (error) {
    if (error instanceof TransactionReceiptNotFoundError) return { outcome: "pending" };
    throw new ApiFailure(503, "error_upstream_unavailable");
  }
  let tx: Awaited<ReturnType<PublicClient["getTransaction"]>>;
  let timestamp: number;
  try {
    const [t, block] = await Promise.all([deps.client.getTransaction({ hash }), deps.client.getBlock({ blockNumber: receipt.blockNumber })]);
    tx = t;
    timestamp = Number(block.timestamp);
  } catch (error) {
    if (error instanceof TransactionNotFoundError) return { outcome: "pending" };
    throw new ApiFailure(503, "error_upstream_unavailable");
  }
  if (!tx.to || !same(tx.to, deps.router) || !hasAttribution(tx.input)) return { outcome: "not_ours" };
  if (receipt.status !== "success") return { outcome: "failed" };
  const { volume, swaps, unknownPool } = swapVolume(receipt.logs, deps);
  if (swaps === 0 || volume === 0n) return { outcome: unknownPool ? "pending" : "not_ours" };
  return { outcome: "credit", address: getAddress(tx.from), volume, timestamp };
}
