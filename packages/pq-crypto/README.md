# @qi/pq-crypto

The post-quantum toolkit behind Quantum Transfer and the Qi account. It wraps ML-DSA signatures
(FIPS 204), the X-Wing hybrid key exchange and the password-encrypted backup from vetted libraries
(`@noble/post-quantum` and `@noble/hashes`), computes the on-chain commitment of a post-quantum public
key, and derives the Lamport one-time keys a Quantum Vault spend is signed with. It runs in the browser
and in Node 22+ (WebCrypto only, no Node APIs), so keys are created and used on the device.

## Status

The wrappers are tested; the underlying library has a self-audit only and no independent review yet.
Every hash, signature and KEM primitive comes from the library. The one exception to flag: the
Lamport one-time signature (`src/lamport.ts`) is a textbook construction assembled here on top of the
library's keccak256, and it has had no review by a cryptographer yet. This package is under the
security veto: any change carries a risk summary.

## Scripts

| Script | What it does |
|---|---|
| `npm run typecheck -w @qi/pq-crypto` | Type-checks the package |
| `npm test -w @qi/pq-crypto` | Runs the Vitest suite, including the recorded vectors in `test/fixtures/` |

## Key exports

| Function | Purpose |
|---|---|
| `generateKeypair(alg, seed?)` | ML-DSA-44 or ML-DSA-65 (FIPS 204) key pair; deterministic from a 32-byte seed |
| `sign(alg, message, secretKey, { context?, randomized? })` | hedged signing by default, deterministic with `randomized: false` |
| `verify(alg, signature, message, publicKey, { context? })` | returns false for any malformed input |
| `pqCommitment(alg, publicKey)` | the on-chain commitment described below |
| `fingerprint(publicKey)` | first 8 bytes of `keccak256(publicKey)`, grouped as `abcd ef01 2345 6789` |
| `xwingKeygen`, `xwingEncapsulate`, `xwingDecapsulate` | X-Wing hybrid KEM (ML-KEM-768 + X25519), from the library's `ml_kem768_x25519` |
| `encryptBackup`, `decryptBackup` | password-encrypted backup envelope |
| `stealthKeys`, `stealthPay`, `stealthOwns`, `stealthSpendingKey` | stealth addresses with ML-KEM-768 and secp256k1 (ERC-8441, `src/stealth.ts`): keys, a payment, finding it, its one-time key |
| `newVaultSeed()` | 32 random bytes from WebCrypto, the secret behind one Quantum Vault |
| `lamportKey(seed, keyIndex)` | one-time Lamport key: `{ keyIndex, commitment, sign(messageHash) }` |
| `lamportVerify(commitment, messageHash, sig)` | checks a Lamport signature; false for any malformed input |
| `vaultMessageHash(p)` | the digest a vault spend signs; refuses requests the contract would refuse |
| `VAULT_ACTION`, `VAULT_MESSAGE_TAG` | action numbers (1, 2, 3) and the message tag |

Also exported: `ALGORITHM_IDS`, `PQ_ALGS`, `isPqAlg`, `ML_DSA_SIZES`, `XWING_SIZES`,
`PQ_COMMITMENT_DOMAIN_TAG`, `DEFAULT_SCRYPT`, `DEFAULT_PBKDF2_ITERATIONS`, `BackupError`,
`toBase64Url` and `fromBase64Url`.

## PQ commitment encoding (the contract must match this exactly)

```
domainTag  = keccak256(bytes("PQ_KEY_COMMITMENT_V1"))
           = 0x5e1fe6e25ccfa9816d928bda5df9e5ba539cc717874599d71bfa4d7be8090a6b
commitment = keccak256(abi.encode(bytes32 domainTag, uint8 algId, bytes publicKey))
```

- `abi.encode` is the standard Solidity ABI encoding (not `encodePacked`): three head words
  (`domainTag`, `algId` left-padded to 32 bytes, offset `0x60` of the bytes), then the byte length
  and the public key padded to a multiple of 32 bytes.
- `publicKey` is the raw FIPS 204 public key: 1,312 bytes for ML-DSA-44, 1,952 bytes for ML-DSA-65.
- `algId` comes from the algorithm registry:

| Name | `algId` |
|---|---|
| `P256_PASSKEY` | 1 |
| `SECP256K1` | 2 |
| `ML_DSA_44` | 3 |
| `ML_DSA_65` | 4 |
| `SLH_DSA_128S` | 5 |

Solidity equivalent:

```solidity
bytes32 constant PQ_COMMITMENT_DOMAIN_TAG = keccak256("PQ_KEY_COMMITMENT_V1");

function pqCommitment(uint8 algId, bytes calldata publicKey) pure returns (bytes32) {
    return keccak256(abi.encode(PQ_COMMITMENT_DOMAIN_TAG, algId, publicKey));
}
```

