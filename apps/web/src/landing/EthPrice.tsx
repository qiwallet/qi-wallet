import type { ReactNode } from "react";
import { useEthPrice, usd } from "../lib/ethPrice";

/** Compact live pill for the nav bar. */
export function EthPrice(): ReactNode {
  const { price, move } = useEthPrice();
  return (
    <span className={`eth-price ${move ?? ""} ${price === null ? "loading" : ""}`} role="status" aria-label={price === null ? "ETH price loading" : `ETH price ${usd(price)}`}>
      <i className="eth-price-dot" aria-hidden="true" />
      <small className="mono">ETH</small>
      <b className="mono">{price === null ? <span className="eth-price-skel" aria-hidden="true" /> : usd(price)}</b>
    </span>
  );
}
