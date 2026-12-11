import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { KeyringError } from "./errors";

/** Order of the secp256k1 group: a valid private key is in [1, n - 1]. */
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const KEY = /^0x[0-9a-fA-F]{64}$/;

export function isAccountKey(value: unknown): value is Hex {
  if (typeof value !== "string" || !KEY.test(value)) return false;
  const k = BigInt(value);
  return k > 0n && k < SECP256K1_N;
}

/** A fresh account key from the platform's secure random source (WebCrypto getRandomValues). */
export function newAccountKey(): Hex {
  const key = generatePrivateKey();
  if (!isAccountKey(key)) throw new KeyringError("bad_key");
  return key;
}

export function accountAddress(key: Hex): Address {
  if (!isAccountKey(key)) throw new KeyringError("bad_key");
  return privateKeyToAccount(key).address;
}

/** What the provider needs from an unlocked key. */
export type Signer = Pick<PrivateKeyAccount, "address" | "signTransaction" | "signMessage" | "signTypedData">;

export function signerFor(key: Hex): Signer {
  if (!isAccountKey(key)) throw new KeyringError("bad_key");
  return privateKeyToAccount(key);
}
