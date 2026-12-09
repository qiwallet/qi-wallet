import { getAddress, type Address } from "viem";

export const ACCOUNT: Address = getAddress("0x7a16ff8270133f063aab6c9977183d9e72835428");
export const FRIEND: Address = getAddress("0x5b38da6a701c568545dcfcb03fcb875f56beddc4");
export const DRAINER: Address = getAddress("0x00000000ae347930bd1e7b0f35588b92280f9e75");
export const SPENDER: Address = getAddress("0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad");
export const SAFESWAP: Address = getAddress("0x9e3c4a1e6f0d5b7a8c2e4f6a8b0c1d2e3f4a5b6c");
export const NFT: Address = getAddress("0xbc4ca0eda7647a8ab7c2061c2e118a18a936f13d");
export const WETH_4663: Address = getAddress("0x0bd7d308f8e1639fab988df18a8011f41eacad73");
export const USDG_4663: Address = getAddress("0x5fc5360d0400a0fd4f2af552add042d716f1d168");
export const PERMIT2: Address = getAddress("0x000000000022d473030f116ddee9f6b43ac78ba3");
export const MULTICALL3: Address = getAddress("0xca11bde05977b3631167028862be2a173976ca11");
export const SIMPLE_7702: Address = getAddress("0xe6cae83bde06e4c305530e199d7217f42808555b");

export const NOW = 1_765_200_000;
export const DAY = 86_400;

export const MAX_UINT256 = 2n ** 256n - 1n;
export const MAX_UINT160 = 2n ** 160n - 1n;

/** An address that copies FRIEND's first and last six hex characters. */
export const FRIEND_LOOKALIKE: Address = getAddress(`0x5b38da${"0".repeat(28)}beddc4`);
