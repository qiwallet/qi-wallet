import { api, isAddress } from "./api";
import { history } from "./history";
import { accountStore, balancesStore, market, ownRadarStore } from "./state";
import { store } from "./store";
import { connect, connectedAccounts, onAccountsChanged, revoke, type Hex } from "./wallet";

export async function connectWallet(walletId?: string): Promise<Hex> {
  const account = await connect(walletId);
  accountStore.set(account);
  return account;
}

export async function disconnectWallet(): Promise<void> {
  accountStore.set(null);
  balancesStore.set(null);
  balancesFailed.set(null);
  ownRadarStore.set(null);
  await revoke();
}

export function watchSession(): () => void {
  const stored = accountStore.get();
  if (stored) {
    void connectedAccounts().then((list) => {
      if (!list.includes(stored)) accountStore.set(list[0] ?? null);
    });
  }
  return onAccountsChanged((list) => {
    if (accountStore.get() === null) return;
    accountStore.set(list[0] ?? null);
  });
}

/** The account whose last balance refresh failed, or null. Older balances stay in balancesStore. */
export const balancesFailed = store<Hex | null>(null);

const MAX_HISTORY_TOKENS = 50;

/** Tokens this account traded on this device, newest first, so they are checked whatever their rank. */
function tradedTokens(account: Hex): string[] {
  const owner = account.toLowerCase();
  const seen = new Set<string>();
  for (const item of history.get()) {
    if (item.kind !== "trade" || item.account?.toLowerCase() !== owner || !isAddress(item.token)) continue;
    seen.add(item.token.toLowerCase());
    if (seen.size === MAX_HISTORY_TOKENS) break;
  }
  return [...seen];
}

let freshAt = 0;

/** `fresh` after a trade, so the answer is not a cached read from before it. */
export async function refreshBalances(opts: { fresh?: boolean } = {}): Promise<void> {
  const account = accountStore.get();
  if (!account) return;
  const started = Date.now();
  try {
    const data = await api.balances(account, { tokens: tradedTokens(account), fresh: opts.fresh });
    if (accountStore.get() !== account) return;
    // A plain read that started before a fresh answer arrived must not replace it.
    if (!opts.fresh && freshAt > started) return;
    balancesStore.set({ address: account, data, at: Date.now() });
    if (opts.fresh) freshAt = Date.now();
    balancesFailed.set(null);
  } catch {
    const current = balancesStore.get();
    const newer = current !== null && current.address === account && current.at > started;
    if (accountStore.get() === account && !newer) balancesFailed.set(account);
  }
}

export async function refreshOwnRadar(): Promise<void> {
  const account = accountStore.get();
  if (!account) return;
  const cached = ownRadarStore.get();
  if (cached && cached.address === account && Date.now() - cached.at < 300_000) return;
  try {
    const data = await api.radar(account);
    ownRadarStore.set({ address: account, data, at: Date.now() });
  } catch {
    ownRadarStore.set({ address: account, data: null, at: Date.now() });
  }
}

export async function refreshEthUsd(): Promise<void> {
  try {
    noteEthUsd((await api.ethPrice()).ethUsd);
  } catch {
    return;
  }
}

export function noteEthUsd(value: number | null): void {
  if (value !== null && value !== market.get().ethUsd) market.set({ ethUsd: value });
}
