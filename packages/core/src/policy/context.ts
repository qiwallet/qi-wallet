import { getAddress, isAddress, type Address } from "viem";
import { getChain } from "../chains";
import type { RegistryEntry, RegistryRole } from "../types";
import type { AddressBookInput, BookEntry, FirewallContext, PolicyContext } from "./types";

/** Address book entries become usable for transfers this long after they were added. */
export const MATURITY_SECONDS = 24 * 60 * 60;

export const DEFAULT_NORMAL_LIMIT_WEI = 10n ** 16n;

function toAddress(value: string | undefined): Address | null {
  return value !== undefined && isAddress(value, { strict: false }) ? getAddress(value) : null;
}

function toSeconds(addedAt: number | string): number | null {
  if (typeof addedAt === "number") {
    if (!Number.isFinite(addedAt) || addedAt < 0) return null;
    return addedAt > 1e12 ? Math.floor(addedAt / 1000) : Math.floor(addedAt);
  }
  if (/^[0-9]+$/.test(addedAt)) return toSeconds(Number(addedAt));
  const ms = Date.parse(addedAt);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

function toBook(entries: readonly AddressBookInput[]): BookEntry[] {
  const book: BookEntry[] = [];
  for (const e of entries) {
    const address = toAddress(e.address);
    const addedAt = toSeconds(e.addedAt);
    if (!address || addedAt === null) continue;
    book.push({ address, addedAt, kind: e.kind ?? "recipient", label: e.label ?? null });
  }
  return book;
}

function parseOrigin(origin: string | undefined): { host: string | null; port: string | null } {
  if (!origin) return { host: null, port: null };
  const raw = /^[a-z][a-z0-9+.-]*:\/\//i.test(origin) ? origin : `https://${origin}`;
  try {
    const url = new URL(raw);
    return { host: url.hostname.toLowerCase() || null, port: url.port || null };
  } catch {
    return { host: null, port: null };
  }
}

export function buildContext(input: FirewallContext): PolicyContext {
  const chain = getChain(input.chainId);
  const origin = parseOrigin(input.origin);
  let limit = DEFAULT_NORMAL_LIMIT_WEI;
  if (input.normalLimitWei !== undefined && /^[0-9]+$/.test(input.normalLimitWei)) limit = BigInt(input.normalLimitWei);
  return {
    chainId: input.chainId,
    from: toAddress(input.from),
    originHost: origin.host,
    originPort: origin.port,
    mode: input.mode === "normal" ? "normal" : "strict",
    now: input.now ?? Math.floor(Date.now() / 1000),
    book: toBook(input.addressBook ?? []),
    seen: (input.seen ?? []).flatMap((a) => { const x = toAddress(a); return x ? [x] : []; }),
    registry: (input.registry ?? chain?.policy.registry ?? []).map((r) => ({ ...r, address: getAddress(r.address) })),
    safeSwap: (input.safeSwap ?? chain?.policy.safeSwap ?? []).flatMap((a) => (isAddress(a, { strict: false }) ? [getAddress(a)] : [])),
    knownDelegates: input.knownDelegates ?? chain?.knownDelegates ?? [],
    normalLimitWei: limit,
  };
}

export function isMature(ctx: PolicyContext, entry: BookEntry): boolean {
  return ctx.now >= entry.addedAt + MATURITY_SECONDS;
}

export function bookEntry(ctx: PolicyContext, address: Address): BookEntry | undefined {
  return ctx.book.find((e) => e.address === address);
}

export function registryEntry(ctx: PolicyContext, address: Address, roles: readonly RegistryRole[]): RegistryEntry | undefined {
  return ctx.registry.find((e) => e.address === address && e.roles.some((r) => roles.includes(r)));
}

export function isSafeSwap(ctx: PolicyContext, address: Address): boolean {
  return ctx.safeSwap.includes(address);
}
