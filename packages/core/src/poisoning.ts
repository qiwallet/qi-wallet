import type { Address } from "viem";

export interface LookAlikeMatch {
  candidate: Address;
  target: Address;
  prefix: number;
  suffix: number;
}

const HEX40 = /^0x[0-9a-fA-F]{40}$/;

function body(address: string): string {
  return address.slice(2).toLowerCase();
}

function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n += 1;
  return n;
}

function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n += 1;
  return n;
}

/**
 * True when the two addresses differ but share their leading and trailing hex characters, the
 * pattern wallets truncate to ("0x1234...abcd") and that poisoning attacks grind for.
 * `minChars` applies to both ends; 4 is the shortest pattern the policy refuses.
 */
export function isLookAlike(candidate: string, target: string, minChars = 4): boolean {
  if (!HEX40.test(candidate) || !HEX40.test(target)) return false;
  const a = body(candidate);
  const b = body(target);
  if (a === b) return false;
  return commonPrefix(a, b) >= minChars && commonSuffix(a, b) >= minChars;
}

/** The first entry in `targets` that `candidate` imitates, or null. */
export function findLookAlike(candidate: string, targets: readonly string[], minChars = 4): LookAlikeMatch | null {
  if (!HEX40.test(candidate)) return null;
  const a = body(candidate);
  for (const target of targets) {
    if (!HEX40.test(target)) continue;
    const b = body(target);
    if (a === b) continue;
    const prefix = commonPrefix(a, b);
    const suffix = commonSuffix(a, b);
    if (prefix >= minChars && suffix >= minChars) {
      return { candidate: candidate as Address, target: target as Address, prefix, suffix };
    }
  }
  return null;
}

export interface TransferLike {
  value: bigint | string;
}

export function isZeroValueTransfer(transfer: TransferLike): boolean {
  return BigInt(transfer.value) === 0n;
}

/** History filter: zero-value transfers are the usual poisoning carrier and carry no information. */
export function withoutZeroValueTransfers<T extends TransferLike>(transfers: readonly T[]): T[] {
  return transfers.filter((t) => !isZeroValueTransfer(t));
}
