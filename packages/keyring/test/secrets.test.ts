import { encryptBackup } from "@qi/pq-crypto";
import { describe, expect, it } from "vitest";
import { accountAddress, isAccountKey, newAccountKey, signerFor } from "../src/account";
import { KeyringError } from "../src/errors";
import { decodeSecrets, encodeSecrets, openSecrets, parseBackupFile, sealSecrets, type WalletSecrets } from "../src/secrets";

// Cheap scrypt for tests only; the apps use the default N = 2^17.
const FAST = { scrypt: { N: 2 ** 10, r: 8, p: 1 } };
const PASSWORD = "correct horse battery";
const SEED = "ab".repeat(32);

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return "resolved";
  } catch (e) {
    return e instanceof KeyringError ? e.code : String(e);
  }
};

describe("account keys", () => {
  it("derives the known address for key 1", () => {
    expect(accountAddress(`0x${"0".repeat(63)}1`)).toBe("0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf");
  });

  it("makes distinct valid keys", () => {
    const a = newAccountKey();
    const b = newAccountKey();
    expect(isAccountKey(a)).toBe(true);
    expect(a).not.toBe(b);
    expect(signerFor(a).address).toBe(accountAddress(a));
  });

  it("rejects zero, the group order and malformed keys", () => {
    expect(isAccountKey(`0x${"0".repeat(64)}`)).toBe(false);
    expect(isAccountKey("0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141")).toBe(false);
    expect(isAccountKey("0x1234")).toBe(false);
    expect(() => accountAddress("0x1234")).toThrow(KeyringError);
  });
});

describe("backup bodies", () => {
  const secrets: WalletSecrets = { accountKey: newAccountKey(), quantumSeed: SEED, createdAt: "2026-12-09T00:00:00.000Z" };

  it("round trips version 2", () => {
    expect(decodeSecrets(encodeSecrets(secrets))).toEqual(secrets);
  });

  it("reads the version 1 Quantum seed file the web app wrote", () => {
    const v1 = JSON.stringify({ v: 1, kind: "qi-quantum-vault-seed", seed: SEED.toUpperCase(), createdAt: "2026-12-01T00:00:00.000Z" });
    expect(decodeSecrets(v1)).toEqual({ accountKey: null, quantumSeed: SEED, createdAt: "2026-12-01T00:00:00.000Z" });
  });

  it("refuses bodies that are not ours or are empty", () => {
    for (const body of ["not json", "[]", JSON.stringify({ v: 2, kind: "qi-wallet-backup", accountKey: null, quantumSeed: null }), JSON.stringify({ v: 2, kind: "qi-wallet-backup", accountKey: "0x12" }), JSON.stringify({ kind: "other" })]) {
      expect(() => decodeSecrets(body)).toThrow(KeyringError);
    }
  });
});

describe("sealed backups", () => {
  it("seals and opens", async () => {
    const secrets: WalletSecrets = { accountKey: newAccountKey(), quantumSeed: SEED, createdAt: "2026-12-09T00:00:00.000Z" };
    const env = await sealSecrets(secrets, PASSWORD, FAST);
    expect(JSON.stringify(env)).not.toContain(secrets.accountKey!.slice(2));
    expect(await openSecrets(parseBackupFile(JSON.stringify(env)), PASSWORD)).toEqual(secrets);
  });

  it("opens a version 1 file encrypted by the web app", async () => {
    const env = await encryptBackup(JSON.stringify({ v: 1, kind: "qi-quantum-vault-seed", seed: SEED, createdAt: "2026-12-01T00:00:00.000Z" }), PASSWORD, FAST);
    expect((await openSecrets(env, PASSWORD)).quantumSeed).toBe(SEED);
  });

  it("names a wrong password and a broken file", async () => {
    const env = await sealSecrets({ accountKey: newAccountKey(), quantumSeed: null, createdAt: "x" }, PASSWORD, FAST);
    expect(await code(openSecrets(env, "wrong password here"))).toBe("wrong_password");
    expect(await code(openSecrets({ ...env, ct: env.ct.slice(0, -4) + "AAAA" }, PASSWORD))).toBe("wrong_password");
    expect(await code(openSecrets({ hello: 1 }, PASSWORD))).toBe("bad_backup");
    expect(() => parseBackupFile("{}")).toThrow(KeyringError);
  });

  it("refuses a short password", async () => {
    expect(await code(sealSecrets({ accountKey: newAccountKey(), quantumSeed: null, createdAt: "x" }, "short", FAST))).toBe("weak_password");
  });
});
