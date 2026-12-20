import { describe, expect, it } from "vitest";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { hexToBytes as unhex, toHex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { parseStealthMeta, stealthKeys, stealthOffset, stealthOffsetBase, stealthOwns, stealthPay, stealthSecret, stealthSeed, stealthSpendingKey, stealthViewTag } from "../src";
import one from "./fixtures/erc8441-section-1.json" with { type: "json" };
import acvp from "./fixtures/erc8441-acvp-dk.json" with { type: "json" };
import two from "./fixtures/erc8441-section-2.json" with { type: "json" };

// The official vectors of ERC-8441, copied unchanged from the standard's repository (CC0).
const v1 = one.vectors;
const v2 = two.vectors;
const b = (h: string): Uint8Array => unhex(`0x${h}`);
const h = (x: Uint8Array): string => toHex(x).slice(2);
const n = (x: string): bigint => BigInt(`0x${x}`);

const keysFrom = (dk: string, g: { ek: string; viewing_ec: string; viewing_pk_ec: string; spending_pk: string }) => ({
  viewingKey: b(g.viewing_ec), viewingPub: b(g.viewing_pk_ec), spendingPub: b(g.spending_pk), kemPub: b(g.ek), kemKey: b(dk),
});

describe("ERC-8441 vectors", () => {
  it("section 1: offset, range check and view tag", () => {
    const ss = b(v1["V1-01"].given.ss);
    expect(h(stealthOffsetBase(ss))).toBe(v1["V1-01"].expect.base);
    expect(stealthOffset(stealthOffsetBase(ss))).toBe(n(v1["V1-02"].expect.offset_big_endian));
    expect(stealthOffset(b(v1["V1-03"].given.base))).toBeNull();
    expect(stealthOffset(b(v1["V1-04"].given.base))).toBeNull();
    expect(stealthOffset(b(v1["V1-05"].given.base))).toBe(n(v1["V1-05"].expect.offset));
    expect(stealthViewTag(ss)).toBe(Number.parseInt(v1["V1-07"].expect.view_tag, 16));
  });

  it("keys: lengths, range, independence and the exact outputs (V3-01, 02, 02a, 09, 10)", () => {
    const seeds = v2["V3-01"].given.seeds;
    expect(() => stealthKeys(b(seeds["128"]))).not.toThrow();
    for (const bad of [seeds["96"], seeds["127"]]) expect(() => stealthKeys(b(bad))).toThrow();
    const { spending_seed, delegated_objects_by_component } = v2["V3-02"].given;
    for (const d of Object.values(delegated_objects_by_component)) expect(() => stealthKeys(b(spending_seed + d))).toThrow();
    expect(() => stealthKeys(b(v2["V3-02a"].given.spending_seed + v2["V3-02a"].given.delegated))).not.toThrow();
    const keys = stealthKeys(b(v2["V3-09"].given.keygen_seed));
    const want = v2["V3-09"].expect;
    expect([h(keys.meta), h(keys.spendingPub), h(keys.viewingPub), h(keys.spendingKey)]).toEqual([want.meta_address, want.spending_pk, want.viewing_pk_ec, want.master]);
    const range = v2["V3-10"].given.seeds;
    for (const bad of [range.spending_seed_0, range.spending_seed_n, range.viewing_ec_seed_0]) expect(() => stealthKeys(b(bad))).toThrow();
    expect(() => stealthKeys(b(range.spending_seed_n_minus_1))).not.toThrow();
  });

  it("meta-address: length, encodings, points and the ML-KEM key check (V3-03, 11, 12, 19)", () => {
    const lengths = v2["V3-11"].given.meta_addresses;
    for (const bad of [v2["V3-03"].given.meta_address, lengths["1249"], lengths["1251"], v2["V3-12"].given.meta_address_nonpoint]) expect(() => parseStealthMeta(b(bad))).toThrow();
    for (const good of [lengths["1250"], v2["V3-12"].given.meta_address_valid]) expect(() => parseStealthMeta(b(good))).not.toThrow();
    expect(() => stealthPay(b(v2["V3-19"].given.meta_address_invalid_ek))).toThrow();
    expect(() => stealthPay(b(v2["V3-19"].given.meta_address_valid_ek))).not.toThrow();
  });

  it("combiner: exact input order, with every field bound in (V3-04 to 08)", () => {
    const p = v2["V3-06"].given.parts;
    const ss = (o: Partial<typeof p> = {}): string => {
      const x = { ...p, ...o };
      return h(stealthSecret(b(x.ss_ec), b(x.ss_pq), b(x.epk), b(x.ct), b(x.viewing_pk_ec), b(x.ek)));
    };
    expect(p.ss_ec).toBe(v2["V3-04"].expect.ss_ec);
    expect(ss()).toBe(v2["V3-06"].expect.ss);
    expect(ss()).toBe(v2["V3-05"].expect.ss);
    expect(ss({ ct: v2["V3-06a"].given.ct_b })).toBe(v2["V3-06a"].expect.ss_b);
    expect(ss({ viewing_pk_ec: v2["V3-06b"].given.viewing_pk_ec_b })).toBe(v2["V3-06b"].expect.ss_b);
    expect(ss({ epk: v2["V3-07"].given.epk_parity_flipped })).toBe(v2["V3-07"].expect.ss_b);
    const enc = ml_kem768.encapsulate(b(p.ek), b(v2["V3-06"].given.m));
    expect([h(enc.cipherText), h(enc.sharedSecret)]).toEqual([p.ct, p.ss_pq]);
    expect(p.epk + p.ct).toBe(v2["V3-08"].expect.ephemeralPubKey);
    expect(stealthViewTag(b(ss()))).toBe(Number.parseInt(v2["V3-08"].expect.metadata, 16));
  });

  it("scan: the address decides, and malformed announcements are skipped (V3-13 to 18)", () => {
    const g14 = v2["V3-14"].given;
    const a14 = { address: `0x${g14.announcement.stealthAddress}`, ephemeralPubKey: b(g14.announcement.ephemeralPubKey) };
    expect(stealthOwns(keysFrom(acvp["V3-14"], g14), { ...a14, viewTag: Number.parseInt(g14.announcement.metadata, 16) })).toBe(false);
    expect(stealthOwns(keysFrom(acvp["V3-14"], g14), { ...a14, viewTag: Number.parseInt(v2["V3-14"].expect.derived_view_tag, 16) })).toBe(true);

    const g17 = v2["V3-17"].given;
    const a17 = { ephemeralPubKey: b(g17.announcement.ephemeralPubKey), viewTag: Number.parseInt(g17.announcement.metadata, 16) };
    expect(stealthOwns(keysFrom(acvp["V3-17"], g17), { ...a17, address: `0x${g17.stealthAddress_honest}` })).toBe(true);
    expect(stealthOwns(keysFrom(acvp["V3-17"], g17), { ...a17, address: `0x${g17.stealthAddress_lie}` })).toBe(false);

    const keys = stealthKeys(b(v2["V3-09"].given.keygen_seed));
    const address = `0x${v2["V3-13"].expect.address}`;
    const bad = [...Object.entries(v2["V3-15"].given.ephemeralPubKeys).filter(([k]) => k !== "1121").map(([, x]) => x), ...Object.values(v2["V3-18"].given.ephemeralPubKeys)];
    for (const x of bad) expect(stealthOwns(keys, { address, ephemeralPubKey: b(x), viewTag: 2 })).toBe(false);
  });

  it("spend: the one-time key belongs to the announced address (V3-16)", () => {
    const { H_ss, stealth_sk, address } = v2["V3-16"].expect;
    expect(stealthOffset(stealthOffsetBase(b(v2["V3-16"].given.ss)))).toBe(n(H_ss));
    expect(privateKeyToAddress(`0x${stealth_sk}`).toLowerCase()).toBe(`0x${address}`);
  });
});

describe("Quantum Stealth keys", () => {
  const A = "0x00000000000000000000000000000000000000A1";
  const B = "0x00000000000000000000000000000000000000b2";
  const secret = new Uint8Array(64).fill(7);

  it("pays, finds and spends, and nobody else can", () => {
    const mine = stealthKeys(stealthSeed(secret, A));
    const theirs = stealthKeys(stealthSeed(secret, B));
    const first = stealthPay(mine.meta);
    const second = stealthPay(mine.meta);
    expect(first.address).not.toBe(second.address);
    expect(stealthOwns(mine, first)).toBe(true);
    expect(stealthOwns(mine, { ...first, address: first.address.toLowerCase() })).toBe(true);
    expect(stealthOwns(theirs, first)).toBe(false);
    expect(privateKeyToAddress(toHex(stealthSpendingKey(mine, first.address, first.ephemeralPubKey)))).toBe(first.address);
    expect(() => stealthSpendingKey(theirs, first.address, first.ephemeralPubKey)).toThrow();
    expect(() => stealthSpendingKey(mine, second.address, first.ephemeralPubKey)).toThrow();
  });

  it("comes back from the same secret, apart for each wallet address", () => {
    expect(stealthSeed(secret, A)).toEqual(stealthSeed(secret, A.toLowerCase() as typeof A));
    expect(stealthSeed(secret, A)).not.toEqual(stealthSeed(secret, B));
    expect(stealthSeed(secret.slice(0, 32), A)).not.toEqual(stealthSeed(secret, A));
    expect(() => stealthSeed(new Uint8Array(16), A)).toThrow();
  });
});
