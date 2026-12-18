import { describe, expect, it } from "vitest";
import type { RadarChain, RadarResult } from "../src/lib/api";
import { radarScores, scoreWord } from "../src/app/parts";

const chain = (part: Partial<RadarChain> = {}): RadarChain => ({
  chainId: 4663,
  name: "chain 4663",
  ok: true,
  nonce: 0,
  publicKeyExposed: false,
  accountType: "eoa",
  delegate: null,
  approvals: { status: "ok", items: [] },
  poisoning: { status: "ok", suspects: [] },
  ...part,
});

const report = (scores: RadarResult["scores"], chains: RadarChain[]): RadarResult => ({ address: "0x", checkedAt: "", scores, chains, findings: [] });
const blind = chain({ approvals: { status: "unavailable", items: [] }, poisoning: { status: "unavailable", suspects: [] } });

describe("radar scores", () => {
  it("shows every score when every network was read", () => {
    expect(radarScores(report({ quantum: 25, drain: 0, approval: 0 }, [chain(), chain()]))).toEqual({ quantum: 25, drain: 0, approval: 0 });
  });

  it("never turns missing approval data into a low score", () => {
    const s = radarScores(report({ quantum: 25, drain: 0, approval: 0 }, [chain(), blind]));
    expect(s).toEqual({ quantum: 25, drain: null, approval: null });
    expect(scoreWord(s.approval)).toBe("Not read");
  });

  it("keeps a high score that rests on what was found", () => {
    expect(radarScores(report({ quantum: 100, drain: 100, approval: 50 }, [blind]))).toEqual({ quantum: 100, drain: 100, approval: 50 });
  });

  it("says nothing about an address no network answered for", () => {
    expect(radarScores(report({ quantum: 0, drain: 0, approval: 0 }, [chain({ ok: false })]))).toEqual({ quantum: null, drain: null, approval: null });
  });
});
