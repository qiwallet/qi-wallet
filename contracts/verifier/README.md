# leanSPHINCS reference verifier

`leansphincs_initcode.hex` is the unmodified creation code of the leanSPHINCS v0.1 reference verifier.

| | |
|---|---|
| Source | https://github.com/ethereum/lean-sphincs, commit `8cc0d76056d9a102bb08fd245d96bb08e77b3e0a`, `evm/bytecode/leansphincs_initcode.hex` |
| Runtime code hash | `0x7f4f01064748f915da5d2761162d0899c90e50e4071630be24cde7e2200375ba` |
| License | MIT or Apache-2.0, used here under MIT (`LICENSE-MIT`) |
| Status | The scheme is under audit by its authors, who advise against production use for now |

`src/quantum/leansphincs/` holds the two Solidity files of the same commit, also unmodified. `QuantumVaultV3`
accepts only a verifier with the code hash above, checked in its constructor.
