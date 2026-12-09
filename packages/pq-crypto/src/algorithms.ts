export type PqAlg = "ML_DSA_44" | "ML_DSA_65";

export const PQ_ALGS: readonly PqAlg[] = ["ML_DSA_44", "ML_DSA_65"];

/**
 * Signature scheme ids of the account's algorithm registry. These numbers are part of the PQ
 * commitment encoding, so the contracts must use the same table.
 */
export const ALGORITHM_IDS = {
  P256_PASSKEY: 1,
  SECP256K1: 2,
  ML_DSA_44: 3,
  ML_DSA_65: 4,
  SLH_DSA_128S: 5,
} as const;

export type AlgorithmName = keyof typeof ALGORITHM_IDS;

/** FIPS 204 sizes in bytes. */
export const ML_DSA_SIZES: Record<PqAlg, { publicKey: number; secretKey: number; signature: number }> = {
  ML_DSA_44: { publicKey: 1312, secretKey: 2560, signature: 2420 },
  ML_DSA_65: { publicKey: 1952, secretKey: 4032, signature: 3309 },
};

export function isPqAlg(value: unknown): value is PqAlg {
  return value === "ML_DSA_44" || value === "ML_DSA_65";
}
