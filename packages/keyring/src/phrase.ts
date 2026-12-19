import { HDKey } from "@scure/bip32";
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { leanRootFromBip39 } from "@qi/pq-crypto";
import type { Hex } from "viem";
import { isAccountKey } from "./account";
import { KeyringError } from "./errors";

/** Word counts a recovery phrase may have (BIP-39). */
export const PHRASE_LENGTHS: readonly number[] = [12, 15, 18, 21, 24];

/** Accounts offered after an import: the first standard path and the next four. */
export const PHRASE_ACCOUNTS = 5;

/** The English BIP-39 list, for word suggestions while typing. */
export const PHRASE_WORDLIST: readonly string[] = wordlist;

const WORDS = new Set(wordlist);

/** Lower case, single spaces, no leading or trailing space. */
export function normalizePhrase(text: string): string {
  return text.normalize("NFKD").toLowerCase().trim().split(/\s+/).join(" ");
}

export const isPhraseWord = (word: string): boolean => WORDS.has(word);

/** True when the text is a complete phrase whose checksum holds. */
export function isPhrase(text: string): boolean {
  const phrase = normalizePhrase(text);
  if (!PHRASE_LENGTHS.includes(phrase.split(" ").length)) return false;
  return validateMnemonic(phrase, wordlist);
}

/** Words in a new phrase. The Quantum Key derivation needs the 256 bits that only 24 words carry. */
export const NEW_PHRASE_WORDS = 24;

/** A new 24-word phrase from 256 bits of the platform's secure random source. */
export function newPhrase(): string {
  return generateMnemonic(wordlist, 256);
}

/** The node every Quantum Key of a 24-word phrase descends from, or null for a shorter phrase. */
export function phraseQuantumRoot(phrase: string): Uint8Array | null {
  if (!isPhrase(phrase)) throw new KeyringError("bad_phrase");
  const text = normalizePhrase(phrase);
  if (text.split(" ").length !== NEW_PHRASE_WORDS) return null;
  const seed = mnemonicToSeedSync(text);
  try {
    return leanRootFromBip39(seed);
  } finally {
    seed.fill(0);
  }
}

/** The account key at m/44'/60'/0'/0/index, the path every common wallet uses first. */
export function phraseKey(phrase: string, index = 0): Hex {
  if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new KeyringError("bad_key");
  if (!isPhrase(phrase)) throw new KeyringError("bad_phrase");
  const seed = mnemonicToSeedSync(normalizePhrase(phrase));
  try {
    const node = HDKey.fromMasterSeed(seed).derive(`m/44'/60'/0'/0/${index}`);
    if (!node.privateKey) throw new KeyringError("bad_key");
    const key = `0x${Array.from(node.privateKey, (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
    if (!isAccountKey(key)) throw new KeyringError("bad_key");
    return key;
  } finally {
    seed.fill(0);
  }
}

/**
 * What kind of secret a piece of text holds, so a chat box can refuse to send it:
 * "phrase" for twelve or more words in a row from the BIP-39 list (checksum or not, since a phrase
 * with a typo is still a phrase), "key" for 64 hex characters without the 0x a hash would carry.
 */
export function secretIn(text: string): "phrase" | "key" | null {
  let run = 0;
  for (const word of text.normalize("NFKD").toLowerCase().split(/[^a-z]+/)) {
    if (word === "") continue;
    run = WORDS.has(word) ? run + 1 : 0;
    if (run >= 12) return "phrase";
  }
  if (/(^|[^0-9a-fA-Fx])[0-9a-fA-F]{64}($|[^0-9a-fA-F])/.test(text)) return "key";
  return null;
}
