import { useState, type MouseEvent, type ReactNode } from "react";
import { BRAND } from "@qi/core/brand";
import { shortAddr } from "../lib/format";
import { launchApp } from "../lib/launch";

const ADDRESS = BRAND.token.address;
const TRADE = `/app/token?address=${ADDRESS}`;

/** The official QIW contract: the address, a copy button and a way into Quantum Trade. */
export function QiwContract(): ReactNode {
  const [copied, setCopied] = useState<"" | "done" | "failed">("");
  // The landing mounts no toast area, so the outcome shows on the button itself.
  const copy = async (): Promise<void> => {
    let outcome: "done" | "failed" = "failed";
    try {
      await navigator.clipboard.writeText(ADDRESS);
      outcome = "done";
    } catch {
      outcome = "failed";
    }
    setCopied(outcome);
    window.setTimeout(() => setCopied(""), 1600);
  };
  const trade = (e: MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault();
    launchApp(e.currentTarget, TRADE);
  };
  return (
    <div className="qiw-ca" role="group" aria-label="Official QIW contract">
      <span className="qiw-ca-name">{BRAND.ticker}</span>
      <code className="qiw-ca-addr mono" title={ADDRESS}>
        <span className="full">{ADDRESS}</span>
        <span className="short">{shortAddr(ADDRESS)}</span>
      </code>
      <button type="button" onClick={() => void copy()} aria-live="polite">{copied === "done" ? "Copied" : copied === "failed" ? "Failed" : "Copy"}</button>
      <a href={TRADE} onClick={trade}>Trade</a>
    </div>
  );
}
