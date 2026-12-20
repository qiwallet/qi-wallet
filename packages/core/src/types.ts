import type { Address } from "viem";

export type { Address, Hex } from "viem";

export interface LabelledAddress {
  address: Address;
  label: string;
  source: string;
  verifiedAt: string;
}

export const REGISTRY_ROLES = ["contract", "spender", "operator", "vault", "stealth_registry", "stealth_announcer"] as const;
export type RegistryRole = (typeof REGISTRY_ROLES)[number];

/** One entry of the Verified Contracts Registry snapshot the firewall checks against. */
export interface RegistryEntry {
  address: Address;
  roles: RegistryRole[];
  label?: string;
}
