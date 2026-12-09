import { decodeAbiParameters, decodeEventLog, getAddress, type Address, type Hex } from "viem";
import type { ChainLog } from "../logs/client";
import { ASSETS, LAUNCH_EVENT, V3_FACTORY, ZERO_ADDRESS } from "./contracts";
import { poolIdOf, type PoolKey } from "./pool";

/**
 * How a launch trades and is priced:
 * - instant: a v4 pool opened at launch, its hook read from the factory per token;
 * - curve: a bonding curve that graduates into a v4 pool with the factory's hook;
 * - pool: a concentrated-liquidity pool against WETH opened at launch;
 * - direct: a v4 pool opened at launch whose hook is the factory itself.
 */
export type LaunchKind = "instant" | "curve" | "pool" | "direct";

export interface LaunchFactory {
  address: Address;
  /** Launchpad generation, shown as V1, V2 or V3. */
  version: 1 | 2 | 3;
  kind: LaunchKind;
  /** topic0 of the event that names the launched token. */
  topic: Hex;
  /** First block with factory code (binary search over eth_getCode, 2026-12-09). */
  deployBlock: bigint;
  /** v4 hook of the pools the launches trade in, when the factory fixes it. */
  hook: Address | null;
  fee: number;
  tickSpacing: number;
  /**
   * Router swaps through these pools were simulated on chain (eth_simulateV1): a quoted buy and
   * sell succeed with minOut equal to the quote and revert one unit higher.
   */
  routeVerified: boolean;
}

const POOL_TOPIC: Hex = "0xdb51ea9ad51ab453a65a4cb7e60c3cb378c9501bb002609f8f97778fb6c4235a";
const CURVE_TOPIC: Hex = "0x8d4aad4953d0ca700d468f3753aa14432d1b35b43ec6409f051fb6aa43a89607";
const DIRECT_TOPIC: Hex = "0x01bf263a1db1652580721573296e1a1fa70b3d4c87f61d02a69c4e1109d2d573";
const INSTANT_TOPIC: Hex = "0x842c5bda411a0e2bd89d5c6ff6127908991b5ace838b8ffea29341800846f331";

// Every address and topic below was read on chain 4663 on 2026-12-09 (eth_getLogs at a known launch
// block, eth_getCode, view calls); the curve hooks are the factories' memeHook() answers and the
// pool keys they give hash to the pool ids the launches trade in. Sources in config/contracts/4663.json.
export const LAUNCH_FACTORIES: readonly LaunchFactory[] = [
  { address: "0x0c37a24F5D23A486FA692d1500881d698B1F77a4", version: 1, kind: "pool", topic: POOL_TOPIC, deployBlock: 8_600_612n, hook: null, fee: 0, tickSpacing: 0, routeVerified: false },
  { address: "0xA5aAb3F0c6EeadF30Ef1D3Eb997108E976351feB", version: 1, kind: "pool", topic: POOL_TOPIC, deployBlock: 8_991_118n, hook: null, fee: 0, tickSpacing: 0, routeVerified: false },
  { address: "0xF4fC0CD27fC8EcF17E55eE4c3f7201897dF3eb75", version: 1, kind: "pool", topic: POOL_TOPIC, deployBlock: 39_010_564n, hook: null, fee: 0, tickSpacing: 0, routeVerified: false },
  { address: "0x7E1EAbd52Ae29598e6483F72dCf1a70b14284dB8", version: 2, kind: "curve", topic: CURVE_TOPIC, deployBlock: 23_551_520n, hook: "0x8e99D2009D60A917e9B1c00C04C077b8c0c3a044", fee: 0, tickSpacing: 200, routeVerified: false },
  { address: "0x7eD598BcEf8bd9Edd8C97A195C6d13f40801EC7e", version: 2, kind: "curve", topic: CURVE_TOPIC, deployBlock: 26_841_846n, hook: "0xE5e702641Ea86F4ae6cC3cDaeD2B886f976Be044", fee: 0, tickSpacing: 200, routeVerified: true },
  { address: "0x332F85E7e323214B2D55286414B059ebB1F2A044", version: 2, kind: "direct", topic: DIRECT_TOPIC, deployBlock: 48_376_837n, hook: "0x332F85E7e323214B2D55286414B059ebB1F2A044", fee: 10_000, tickSpacing: 200, routeVerified: true },
  { address: "0x134216dE473810945cD63d6c874e7a5c42E64ced", version: 3, kind: "instant", topic: INSTANT_TOPIC, deployBlock: 123_303_955n, hook: null, fee: 0, tickSpacing: 200, routeVerified: true },
];

export const FACTORY_ADDRESSES: readonly Address[] = LAUNCH_FACTORIES.map((f) => f.address);
export const LAUNCH_TOPICS: readonly Hex[] = [...new Set(LAUNCH_FACTORIES.map((f) => f.topic))];
export const EARLIEST_DEPLOY_BLOCK: bigint = LAUNCH_FACTORIES.reduce((min, f) => (f.deployBlock < min ? f.deployBlock : min), LAUNCH_FACTORIES[0]!.deployBlock);

const BY_ADDRESS = new Map(LAUNCH_FACTORIES.map((f) => [f.address.toLowerCase(), f]));

