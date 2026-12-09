import { describe, expect, it } from "vitest";
import { checkDomain, decodePunycodeLabel, editDistance, findLookAlike, isLookAlike, withoutZeroValueTransfers } from "../src";
import { FRIEND, FRIEND_LOOKALIKE, SPENDER } from "./fixtures";

describe("poisoning", () => {
  it("detects addresses that share both ends but differ", () => {
    expect(isLookAlike(FRIEND_LOOKALIKE, FRIEND)).toBe(true);
    expect(isLookAlike(FRIEND, FRIEND)).toBe(false);
    expect(isLookAlike(SPENDER, FRIEND)).toBe(false);
    expect(isLookAlike(FRIEND_LOOKALIKE, FRIEND, 7)).toBe(false);
  });

  it("reports the matched lengths", () => {
    expect(findLookAlike(FRIEND_LOOKALIKE.toLowerCase(), [SPENDER, FRIEND])).toEqual({
      candidate: FRIEND_LOOKALIKE.toLowerCase(),
      target: FRIEND,
      prefix: 6,
      suffix: 6,
    });
    expect(findLookAlike("0xnot", [FRIEND])).toBeNull();
  });

  it("filters zero-value transfers from history", () => {
    const rows = [{ value: 0n, id: 1 }, { value: "5", id: 2 }, { value: "0", id: 3 }];
    expect(withoutZeroValueTransfers(rows).map((r) => r.id)).toEqual([2]);
  });
});

describe("domain", () => {
  const known = ["example.org", "wallet-app.io"];

  it("matches exact domains and subdomains", () => {
    expect(checkDomain("https://example.org/path", known)).toMatchObject({ status: "match", kind: "exact" });
    expect(checkDomain("app.example.org", known)).toMatchObject({ status: "match", kind: "subdomain", target: "example.org" });
  });

  it("flags homoglyph domains, including punycode", () => {
    expect(checkDomain("https://еxample.org", known)).toMatchObject({ status: "lookalike", kind: "homoglyph" });
    expect(decodePunycodeLabel("xample-2of")).toBe("еxample");
    expect(checkDomain("xn--xample-2of.org", known)).toMatchObject({ status: "lookalike", kind: "homoglyph" });
    expect(checkDomain("examp1e.org", known)).toMatchObject({ status: "lookalike", kind: "homoglyph" });
  });

  it("flags typos, combos and suffix swaps", () => {
    expect(checkDomain("exmaple.org", known)).toMatchObject({ status: "lookalike", kind: "typo" });
    expect(checkDomain("example-claim.org", known)).toMatchObject({ status: "lookalike", kind: "combo" });
    expect(checkDomain("example.org.evil.net", known)).toMatchObject({ status: "lookalike", kind: "combo" });
    expect(checkDomain("example.com", known)).toMatchObject({ status: "lookalike", kind: "tld_swap" });
    expect(checkDomain("wallet-app.co.id", known)).toMatchObject({ status: "lookalike", kind: "tld_swap" });
  });

  it("leaves unrelated domains unknown and rejects junk", () => {
    expect(checkDomain("unrelated.net", known)).toMatchObject({ status: "unknown" });
    expect(checkDomain("", known).status).toBe("invalid");
  });

  it("counts an adjacent swap as one edit", () => {
    expect(editDistance("example", "exmaple")).toBe(1);
    expect(editDistance("abc", "abc")).toBe(0);
    expect(editDistance("kitten", "sitting")).toBe(3);
  });
});
