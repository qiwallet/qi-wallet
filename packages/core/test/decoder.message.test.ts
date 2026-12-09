import { describe, expect, it } from "vitest";
import { stringToHex } from "viem";
import { decodeAuthorization, decodePersonalSign, parseSiwe } from "../src/decoder";
import { ACCOUNT, SIMPLE_7702 } from "./fixtures";
import { SIWE_TEXT } from "./samples";

describe("decodePersonalSign", () => {
  it("passes readable text through as a message", () => {
    const r = decodePersonalSign("Welcome! Click to sign in. Nonce 81927");
    expect(r.intent).toEqual({ type: "message", text: "Welcome! Click to sign in. Nonce 81927" });
  });

  it("decodes hex-encoded UTF-8 text", () => {
    const r = decodePersonalSign(stringToHex("Halo, ini pesan biasa.\nBaris kedua."));
    expect(r.intent).toEqual({ type: "message", text: "Halo, ini pesan biasa.\nBaris kedua." });
  });

  it("treats a 32-byte hash as a blind signature", () => {
    const r = decodePersonalSign("0x4f3c2a1b9e8d7c6b5a49382716f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3");
    expect(r.intent).toEqual({ type: "blind_signature", bytes: 32 });
  });

  it("treats binary and control characters as blind", () => {
    expect(decodePersonalSign("0x00010203").intent.type).toBe("blind_signature");
    expect(decodePersonalSign("0xffff").intent.type).toBe("blind_signature");
    expect(decodePersonalSign("abc\u0000def").intent.type).toBe("blind_signature");
  });

  it("parses an EIP-4361 message", () => {
    const r = decodePersonalSign(stringToHex(SIWE_TEXT));
    expect(r.intent).toEqual({
      type: "siwe",
      domain: "app.example.org",
      address: ACCOUNT,
      uri: "https://app.example.org/login",
      chainId: 4663,
      statement: "Sign in to the example app.",
      expirationTime: "2026-12-09T10:00:00Z",
    });
    expect(r.siwe?.resources).toEqual(["https://app.example.org/terms"]);
    expect(r.siwe?.nonce).toBe("32891756");
  });

  it("parses the optional scheme and a message without a statement", () => {
    const text = ["https://app.example.org:8443 wants you to sign in with your Ethereum account:", ACCOUNT, "", "URI: https://app.example.org:8443", "Version: 1", "Chain ID: 1", "Nonce: abc12345", "Issued At: 2026-12-08T10:00:00Z"].join("\n");
    const siwe = parseSiwe(text);
    expect(siwe).toMatchObject({ scheme: "https", domain: "app.example.org:8443", statement: null, chainId: 1 });
  });

  it("marks a broken sign-in message instead of trusting it", () => {
    const r = decodePersonalSign("evil.example wants you to sign in with your Ethereum account:\nnot-an-address");
    expect(r.siweMalformed).toBe(true);
    expect(r.intent.type).toBe("message");
  });
});

describe("decodeAuthorization", () => {
  it("decodes a delegation and a revoke", () => {
    expect(decodeAuthorization({ address: SIMPLE_7702.toLowerCase(), chainId: 4663, nonce: 3 })).toEqual({
      type: "delegation_7702",
      delegate: SIMPLE_7702,
      chainId: 4663,
      nonce: "3",
      revoke: false,
    });
    expect(decodeAuthorization({ address: "0x0000000000000000000000000000000000000000", chainId: "0x0", nonce: "0" })).toMatchObject({ revoke: true, chainId: 0 });
  });

  it("rejects malformed tuples", () => {
    expect(decodeAuthorization(null).type).toBe("malformed");
    expect(decodeAuthorization({ address: "0x12", chainId: 1 }).type).toBe("malformed");
    expect(decodeAuthorization({ address: SIMPLE_7702, chainId: -1 }).type).toBe("malformed");
  });
});
