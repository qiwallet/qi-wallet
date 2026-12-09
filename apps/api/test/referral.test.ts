import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { keccak256, toBytes } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { noopLogger } from "@qi/core";
import { claimMessage, referralCode, ReferralStore } from "../src/referral";
import type { ApiFailure } from "../src/routing";

const codeOf = (p: Promise<unknown>) => p.then(() => "ok", (e: ApiFailure) => `${e.status}:${e.code}`);

describe("invite codes", () => {
  it("derives the code from the lowercased address", () => {
    const address = "0x18377963F664284213CEb9BE91909b28852657F4";
    const expected = keccak256(toBytes(`qi-invite:${address.toLowerCase()}`)).slice(2, 10);
    expect(referralCode(address)).toBe(expected);
    expect(referralCode(address.toLowerCase())).toBe(expected);
    expect(expected).toMatch(/^[0-9a-f]{8}$/);
    expect(claimMessage("0a1b2c3d")).toBe("Join Quantum Invite on Qi Wallet with code 0a1b2c3d");
  });
});

describe("invite registration", () => {
  it("looks up without creating a code and registers only on purpose", async () => {
    const store = new ReferralStore(null, noopLogger);
    const inviter = privateKeyToAccount(generatePrivateKey());
    const invitee = privateKeyToAccount(generatePrivateKey());
    expect(await store.lookup(inviter.address)).toEqual({ code: null, invited: 0, rank: null, total: 0 });
    expect(await store.lookup(inviter.address)).toEqual({ code: null, invited: 0, rank: null, total: 0 });
    const code = referralCode(inviter.address);
    const signature = await invitee.signMessage({ message: claimMessage(code) });
    expect(await codeOf(store.claim({ code, address: invitee.address, signature }))).toBe("400:error_code_unknown");
    expect(await store.register(inviter.address)).toEqual({ code, invited: 0, rank: null, total: 1 });
    expect(await store.register(inviter.address)).toEqual({ code, invited: 0, rank: null, total: 1 });
    expect(await store.lookup(inviter.address)).toEqual({ code, invited: 0, rank: null, total: 1 });
    expect(await store.claim({ code, address: invitee.address, signature })).toEqual({ code, invited: 1 });
    expect(await store.lookup(inviter.address)).toEqual({ code, invited: 1, rank: 1, total: 1 });
  });
});

describe("invite claims", () => {
  it("verifies the signature and refuses self, unknown and repeat claims", async () => {
    const store = new ReferralStore(null, noopLogger);
    const inviter = privateKeyToAccount(generatePrivateKey());
    const invitee = privateKeyToAccount(generatePrivateKey());
    const other = privateKeyToAccount(generatePrivateKey());
    const { code } = await store.register(inviter.address);
    const sign = (account: typeof invitee, c: string) => account.signMessage({ message: claimMessage(c) });

    expect(await codeOf(store.claim({ code, address: invitee.address, signature: await sign(other, code) }))).toBe("400:error_signature_invalid");
    expect(await codeOf(store.claim({ code, address: invitee.address, signature: await sign(invitee, "00000000") }))).toBe("400:error_signature_invalid");
    expect(await codeOf(store.claim({ code, address: invitee.address, signature: "0x1234" }))).toBe("400:error_signature_invalid");
    expect(await codeOf(store.claim({ code, address: inviter.address, signature: await sign(inviter, code) }))).toBe("400:error_self_referral");
    const stranger = referralCode(other.address);
    expect(await codeOf(store.claim({ code: stranger, address: invitee.address, signature: await sign(invitee, stranger) }))).toBe("400:error_code_unknown");
    expect(await store.claim({ code, address: invitee.address, signature: await sign(invitee, code) })).toEqual({ code, invited: 1 });
    expect(await codeOf(store.claim({ code, address: invitee.address, signature: await sign(invitee, code) }))).toBe("409:error_already_claimed");
    expect(await store.lookup(inviter.address)).toEqual({ code, invited: 1, rank: 1, total: 1 });
  });

  it("ranks codes, persists without addresses and restores", async () => {
    const dir = mkdtempSync(join(tmpdir(), "referrals-"));
    const file = join(dir, "referrals.json");
    let now = 1_000;
    const store = new ReferralStore(file, noopLogger, () => now++);
    const [a, b, c] = [0, 1, 2].map(() => privateKeyToAccount(generatePrivateKey()));
    const codeA = (await store.register(a!.address)).code;
    const codeB = (await store.register(b!.address)).code;
    await store.claim({ code: codeB, address: c!.address, signature: await c!.signMessage({ message: claimMessage(codeB) }) });
    expect(await store.lookup(b!.address)).toMatchObject({ rank: 1, total: 2, invited: 1 });
    expect(await store.lookup(a!.address)).toMatchObject({ code: codeA, rank: null, total: 2, invited: 0 });
    expect(await store.leaderboard()).toEqual({ entries: [{ code: codeB, invited: 1 }] });
    await store.flush();
    const saved = readFileSync(file, "utf8").toLowerCase();
    for (const account of [a!, b!, c!]) expect(saved).not.toContain(account.address.toLowerCase().slice(2));
    const restored = new ReferralStore(file, noopLogger);
    expect(await restored.lookup(b!.address)).toMatchObject({ code: codeB, invited: 1, rank: 1 });
    expect(await codeOf(restored.claim({ code: codeA, address: c!.address, signature: await c!.signMessage({ message: claimMessage(codeA) }) }))).toBe("409:error_already_claimed");
  });
});
