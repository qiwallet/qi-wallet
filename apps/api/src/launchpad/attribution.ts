import type { Hex } from "viem";

/**
 * Appended to the router calldata of every swap this API builds, so the volume campaign can tell
 * its own trades apart on chain: eight bytes of the product tag in ASCII, then a version byte.
 * The router reads its arguments by offset and ignores trailing bytes; eth_simulateV1 on chain 4663
 * on 2026-12-09 showed a buy and a sell carrying the suffix succeed at minOut equal to the quote
 * and revert one unit higher. A fixed literal on purpose: a product rename must not change it, or
 * earlier trades would stop verifying.
 */
export const ATTRIBUTION_SUFFIX: Hex = "0x514957414c4c455401";

const SUFFIX_HEX = ATTRIBUTION_SUFFIX.slice(2);

export function withAttribution(data: Hex): Hex {
  return `${data}${SUFFIX_HEX}` as Hex;
}

/** True when transaction input ends with the suffix and still carries a function selector before it. */
export function hasAttribution(input: Hex): boolean {
  const hex = input.toLowerCase();
  return hex.length >= 2 + 8 + SUFFIX_HEX.length && hex.length % 2 === 0 && hex.endsWith(SUFFIX_HEX);
}