Recorded vectors (seed bytes `0x00, 0x01, ..., 0x1f`): ML-DSA-44 commitment
`0x35fd6df237c40f4df516aa63bf2175639cf82e7401d192a6fbad429763d81113`, ML-DSA-65 commitment
`0x4e67ded5fc255e373870c08f2997abae950b26ea7bbf54d7edd896a0d84a5b40`. The tests pin them.

The commitment does not include the chain id or the account address; the account binds those
when it stores the commitment.

## Lamport keys for the Quantum Vault (the contract must match this exactly)

A textbook Lamport one-time signature over keccak256 (from `@noble/hashes`, nothing else), paired
on chain with the owner's ordinary wallet signature. Its strength rests on keccak256 preimage
resistance, about 2^128 work against a quantum search. Each key signs one message only.

```
sk[i][b]    = keccak256(abi.encodePacked(bytes32 seed, uint32 keyIndex, uint16 i, uint8 b))
              (39 bytes, big-endian, i = 0..255, b = 0..1)
pk[i][b]    = keccak256(sk[i][b])
commitment  = keccak256(pk[0][0] ++ pk[0][1] ++ pk[1][0] ++ pk[1][1] ++ ... ++ pk[255][1])   (16,384 bytes)

tag         = keccak256("QI_QUANTUM_VAULT_V1")
            = 0xaf4ce5255f159b84666450113460309ff031d87e07909882aa2d4b6f563549f6
m           = keccak256(abi.encode(bytes32 tag, uint256 chainId, address vault, address owner,
                                   uint256 nonce, uint8 action, address to, uint256 amount,
                                   bytes32 nextCommitment, uint64 expiry))
              (ten 32-byte words; addresses, the uint8 and the uint64 are left-padded with zeros)

bit_i       = (uint256(m) >> (255 - i)) & 1        (most significant bit first)
revealed[i] = sk[i][bit_i]
others[i]   = pk[i][1 - bit_i]
```

The verifier hashes each `revealed[i]` into position `bit_i` of pair `i`, puts `others[i]` in the
other position, and compares the hash of all 512 values with the commitment.

Actions: `1` TRANSFER_TO_VAULT, `2` WITHDRAW, `3` CANCEL_EXIT (recipient and amount zero).

Key schedule: key index 0 is the vault's first commitment; the spend with nonce n signs with key n
and commits key n + 1. After a classical exit closes a vault, a re-opened vault keeps its nonce and
must start from the next unused key index, because the contract refuses any commitment it has seen
for that owner. Use one seed per vault.

Rules for clients:

- Record which key indices have signed, durably. `sign` refuses a second, different message on the
  same object, but a new `lamportKey(seed, n)` object starts fresh.
- Simulate before sending. A request that reverts on chain publishes its signature; after a
  failure, resend the same signature while it is unexpired instead of signing a new message.
- `vaultMessageHash` throws for requests the contract would refuse (zero next commitment, zero
  amount or recipient on a transfer or withdrawal, non-zero fields on CANCEL_EXIT) so no signature
  is spent on them.

Recorded vectors: seed bytes `0x00, 0x01, ..., 0x1f`, key 0 commitment
`0x2c372551f8836ed1ab25c494852430f61dab07b0d4aeb9d15ac766fd3f5cebd2`. Three full vectors (withdraw
with key 0, transfer with key 1, cancel exit with key 2, chain 46630) are in
`test/fixtures/lamport-vectors.json`. They were produced by this package; its tests recompute
every field, and the contract tests (`contracts/test/QuantumVaultVectors.t.sol`) check the same
file against the Solidity verifier and an accepted on-chain spend.

## Backup envelope (version 1)

```json
{
  "v": 1,
  "kdf": "scrypt",
  "kdfParams": { "N": 131072, "r": 8, "p": 1 },
  "salt": "<16 bytes, base64url>",
  "cipher": "aes-256-gcm",
  "iv": "<12 bytes, base64url>",
  "ct": "<ciphertext with the 16-byte tag, base64url>"
}
```

- Key: scrypt (default `N = 2^17, r = 8, p = 1`) or PBKDF2-HMAC-SHA256 (`kdf: "pbkdf2-sha256"`,
  default 600,000 iterations), 32 bytes, password normalised to NFKC.
- Cipher: AES-256-GCM through WebCrypto, 128-bit tag.
- Associated data: the UTF-8 JSON array `[v, kdf, kdfParams, salt, cipher, iv]`, so changing any
  header field makes decryption fail.
- Decryption refuses parameters above `N = 2^20`, `r = 16`, `p = 4` or 10,000,000 iterations, so a
  crafted file cannot stall the device.

## X-Wing

The installed library version (0.7.1) ships X-Wing as `ml_kem768_x25519` (label `\.//^\`).
Sizes: public key 1,216 bytes, secret key 32 bytes (seed), ciphertext 1,120 bytes, shared secret
32 bytes. The test vectors pin this version's deterministic output; they are not the draft's
published test vectors.

## Disclaimer

Qi Wallet is an independent project. It is not affiliated with, endorsed by, sponsored by or
connected to any third party. All product names and marks are the property of their respective
owners. Nothing here is financial advice.
