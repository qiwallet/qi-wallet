import { describe, expect, it } from "vitest";
import { accountAddress } from "../src/account";
import { KeyringError } from "../src/errors";
import { isPhrase, newPhrase, normalizePhrase, phraseKey, phraseQuantumRoot, secretIn } from "../src/phrase";
import { leanSeedFromRoot } from "@qi/pq-crypto";
import vectors from "../../pq-crypto/test/fixtures/leansphincs-vectors.json" with { type: "json" };
import { decodeSecrets, encodeSecrets, openSecrets, sealSecrets } from "../src/secrets";

// The public BIP-39 test phrase. Its first account on m/44'/60'/0'/0/0 is the address every
// common wallet shows for it.
const TEST_PHRASE = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const FAST = { scrypt: { N: 2 ** 10, r: 8, p: 1 } };

describe("recovery phrases", () => {
  it("derives the known first account of the test phrase", () => {
    expect(accountAddress(phraseKey(TEST_PHRASE))).toBe("0x9858EfFD232B4033E47d90003D41EC34EcaEda94");
  });

  it("gives a different account for each index", () => {
    const a = accountAddress(phraseKey(TEST_PHRASE, 0));
    const b = accountAddress(phraseKey(TEST_PHRASE, 1));
    expect(a).not.toBe(b);
    expect(b).toBe("0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0");
  });

  it("accepts messy spacing and capitals", () => {
    expect(isPhrase(`  ${TEST_PHRASE.toUpperCase().replace(/ /g, "   ")}\n`)).toBe(true);
    expect(normalizePhrase(" Abandon  ABOUT ")).toBe("abandon about");
  });

  it("refuses a bad checksum, a word off the list and a wrong length", () => {
    expect(isPhrase(TEST_PHRASE.replace(/about$/, "abandon"))).toBe(false);
    expect(isPhrase(TEST_PHRASE.replace(/about$/, "qiwallet"))).toBe(false);
    expect(isPhrase("abandon abandon about")).toBe(false);
    expect(() => phraseKey("abandon abandon about")).toThrow(KeyringError);
  });

  it("makes new valid 24-word phrases", () => {
    const a = newPhrase();
    expect(a.split(" ")).toHaveLength(24);
    expect(isPhrase(a)).toBe(true);
    expect(newPhrase()).not.toBe(a);
  });
});

describe("quantum key root", () => {
  const published = vectors.derivation.find((v) => v.passphrase === "")!;

  it("gives the published key seed of a 24-word phrase", () => {
    const root = phraseQuantumRoot(published.mnemonic)!;
    expect(root).toHaveLength(64);
    expect(Array.from(leanSeedFromRoot(root, 0, 0), (b) => b.toString(16).padStart(2, "0")).join("")).toBe(published.seed);
  });

  it("gives none for a shorter phrase and refuses an invalid one", () => {
    expect(phraseQuantumRoot(TEST_PHRASE)).toBeNull();
    expect(() => phraseQuantumRoot("abandon about")).toThrow(KeyringError);
  });
});

describe("secret detection for chat", () => {
  it("finds a phrase, numbered or not, even with a bad checksum", () => {
    expect(secretIn(`my words: ${TEST_PHRASE}`)).toBe("phrase");
    expect(secretIn(TEST_PHRASE.split(" ").map((w, i) => `${i + 1}. ${w}`).join("\n"))).toBe("phrase");
    expect(secretIn(TEST_PHRASE.replace(/about$/, "abandon"))).toBe("phrase");
  });

  it("finds a bare 64-hex key but not a 0x hash, an address or calldata", () => {
    expect(secretIn(`key ${"ab".repeat(32)}`)).toBe("key");
    expect(secretIn(`tx 0x${"ab".repeat(32)}`)).toBeNull();
    expect(secretIn("0x9858EfFD232B4033E47d90003D41EC34EcaEda94")).toBeNull();
    expect(secretIn(`0xa9059cbb${"00".repeat(64)}`)).toBeNull();
    expect(secretIn("cd".repeat(64))).toBeNull();
  });

  it("leaves ordinary questions alone", () => {
    expect(secretIn("Is this token safe to buy, and what does the approval do for my wallet?")).toBeNull();
  });
});

describe("backup version 3", () => {
  const secrets = { accountKey: phraseKey(TEST_PHRASE, 2), mnemonic: TEST_PHRASE, accountIndex: 2, quantumSeed: "cd".repeat(32), createdAt: "2026-12-11T00:00:00.000Z" };

  it("round trips the phrase and derives the key on read", () => {
    const body = encodeSecrets(secrets);
    expect(JSON.parse(body)).toMatchObject({ v: 3, mnemonic: TEST_PHRASE, accountIndex: 2 });
    expect(body).not.toContain(secrets.accountKey.slice(2));
    expect(decodeSecrets(body)).toEqual(secrets);
  });

  it("refuses a key that does not belong to the phrase", () => {
    expect(() => encodeSecrets({ ...secrets, accountKey: phraseKey(TEST_PHRASE, 0) })).toThrow(KeyringError);
  });

  it("refuses a body with a broken phrase or index", () => {
    expect(() => decodeSecrets(JSON.stringify({ v: 3, kind: "qi-wallet-backup", mnemonic: "abandon about", accountIndex: 0, quantumSeed: null }))).toThrow(KeyringError);
    expect(() => decodeSecrets(JSON.stringify({ v: 3, kind: "qi-wallet-backup", mnemonic: TEST_PHRASE, accountIndex: -1, quantumSeed: null }))).toThrow(KeyringError);
  });

  it("seals and opens with the password", async () => {
    const env = await sealSecrets(secrets, "correct horse battery", FAST);
    expect(await openSecrets(env, "correct horse battery")).toEqual(secrets);
  });
});
