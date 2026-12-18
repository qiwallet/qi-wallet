import type { ReactNode } from "react";
import { BRAND } from "@qi/core/brand";
import { shortAddr } from "../lib/format";
import { navigate } from "../lib/router";
import { Icon } from "../native/icons";
import { Chip, TokenLogo } from "../native/ui";

const ADDRESS = BRAND.token.address;

/** Tickers are not unique on chain, so only the contract address decides. */
export const isOfficial = (address: string): boolean => address.toLowerCase() === ADDRESS.toLowerCase();

export const OfficialChip = (): ReactNode => <Chip tone="accent">Official</Chip>;

/** The QIW token, first on the Quantum Trade screen. */
export function OfficialToken(): ReactNode {
  return (
    <button className="check-row" onClick={() => navigate(`/app/token?address=${ADDRESS}`)}>
      <TokenLogo src="/brand/app-icon-192.png" symbol={BRAND.ticker} size={36} />
      <span><b>{BRAND.ticker}</b><small className="mono">{shortAddr(ADDRESS)}</small></span>
      <OfficialChip />
      {Icon.chevron}
    </button>
  );
}
