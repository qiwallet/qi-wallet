import { encodeAbiParameters, hexToBytes, keccak256, stringToBytes, bytesToHex, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { leanKey, leanMessage, leanSeedFromQuantumSeed, VAULT_ACTION, vaultV3Message, type VaultV3Request } from "../src";

const FIXTURE = "./fixtures/vault-v3-vectors.json";
const ZERO: Hex = "0x0000000000000000000000000000000000000000";
const OWNER: Hex = "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf"; // address of private key 1
const PAYEE: Hex = "0x3000000000000000000000000000000000000003";
const context = { chainId: 46630, vault: "0x1000000000000000000000000000000000004663" as Hex, owner: OWNER };

describe("version 3 vault message", () => {
  const request: VaultV3Request = { action: VAULT_ACTION.WITHDRAW, to: PAYEE, amount: 5n, newKey: "0x", expiry: 1_900_000_000n };

  it("matches an independent ABI encoding", () => {
    const data = encodeAbiParameters(
      ["bytes32", "uint256", "address", "address", "uint256", "uint8", "address", "uint256", "bytes32", "uint64"].map((type) => ({ type })),
      [keccak256(stringToBytes("QI_QUANTUM_VAULT_V3")), 46630n, context.vault, OWNER, 7n, 2, PAYEE, 5n, keccak256("0x"), 1_900_000_000n],
    );
    expect(bytesToHex(vaultV3Message({ ...context, nonce: 7n }, request))).toBe(bytesToHex(leanMessage(hexToBytes(data))));
  });

  it("refuses what the contract refuses", () => {
    const build = (over: Partial<VaultV3Request>, ctx = {}) => () => vaultV3Message({ ...context, nonce: 0n, ...ctx }, { ...request, ...over });
    expect(build({})).not.toThrow();
    expect(build({ amount: 0n })).toThrow();
    expect(build({ to: ZERO })).toThrow();
    expect(build({ to: context.vault })).toThrow();
    expect(build({ action: 5 as never })).toThrow();
    expect(build({ newKey: `0x${"11".repeat(40)}` })).toThrow();
    expect(build({ newKey: "0x1" as Hex })).toThrow();
    expect(build({ action: 4, to: ZERO, amount: 0n })).toThrow();
    expect(build({ action: 4, to: ZERO, amount: 1n, newKey: `0x${"11".repeat(40)}` })).toThrow();
    expect(build({ action: 3 })).toThrow();
    expect(build({ expiry: 1n << 64n })).toThrow();
    expect(build({}, { nonce: -1n })).toThrow();
    expect(build({}, { chainId: 0 })).toThrow();
  });
});

/** Real signatures for the Solidity tests. Deterministic, so the committed file must match; `vitest -u` rewrites it. */
it("vault vectors are current", async () => {
  const first = leanKey(leanSeedFromQuantumSeed(new Uint8Array(32).fill(7)));
  const second = leanKey(leanSeedFromQuantumSeed(new Uint8Array(32).fill(7), 0, 1));
  const expiry = 1_900_000_000n;
  const steps: { key: typeof first; request: VaultV3Request }[] = [
    { key: first, request: { action: 2, to: PAYEE, amount: 10n ** 16n, newKey: "0x", expiry } },
    { key: first, request: { action: 1, to: PAYEE, amount: 2n * 10n ** 16n, newKey: "0x", expiry } },
    { key: first, request: { action: 4, to: ZERO, amount: 0n, newKey: bytesToHex(second.publicKey), expiry } },
    { key: second, request: { action: 3, to: ZERO, amount: 0n, newKey: "0x", expiry } },
    { key: second, request: { action: 2, to: PAYEE, amount: 10n ** 16n, newKey: "0x", expiry } },
  ];
  const json =
    JSON.stringify(
      {
        ...context,
        publicKey: bytesToHex(first.publicKey),
        steps: steps.map(({ key, request }, nonce) => {
          const message = vaultV3Message({ ...context, nonce: BigInt(nonce) }, request);
          return {
            nonce,
            action: request.action,
            to: request.to,
            amount: request.amount.toString(),
            newKey: request.newKey,
            expiry: Number(request.expiry),
            message: bytesToHex(message),
            signature: bytesToHex(key.sign(message)),
          };
        }),
      },
      null,
      1,
    ) + "\n";
  await expect(json).toMatchFileSnapshot(FIXTURE);
}, 120_000);
