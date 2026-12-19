import { describe, expect, it } from "vitest";
import { ALL_CODES, CHAIN_4663_CONTRACTS, CHAINS, contract4663, getChain } from "../src";

describe("codes", () => {
  it("are unique snake_case strings", () => {
    expect(new Set(ALL_CODES).size).toBe(ALL_CODES.length);
    for (const code of ALL_CODES) expect(code).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/);
  });
});

describe("chains", () => {
  it("lists chain 4663 first, then the other Radar chains", () => {
    expect(CHAINS.map((c) => c.chainId)).toEqual([4663, 1, 8453, 42161]);
  });

  it("carries a source and date for every known delegate and spender", () => {
    for (const chain of CHAINS) {
      for (const entry of [...chain.knownDelegates, ...chain.knownSpenders]) {
        expect(entry.source.length).toBeGreaterThan(0);
        expect(entry.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    }
  });

  it("exposes the chain 4663 address book with verification metadata", () => {
    expect(contract4663("permit2")).toBe("0x000000000022D473030F116dDEE9F6B43aC78BA3");
    expect(CHAIN_4663_CONTRACTS.every((c) => /^2026-\d\d-\d\d$/.test(c.verifiedAt) && c.source !== "")).toBe(true);
    expect(contract4663("quantumVault")).toBe("0x9192B9Eb5336DD8FEeb965a083e7DF2aFd76dfd6");
    expect(getChain(4663)?.policy.safeSwap).toEqual([]);
    expect(() => contract4663("nope")).toThrow();
  });
});
