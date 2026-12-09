import { describe, expect, it } from "vitest";
import { bytesToHex, keccak256 } from "viem";
import {
  ALGORITHM_IDS,
  BackupError,
  decryptBackup,
  encryptBackup,
  fingerprint,
  fromBase64Url,
  generateKeypair,
  ML_DSA_SIZES,
  PQ_COMMITMENT_DOMAIN_TAG,
  pqCommitment,
  sign,
  toBase64Url,
  verify,
  xwingDecapsulate,
  xwingEncapsulate,
  xwingKeygen,
  XWING_SIZES,
  type BackupEnvelope,
} from "../src";

// Regression vectors recorded with @noble/post-quantum 0.7.1 on 2026-12-08. They pin this
// library version's deterministic output; they are not external NIST vectors.
const SEED = new Uint8Array(32).map((_, i) => i);
const MESSAGE = new TextEncoder().encode("known answer message");
const VECTORS = {
  ML_DSA_44: {
    publicKey: "0xb86c0f5c7803e977de28b6db524d855f4516c34fdafa7e75cb56d9462ffa2f28",
    secretKey: "0x332f563a9f136facb4eedfebad60fe024148e499d8c6d1aebaa8c819022ae10d",
    signature: "0x2f1295e770e50a5b508b1fe910b5fb652a765e38f1730fab85c7deccf6d06d06",
    commitment: "0x35fd6df237c40f4df516aa63bf2175639cf82e7401d192a6fbad429763d81113",
  },
  ML_DSA_65: {
    publicKey: "0x837ee9749c5976bf15efe169c04e7e8933966eac97dfbe95a89c125095cf27c9",
    secretKey: "0x9a6feb9cb22996cead7892b1bf45c9cdc4a9a1a94750ccc22c3fc6b061340259",
    signature: "0xad3250e0aa5eb4cf824932f141c901eaecd3fefcd878f65db9226867223cbefd",
    commitment: "0x4e67ded5fc255e373870c08f2997abae950b26ea7bbf54d7edd896a0d84a5b40",
  },
} as const;

describe("ML-DSA", () => {
  for (const alg of ["ML_DSA_44", "ML_DSA_65"] as const) {
    it(`${alg}: deterministic keygen and signing match the recorded vectors`, () => {
      const kp = generateKeypair(alg, SEED);
      expect(kp.alg).toBe(alg);
      expect(kp.publicKey.length).toBe(ML_DSA_SIZES[alg].publicKey);
      expect(kp.secretKey.length).toBe(ML_DSA_SIZES[alg].secretKey);
      expect(keccak256(kp.publicKey)).toBe(VECTORS[alg].publicKey);
      expect(keccak256(kp.secretKey)).toBe(VECTORS[alg].secretKey);
      const sig = sign(alg, MESSAGE, kp.secretKey, { randomized: false });
      expect(sig.length).toBe(ML_DSA_SIZES[alg].signature);
      expect(keccak256(sig)).toBe(VECTORS[alg].signature);
      expect(verify(alg, sig, MESSAGE, kp.publicKey)).toBe(true);
    });

    it(`${alg}: rejects tampering, the wrong key, the wrong context and malformed input`, () => {
      const kp = generateKeypair(alg, SEED);
      const other = generateKeypair(alg);
      const context = new TextEncoder().encode("ctx");
      const sig = sign(alg, MESSAGE, kp.secretKey, { context });
      expect(verify(alg, sig, MESSAGE, kp.publicKey, { context })).toBe(true);
      expect(verify(alg, sig, MESSAGE, kp.publicKey)).toBe(false);
      expect(verify(alg, sig, MESSAGE, other.publicKey, { context })).toBe(false);
      const flipped = new Uint8Array(sig);
      flipped[10] = flipped[10]! ^ 1;
      expect(verify(alg, flipped, MESSAGE, kp.publicKey, { context })).toBe(false);
      expect(verify(alg, sig.slice(1), MESSAGE, kp.publicKey, { context })).toBe(false);
    });
  }

  it("randomized signatures differ but both verify", () => {
    const kp = generateKeypair("ML_DSA_44", SEED);
    const a = sign("ML_DSA_44", MESSAGE, kp.secretKey);
    const b = sign("ML_DSA_44", MESSAGE, kp.secretKey);
    expect(bytesToHex(a)).not.toBe(bytesToHex(b));
    expect(verify("ML_DSA_44", a, MESSAGE, kp.publicKey) && verify("ML_DSA_44", b, MESSAGE, kp.publicKey)).toBe(true);
  });

  it("refuses a seed of the wrong length", () => {
    expect(() => generateKeypair("ML_DSA_44", new Uint8Array(31))).toThrow();
  });
});

