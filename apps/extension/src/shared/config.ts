/** The only host the extension talks to. It must stay in step with the manifest's host permission and policy. */
export const API_ORIGIN = "https://qiwallet.tech";

export const MAINNET = 4663;
export const TESTNET = 46630;
export const CHAIN_IDS: readonly number[] = [MAINNET, TESTNET];

const CHAINS: Record<number, { name: string; explorer: string }> = {
  [MAINNET]: { name: "Robinhood Chain", explorer: "https://robinhoodchain.blockscout.com" },
  [TESTNET]: { name: "Testnet 46630", explorer: "https://explorer.testnet.chain.robinhood.com" },
};

export const chainName = (id: number): string => CHAINS[id]?.name ?? `Chain ${id}`;

export function txUrl(chainId: number, hash: string): string | null {
  const base = CHAINS[chainId]?.explorer;
  return base ? `${base}/tx/${hash}` : null;
}

/** Look-alike check on connect: hosts that imitate ours are refused while Quantum Shield is on. */
export const KNOWN_HOSTS: readonly string[] = ["qiwallet.tech"];

export const AUTO_LOCK_CHOICES = [5, 15, 60] as const;
export type AutoLock = (typeof AUTO_LOCK_CHOICES)[number];

/** Origin name for requests the extension makes for its own Send screen. */
export const INTERNAL = "qi-wallet";
