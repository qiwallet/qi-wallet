import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { toFunctionSelector, type Hex } from "viem";
import { delegatedTarget, hasDelegatecall, matchTemplate, minimalProxyTarget, pushedSelectors, wordToAddress } from "../src/bytecode";
import { ENGINE_CONFIG } from "../src/config";
import { DANGEROUS_SELECTORS, findDangerous } from "../src/selectors";

const fixture = (name: string): Hex => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim() as Hex;

describe("bytecode scanning", () => {
  it("reads PUSH4 selectors and ignores bytes inside other PUSH data", () => {
    const code = `0x6340c10f19${"7f"}${"63a9059cbb".padEnd(64, "0")}638456cb59` as Hex;
    const s = pushedSelectors(code);
    expect(s.has("0x40c10f19")).toBe(true);
    expect(s.has("0x8456cb59")).toBe(true);
    expect(s.has("0xa9059cbb")).toBe(false);
  });

  it("finds DELEGATECALL only as an opcode", () => {
    expect(hasDelegatecall("0x60f4600055")).toBe(false);
    expect(hasDelegatecall("0x600060006000600073000000000000000000000000000000000000000000f4")).toBe(true);
  });

  it("recognises minimal proxies and EIP-7702 designators", () => {
    const target = "bebebebebebebebebebebebebebebebebebebebe";
    expect(minimalProxyTarget(`0x363d3d373d3d3d363d73${target}5af43d82803e903d91602b57fd5bf3`)?.toLowerCase()).toBe(`0x${target}`);
    expect(minimalProxyTarget("0x6080")).toBeNull();
    expect(delegatedTarget(`0xef0100${target}`)?.toLowerCase()).toBe(`0x${target}`);
    expect(delegatedTarget(`0xef0100${target}00`)).toBeNull();
  });

  it("derives dangerous selectors from their signatures", () => {
    expect(DANGEROUS_SELECTORS.find((d) => d.signature === "mint(address,uint256)")?.selector).toBe("0x40c10f19");
    expect(DANGEROUS_SELECTORS.find((d) => d.signature === "pause()")?.selector).toBe("0x8456cb59");
    expect(findDangerous(new Set([toFunctionSelector("setBuyTax(uint256)")])).map((d) => d.category)).toEqual(["fee"]);
  });
});

describe("launch templates (real runtime code read on 2026-12-08)", () => {
  const byId = (id: string) => ENGINE_CONFIG.templates.find((t) => t.id === id)!;

  it("matches a venue_1 V2 token and exposes its immutables", () => {
    const code = fixture("venue1-v2-token.hex");
    const m = matchTemplate(code, byId("venue_1_v2_token"));
    expect(m.matched).toBe(true);
    expect(wordToAddress(m.immutables[1094]!).toLowerCase()).toBe("0x1f31b925f4c578a6e92a16d97a85a198698ea093");
    expect(m.immutables[379]).toBe(m.immutables[529]);
  });

  it("matches the companion curve and a venue_2 token", () => {
    expect(byId("venue_1_v2_token").companions.some((c) => matchTemplate(fixture("venue1-v2-curve.hex"), c).matched)).toBe(true);
    expect(matchTemplate(fixture("venue2-token.hex"), byId("venue_2_token")).matched).toBe(true);
  });

  it("rejects a single changed byte outside the immutables", () => {
    const code = fixture("venue1-v2-token.hex");
    const flipped = `${code.slice(0, 102)}${code[102] === "0" ? "1" : "0"}${code.slice(103)}` as Hex;
    expect(matchTemplate(flipped, byId("venue_1_v2_token")).matched).toBe(false);
  });

  it("accepts different immutable values but refuses a code of another length", () => {
    const code = fixture("venue1-v2-token.hex");
    const at = 2 + 1094 * 2 + 24;
    const otherCurve = `${code.slice(0, at)}${"ab".repeat(20)}${code.slice(at + 40)}` as Hex;
    expect(matchTemplate(otherCurve, byId("venue_1_v2_token")).matched).toBe(true);
    expect(matchTemplate(`${code}00` as Hex, byId("venue_1_v2_token")).matched).toBe(false);
  });

  it("does not let the venue_2 code pass the venue_1 template", () => {
    expect(matchTemplate(fixture("venue2-token.hex"), byId("venue_1_v2_token")).matched).toBe(false);
  });

  it("matches a venue_1 V3 instant-launch token (read 2026-12-09) with its creator twice", () => {
    const m = matchTemplate(fixture("venue1-v3-token.hex"), byId("venue_1_v3_token"));
    expect(m.matched).toBe(true);
    expect(wordToAddress(m.immutables[379]!).toLowerCase()).toBe("0xe6c1ec9fad11c198fc267bec968dbc5b9bd70f92");
    expect(m.immutables[379]).toBe(m.immutables[529]);
  });

  it("keeps the V2 and V3 templates apart although both codes are 3,248 bytes", () => {
    expect(matchTemplate(fixture("venue1-v3-token.hex"), byId("venue_1_v2_token")).matched).toBe(false);
    expect(matchTemplate(fixture("venue1-v2-token.hex"), byId("venue_1_v3_token")).matched).toBe(false);
  });

  it("matches a late V1 token and a direct V2 token (read 2026-12-09) to their own template only", () => {
    const late = fixture("venue1-v1-late-token.hex");
    const direct = fixture("venue1-v2-direct-token.hex");
    const matching = (code: Hex) => ENGINE_CONFIG.templates.filter((t) => matchTemplate(code, t).matched).map((t) => t.id);
    expect(matching(late)).toEqual(["venue_1_v1_late_token"]);
    expect(matching(direct)).toEqual(["venue_1_v2_direct_token"]);
    const m = matchTemplate(late, byId("venue_1_v1_late_token"));
    expect(m.immutables[573]).toBe(m.immutables[907]);
  });

  it("gives every template a complete proof", () => {
    for (const t of ENGINE_CONFIG.templates) {
      expect(t.creatorOffsets.every((o) => t.immutableOffsets.includes(o)), t.id).toBe(true);
      if (t.verify === "curve") expect(t.companions.length, t.id).toBeGreaterThan(0);
      if (t.verify === "pool") expect(t.pool, t.id).not.toBeNull();
    }
    expect(byId("venue_1_v2_token").companions).toHaveLength(3);
  });
});