describe("PQ commitment", () => {
  it("uses the documented domain tag and algorithm ids", () => {
    expect(PQ_COMMITMENT_DOMAIN_TAG).toBe("0x5e1fe6e25ccfa9816d928bda5df9e5ba539cc717874599d71bfa4d7be8090a6b");
    expect(ALGORITHM_IDS).toEqual({ P256_PASSKEY: 1, SECP256K1: 2, ML_DSA_44: 3, ML_DSA_65: 4, SLH_DSA_128S: 5 });
  });

  it("matches the recorded vectors and binds the algorithm", () => {
    for (const alg of ["ML_DSA_44", "ML_DSA_65"] as const) {
      const kp = generateKeypair(alg, SEED);
      expect(pqCommitment(alg, kp.publicKey)).toBe(VECTORS[alg].commitment);
    }
    const kp44 = generateKeypair("ML_DSA_44", SEED);
    expect(() => pqCommitment("ML_DSA_65", kp44.publicKey)).toThrow();
  });

  it("prints a short grouped fingerprint", () => {
    const kp = generateKeypair("ML_DSA_44", SEED);
    expect(fingerprint(kp.publicKey)).toBe(VECTORS.ML_DSA_44.publicKey.slice(2, 18).match(/.{4}/g)!.join(" "));
    expect(fingerprint(kp.publicKey)).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
  });
});

describe("X-Wing", () => {
  it("round-trips with recorded deterministic output", () => {
    const kp = xwingKeygen(new Uint8Array(32).map((_, i) => 255 - i));
    expect(kp.publicKey.length).toBe(XWING_SIZES.publicKey);
    expect(kp.secretKey.length).toBe(XWING_SIZES.secretKey);
    expect(keccak256(kp.publicKey)).toBe("0x17dcd420b48773f79790d67daa3009a9603e887ac5400988467ff6451f66654e");
    const enc = xwingEncapsulate(kp.publicKey, new Uint8Array(64).map((_, i) => (i * 7) & 255));
    expect(enc.cipherText.length).toBe(XWING_SIZES.cipherText);
    expect(keccak256(enc.cipherText)).toBe("0x34a9428db71dcfc8cd629a7b59c6956f2bc03674ab31715b22de8c220c8d549c");
    expect(bytesToHex(enc.sharedSecret)).toBe("0x65b4177576790bc79eaa8b0d9f99d703044a85c21b9804df54218a0dc372e6fc");
    expect(bytesToHex(xwingDecapsulate(enc.cipherText, kp.secretKey))).toBe(bytesToHex(enc.sharedSecret));
  });

  it("gives a different secret to the wrong key", () => {
    const a = xwingKeygen();
    const b = xwingKeygen();
    const enc = xwingEncapsulate(a.publicKey);
    expect(bytesToHex(xwingDecapsulate(enc.cipherText, b.secretKey))).not.toBe(bytesToHex(enc.sharedSecret));
  });
});

describe("encrypted backup", () => {
  const fast = { scrypt: { N: 2 ** 10, r: 8, p: 1 } };

  it("round-trips bytes and text with scrypt and PBKDF2", async () => {
    const secret = generateKeypair("ML_DSA_44", SEED).secretKey;
    const env = await encryptBackup(secret, "correct horse battery staple", fast);
    expect(env).toMatchObject({ v: 1, kdf: "scrypt", kdfParams: { N: 1024, r: 8, p: 1 }, cipher: "aes-256-gcm" });
    expect(fromBase64Url(env.salt).length).toBe(16);
    expect(fromBase64Url(env.iv).length).toBe(12);
    const back = await decryptBackup(JSON.parse(JSON.stringify(env)) as BackupEnvelope, "correct horse battery staple");
    expect(bytesToHex(back)).toBe(bytesToHex(secret));

    const text = await encryptBackup("seedless note", "pw", { kdf: "pbkdf2-sha256", pbkdf2Iterations: 1000 });
    expect(new TextDecoder().decode(await decryptBackup(text, "pw"))).toBe("seedless note");
  });

  it("uses a fresh salt and iv every time", async () => {
    const a = await encryptBackup("x", "pw", fast);
    const b = await encryptBackup("x", "pw", fast);
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
  });

  it("fails on a wrong password and on any tampering", async () => {
    const env = await encryptBackup("payload", "pw", fast);
    await expect(decryptBackup(env, "wrong")).rejects.toBeInstanceOf(BackupError);
    const ct = fromBase64Url(env.ct);
    ct[0] = ct[0]! ^ 1;
    await expect(decryptBackup({ ...env, ct: toBase64Url(ct) }, "pw")).rejects.toBeInstanceOf(BackupError);
    await expect(decryptBackup({ ...env, kdfParams: { N: 2048, r: 8, p: 1 } }, "pw")).rejects.toBeInstanceOf(BackupError);
    await expect(decryptBackup({ ...env, v: 2 } as unknown as BackupEnvelope, "pw")).rejects.toBeInstanceOf(BackupError);
  });

  it("refuses KDF parameters that would stall the device", async () => {
    const env = await encryptBackup("payload", "pw", fast);
    await expect(decryptBackup({ ...env, kdfParams: { N: 2 ** 24, r: 8, p: 1 } }, "pw")).rejects.toBeInstanceOf(BackupError);
    await expect(encryptBackup("x", "", fast)).rejects.toBeInstanceOf(BackupError);
  });

  it("encodes base64url without padding and round-trips every length", () => {
    for (let n = 0; n < 40; n += 1) {
      const bytes = new Uint8Array(n).map((_, i) => (i * 37 + n) & 255);
      const enc = toBase64Url(bytes);
      expect(enc).not.toContain("=");
      expect(bytesToHex(fromBase64Url(enc))).toBe(bytesToHex(bytes));
    }
    expect(toBase64Url(new Uint8Array([0xfb, 0xff]))).toBe("-_8");
  });
});