export function factoryOf(address: string): LaunchFactory | undefined {
  return BY_ADDRESS.get(address.toLowerCase());
}

/** What a launch event says about the token; the rest is read from the chain. */
export interface LaunchRecord {
  address: Address;
  factory: Address;
  deployer: Address;
  /** Pair currency: the zero address for native ETH. */
  pairToken: Address;
  createdBlock: number;
  createdAt: number | null;
  /** Bonding curve of a curve launch. */
  curve: Address | null;
  /** Concentrated-liquidity pool of a pool launch. */
  pool: Address | null;
  /** Upper tick of the locked position of an instant launch. */
  startTick: number | null;
  positionId: string | null;
}

/**
 * The launchpad's own token, launched by the first V1 factory at block 8,963,150 (transaction
 * 0x1f54f25fec...). Seeded so it is listed before the backfill reaches that block; the scan
 * finds the same event later and keeps this record.
 */
export const LAUNCHPAD_TOKEN: LaunchRecord = {
  address: "0x39dBED3a2bd333467115dE45665cC57F813C4571",
  factory: "0x0c37a24F5D23A486FA692d1500881d698B1F77a4",
  deployer: "0xB9F5f4Ea1AF1F5d3678470eb98e8FBdcadEb24b0",
  pairToken: ASSETS.weth,
  createdBlock: 8_963_150,
  createdAt: 0x6a554dad,
  curve: null,
  pool: "0x10CC6BD38112cAc182db90B6a71d8Bb5939526bA",
  startTick: null,
  positionId: null,
};

const word = (data: Hex, i: number): Hex => `0x${data.slice(2 + i * 64, 2 + (i + 1) * 64)}`;
const addressWord = (data: Hex, i: number): Address | null => {
  const w = word(data, i);
  return w.length === 66 && /^0x0{24}[0-9a-f]{40}$/i.test(w) ? getAddress(`0x${w.slice(26)}`) : null;
};
const topicAddress = (topic: Hex | undefined): Address | null => (topic && /^0x0{24}[0-9a-f]{40}$/i.test(topic) ? getAddress(`0x${topic.slice(26)}`) : null);

/** v4 pool key of a launch that trades in a v4 pool, or null when it needs the per-token hook. */
export function factoryPoolKey(factory: LaunchFactory, token: Address, pairToken: Address, hook: Address | null = factory.hook): PoolKey | null {
  if (factory.kind === "pool" || !hook) return null;
  const tokenFirst = BigInt(token) < BigInt(pairToken);
  return {
    currency0: tokenFirst ? token : pairToken,
    currency1: tokenFirst ? pairToken : token,
    fee: factory.fee,
    tickSpacing: factory.tickSpacing,
    hooks: hook,
  };
}

/** Decodes a launch log of a registered factory; null for any other log or a malformed one. */
export function decodeLaunch(log: ChainLog): LaunchRecord | null {
  const factory = factoryOf(log.address);
  if (!factory || log.topics[0] !== factory.topic) return null;
  const base = { factory: factory.address, createdBlock: Number(log.blockNumber), createdAt: log.blockTimestamp, curve: null, pool: null, startTick: null, positionId: null };
  try {
    switch (factory.kind) {
      case "instant": {
        const { args } = decodeEventLog({ abi: [LAUNCH_EVENT], data: log.data, topics: log.topics as [Hex, ...Hex[]] });
        return { ...base, address: getAddress(args.token), deployer: getAddress(args.deployer), pairToken: getAddress(args.pairToken), startTick: args.startTick, positionId: args.positionId.toString() };
      }
      case "pool": {
        // topic1 token, topic2 creator, topic3 the concentrated-liquidity factory; data: pair asset, pool, then launch settings.
        const token = topicAddress(log.topics[1]);
        const deployer = topicAddress(log.topics[2]);
        const pair = addressWord(log.data, 0);
        const pool = addressWord(log.data, 1);
        if (!token || !deployer || !pair || !pool || pool === ZERO_ADDRESS) return null;
        if (topicAddress(log.topics[3])?.toLowerCase() !== V3_FACTORY.toLowerCase() || pair.toLowerCase() !== ASSETS.weth.toLowerCase()) return null;
        return { ...base, address: token, deployer, pairToken: pair, pool };
      }
      case "curve": {
        // topic1 token, topic2 curve, topic3 creator; data: quote asset (zero for native ETH), then launch settings.
        const token = topicAddress(log.topics[1]);
        const curve = topicAddress(log.topics[2]);
        const deployer = topicAddress(log.topics[3]);
        const pair = addressWord(log.data, 0);
        if (!token || !curve || !deployer || !pair) return null;
        return { ...base, address: token, deployer, pairToken: pair, curve };
      }
      case "direct": {
        // topic1 pool id; data: token, pair currency (zero for native ETH), creator.
        const [token, pair, deployer] = decodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "address" }], log.data);
        const key = factoryPoolKey(factory, getAddress(token), getAddress(pair));
        if (!key || poolIdOf(key) !== log.topics[1]) return null;
        return { ...base, address: getAddress(token), deployer: getAddress(deployer), pairToken: getAddress(pair) };
      }
    }
  } catch {
    return null;
  }
}
