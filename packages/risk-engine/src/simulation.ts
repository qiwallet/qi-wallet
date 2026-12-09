import { decodeFunctionResult, encodeFunctionData, parseAbi, zeroAddress, type Abi, type Address, type Hex, type PublicClient } from "viem";
import probe from "../probe/transfer-probe.json" with { type: "json" };

const PROBE_ABI = probe.abi as Abi;
const PROBE_CODE = probe.runtimeBytecode as Hex;

/** A fresh address with no history; the probe code is placed here as the receiving wallet. */
export const PROBE_RECEIVER: Address = "0x5a7e000000000000000000000000000000c0ffee";
/** An externally-owned-looking caller for the eth_call. */
export const PROBE_CALLER: Address = "0x00000000000000000000000000000000000c0ffe";

const ERC20 = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const POOL_FACTORIES = parseAbi([
  "function getPool(address,address,uint24) view returns (address)",
  "function getPair(address,address) view returns (address)",
]);
const CURVE = parseAbi(["function curve() view returns (address)"]);

export interface HolderCandidate {
  address: Address;
  role: "pool_manager" | "curve" | "pool" | "pair" | "holder";
  balance: bigint;
}

export interface TransferProbeResult {
  holder: HolderCandidate;
  amount: bigint;
  sentOk: boolean;
  returnOk: boolean;
  received: bigint;
  returned: bigint;
  buyTaxBps: number;
  sellTaxBps: number;
}

const FEE_TIERS = [100, 500, 3000, 10000] as const;

async function balanceOf(client: PublicClient, token: Address, holder: Address): Promise<bigint> {
  try {
    return await client.readContract({ address: token, abi: ERC20, functionName: "balanceOf", args: [holder] });
  } catch {
    return 0n;
  }
}

export interface CandidateSources {
  poolManager: Address;
  concentratedFactory: Address;
  pairFactory: Address;
  quoteAssets: readonly Address[];
}

/** Real holders worth probing from: the pool manager, the launch curve, and pools against the quote assets. */
export async function findHolders(client: PublicClient, token: Address, sources: CandidateSources): Promise<HolderCandidate[]> {
  const addresses: { address: Address; role: HolderCandidate["role"] }[] = [{ address: sources.poolManager, role: "pool_manager" }];

  const lookups: Promise<void>[] = [];
  lookups.push(
    client
      .readContract({ address: token, abi: CURVE, functionName: "curve" })
      .then((curve) => {
        if (curve !== zeroAddress) addresses.push({ address: curve, role: "curve" });
      })
      .catch(() => undefined),
  );
  for (const quote of sources.quoteAssets) {
    for (const fee of FEE_TIERS) {
      lookups.push(
        client
          .readContract({ address: sources.concentratedFactory, abi: POOL_FACTORIES, functionName: "getPool", args: [token, quote, fee] })
          .then((pool) => {
            if (pool !== zeroAddress) addresses.push({ address: pool, role: "pool" });
          })
          .catch(() => undefined),
      );
    }
    lookups.push(
      client
        .readContract({ address: sources.pairFactory, abi: POOL_FACTORIES, functionName: "getPair", args: [token, quote] })
        .then((pair) => {
          if (pair !== zeroAddress) addresses.push({ address: pair, role: "pair" });
        })
        .catch(() => undefined),
    );
  }
  await Promise.all(lookups);

  const withBalances = await Promise.all(addresses.map(async (a) => ({ ...a, balance: await balanceOf(client, token, a.address) })));
  return withBalances.filter((h) => h.balance > 0n).sort((a, b) => (a.balance === b.balance ? 0 : a.balance > b.balance ? -1 : 1));
}

function bps(lost: bigint, base: bigint): number {
  if (base === 0n) return 10_000;
  if (lost <= 0n) return 0;
  return Number((lost * 10_000n) / base);
}

/**
 * Places the probe at `holder` and at a fresh receiver through an eth_call state override, sends
 * `amount` to the receiver and back, and measures both legs by balance delta.
 */
export async function probeTransfer(client: PublicClient, token: Address, holder: HolderCandidate, amount: bigint): Promise<TransferProbeResult> {
  const data = await client.call({
    account: PROBE_CALLER,
    to: holder.address,
    gas: 5_000_000n,
    data: encodeFunctionData({ abi: PROBE_ABI, functionName: "probe", args: [token, PROBE_RECEIVER, amount] }),
    stateOverride: [
      { address: holder.address, code: PROBE_CODE },
      { address: PROBE_RECEIVER, code: PROBE_CODE },
    ],
  });
  if (!data.data) throw new Error("empty probe result");
  const [sentOk, returnOk, received, returned] = decodeFunctionResult({ abi: PROBE_ABI, functionName: "probe", data: data.data }) as readonly [
    boolean,
    boolean,
    bigint,
    bigint,
  ];
  return {
    holder,
    amount,
    sentOk,
    returnOk,
    received,
    returned,
    buyTaxBps: sentOk ? bps(amount - received, amount) : 10_000,
    sellTaxBps: sentOk && received > 0n ? (returnOk ? bps(received - returned, received) : 10_000) : 10_000,
  };
}

/** Small enough to stay under typical max-transaction and max-wallet limits. */
export function probeAmount(holderBalance: bigint, totalSupply: bigint | null): bigint {
  let amount = holderBalance / 100n;
  if (totalSupply !== null && totalSupply > 0n) {
    const cap = totalSupply / 10_000n;
    if (cap > 0n && amount > cap) amount = cap;
  }
  return amount > 0n ? amount : holderBalance;
}
