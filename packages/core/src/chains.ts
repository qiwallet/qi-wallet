import { getAddress, type Address } from "viem";
import chain4663 from "../../../config/chains/4663.json" with { type: "json" };
import chain1 from "../../../config/chains/1.json" with { type: "json" };
import chain8453 from "../../../config/chains/8453.json" with { type: "json" };
import chain42161 from "../../../config/chains/42161.json" with { type: "json" };
import contracts4663 from "../../../config/contracts/4663.json" with { type: "json" };
import { REGISTRY_ROLES, type LabelledAddress, type RegistryEntry, type RegistryRole } from "./types";

export interface ChainConfig {
  chainId: number;
  name: string;
  nativeSymbol: string;
  rpcEnv: string;
  defaultRpc: string;
  archiveRpcEnv: string;
  explorerApiEnv: string;
  defaultExplorerApi: string | null;
  multicall3: Address;
  permit2: Address;
  knownDelegates: LabelledAddress[];
  knownSpenders: LabelledAddress[];
  policy: { safeSwap: Address[]; registry: RegistryEntry[] };
  verifiedAt: string;
}

interface RawLabelled {
  address: string;
  label: string;
  source: string;
  verifiedAt: string;
}

interface RawChain {
  chainId: number;
  name: string;
  nativeSymbol: string;
  rpcEnv: string;
  defaultRpc: string;
  archiveRpcEnv: string;
  explorerApiEnv: string;
  defaultExplorerApi?: string | null;
  multicall3: string;
  permit2: string;
  knownDelegates: RawLabelled[];
  knownSpenders: RawLabelled[];
  policy: { safeSwap: string[]; registry: { address: string; roles: string[]; label?: string }[] };
  verifiedAt: string;
}

function labelled(raw: RawLabelled[]): LabelledAddress[] {
  return raw.map((r) => ({ address: getAddress(r.address), label: r.label, source: r.source, verifiedAt: r.verifiedAt }));
}

function toChain(raw: RawChain): ChainConfig {
  return {
    chainId: raw.chainId,
    name: raw.name,
    nativeSymbol: raw.nativeSymbol,
    rpcEnv: raw.rpcEnv,
    defaultRpc: raw.defaultRpc,
    archiveRpcEnv: raw.archiveRpcEnv,
    explorerApiEnv: raw.explorerApiEnv,
    defaultExplorerApi: raw.defaultExplorerApi ?? null,
    multicall3: getAddress(raw.multicall3),
    permit2: getAddress(raw.permit2),
    knownDelegates: labelled(raw.knownDelegates),
    knownSpenders: labelled(raw.knownSpenders),
    policy: {
      safeSwap: raw.policy.safeSwap.map((a) => getAddress(a)),
      registry: raw.policy.registry.map((e) => ({
        address: getAddress(e.address),
        roles: e.roles.filter((r): r is RegistryRole => (REGISTRY_ROLES as readonly string[]).includes(r)),
        ...(e.label === undefined ? {} : { label: e.label }),
      })),
    },
    verifiedAt: raw.verifiedAt,
  };
}

/** Chain 4663 first; the rest are the other chains the Radar reads. */
export const CHAINS: readonly ChainConfig[] = [
  toChain(chain4663 as RawChain),
  toChain(chain1 as RawChain),
  toChain(chain8453 as RawChain),
  toChain(chain42161 as RawChain),
];

export const PRIMARY_CHAIN_ID = 4663;

export function getChain(chainId: number): ChainConfig | undefined {
  return CHAINS.find((c) => c.chainId === chainId);
}

interface RawEntry {
  address: string;
  codeSize?: number;
  source: string;
  verifiedAt: string;
}

export interface AddressBookEntry4663 {
  name: string;
  address: Address;
  codeSize: number | null;
  source: string;
  verifiedAt: string;
}

/** Canonical contracts on chain 4663 from `config/contracts/4663.json`, with source and date. */
export const CHAIN_4663_CONTRACTS: readonly AddressBookEntry4663[] = Object.entries(
  contracts4663.contracts as Record<string, RawEntry>,
).map(([name, e]) => ({
  name,
  address: getAddress(e.address),
  codeSize: e.codeSize ?? null,
  source: e.source,
  verifiedAt: e.verifiedAt,
}));

export function contract4663(name: string): Address {
  const entry = CHAIN_4663_CONTRACTS.find((c) => c.name === name);
  if (!entry) throw new Error(`unknown contract ${name}`);
  return entry.address;
}
