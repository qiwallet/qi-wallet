import { bytesToHex, encodeAbiParameters, keccak256, stringToBytes, type Hex } from "viem";
import { ALGORITHM_IDS, ML_DSA_SIZES, type PqAlg } from "./algorithms";

/** keccak256 of the ASCII string below; see README for the full encoding. */
export const PQ_COMMITMENT_DOMAIN_STRING = "PQ_KEY_COMMITMENT_V1";
export const PQ_COMMITMENT_DOMAIN_TAG: Hex = keccak256(stringToBytes(PQ_COMMITMENT_DOMAIN_STRING));

/**
 * The hash the account stores on-chain before the Quantum Switch:
 * keccak256(abi.encode(bytes32 domainTag, uint8 algId, bytes publicKey)).
 */
export function pqCommitment(alg: PqAlg, publicKey: Uint8Array): Hex {
  if (publicKey.length !== ML_DSA_SIZES[alg].publicKey) throw new Error("public key length does not match the algorithm");
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint8" }, { type: "bytes" }],
      [PQ_COMMITMENT_DOMAIN_TAG, ALGORITHM_IDS[alg], bytesToHex(publicKey)],
    ),
  );
}

/** First 8 bytes of keccak256(publicKey) as four groups of four hex digits, for people to compare. */
export function fingerprint(publicKey: Uint8Array): string {
  const hex = keccak256(publicKey).slice(2, 18);
  return hex.match(/.{4}/g)!.join(" ");
}
