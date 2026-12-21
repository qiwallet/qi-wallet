
export type Severity = "safe" | "attention" | "blocked";
export type Params = Record<string, string | number | boolean>;

export type Finding = { code: string; severity: Severity; category: "quantum" | "drain" | "approval"; params: Params };

export type RadarChain = {
  chainId: number;
  name: string;
  ok: boolean;
  nonce: number | null;
  publicKeyExposed: boolean | null;
  accountType: "eoa" | "contract" | "delegated" | null;
  delegate: { address: string; known: boolean; label?: string } | null;
  approvals: {
    status: "ok" | "partial" | "unavailable";
    items: { token: string; symbol?: string | null; decimals?: number | null; spender: string; kind: "erc20" | "nft_all" | "allowance_contract"; amount: string; knownSpender: boolean }[];
  };
  /** `address` imitates `imitates`, a real counterparty; `token` is the contract the transfer came through. */
  poisoning: { status: "ok" | "partial" | "unavailable"; suspects: { address: string; imitates: string; token: string; zeroValue: boolean }[] };
};

export type RadarResult = {
  address: string;
  checkedAt: string;
  partial?: boolean;
  scores: { quantum: number; drain: number; approval: number };
  chains: RadarChain[];
  findings: Finding[];
};

export type TokenCheck = { id: string; status: "pass" | "fail" | "warn" | "unavailable" | "skipped"; code: string; params: Params };

export type TokenOrigin = "launchpad" | "manual" | "main_asset" | "unknown";

export type TokenResult = {
  chainId: number;
  token: { address: string; name?: string | null; symbol?: string | null; decimals?: number | null; totalSupply?: string | null };
  verdict: "PASS" | "REJECT";
  origin?: TokenOrigin;
  ruleVersion: string;
  checks: TokenCheck[];
  reasons: string[];
  checkedAt?: string;
  cachedUntil: string;
};

export type EthPrice = { ethUsd: number | null; at: number | null };

export type CampaignRound = { id: number; start: number; end: number; pool: number; status: "upcoming" | "live" | "ended" };

export type CampaignEntry = { rank: number; address: string; volumeWei: string; sharePct: number; estimatedReward: number };

export type Campaign = {
  token: string;
  allocation: { total: number; staking: number; volume: number };
  round: CampaignRound | null;
  rounds: CampaignRound[];
  rules: { topN: number; maxSharePct: number; minVolumeEth: number };
  totals: { volumeWei: string; participants: number; trades: number };
  leaderboard: CampaignEntry[];
};

export type CampaignStanding = {
  round: number | null;
  volumeWei: string;
  trades: number;
  rank: number | null;
  sharePct: number;
  estimatedReward: number;
  eligible: boolean;
};

export type CampaignRecord = { kind: "trade"; hash: string } | { kind: "bridge"; requestId: string };

/** How soon to ask for a list again: prices are read once an hour, and a server that just woke up is still reading them. */
export const listPace = (updatedAt: number | null): number => (updatedAt !== null && Date.now() / 1000 - updatedAt < 65 * 60 ? 5 * 60_000 : 15_000);

export type LaunchpadSort = "new" | "top" | "movers";

export type LaunchpadToken = {
  address: string;
  name: string;
  symbol: string;
  logo: string | null;
  createdAt: number | null;
  createdBlock: number;
  deployer: string;
  pairToken: string;
  version: 1 | 2 | 3;
  /** "curve" while a launch still trades on its bonding curve. */
  stage: "curve" | "pool";
  curveProgress: number | null;
  /** Whether the in-app trade panel can quote and build swaps for this token. */
  tradable: boolean;
  priceEth: number | null;
  /** Unix seconds of the price observation. */
  priceAt: number | null;
  marketCapEth: number | null;
  liquidityEth: number | null;
  change1h: number | null;
};

export type LaunchpadTokens = {
  updatedAt: number | null;
  ethUsd: number | null;
  indexing: { done: boolean; scannedFrom: number | null; latestBlock: number | null; count: number; byVersion: { v1: number; v2: number; v3: number } };
  total: number;
  tokens: LaunchpadToken[];
};

export type SocialKind = "twitter" | "telegram" | "discord" | "website" | "farcaster";

export type LaunchpadTokenDetail = LaunchpadToken & {
  description: string;
  socials: Partial<Record<SocialKind, string>>;
  poolKey: { currency0: string; currency1: string; fee: number; tickSpacing: number; hooks: string } | null;
  poolId: string | null;
  hook: string | null;
  decimals: number;
  totalSupply: string;
};

export type CandleTimeframe = "5m" | "1h" | "1d";

/** One bucket in ETH per whole token; t is the bucket start in unix seconds. */
export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };

export type LaunchpadCandles = { tf: CandleTimeframe; source: "feed" | "chain"; candles: Candle[] };

export type TradeSide = "buy" | "sell";

export type LaunchpadQuote = { amountIn: string; amountOut: string; minAmountOut: string; feeBps: number | null; priceImpactBps: number | null };

export type SwapStep = { label: "approve-token" | "approve-router" | "swap"; to: string; data: string; value: string };

export type LaunchpadSwap = { steps: SwapStep[]; amountIn: string; amountOut: string; minAmountOut: string; deadline: number };

export type LiveKind = "exposed" | "smart-account" | "deploy" | "quantum";

export type LiveEvent = {
  hash: string;
  block: number;
  time: number;
  from: string;
  to: string | null;
  valueEth: string;
  kind: LiveKind;
  action?: "open" | "rotate" | "transfer" | "withdraw";
};

export type LiveFeed = {
  block: number;
  at: number;
  events: LiveEvent[];
  stats: { txSeen: number; uniqueSigners: number; smartAccountOps: number; since: number };
};

/** Announcements of Quantum Stealth payments, the same list for everyone. Pass `next` back as `after`. */
export type StealthPage = { items: { address: `0x${string}`; ephemeralPubKey: `0x${string}`; viewTag: number; block: number; hash: `0x${string}` }[]; next: number; complete: boolean };

export type WalletToken = { address: string; symbol: string; name: string; logo: string | null; decimals: number; balance: string; valueEth: number | null };

export type WalletBalances = { eth: string; ethFormatted: string; tokens: WalletToken[] };

/** One token balance read straight from the token; `balance` in base units. */
export type WalletTokenBalance = { token: string; decimals: number; balance: string };

export type TxStatus = { status: "unknown" | "pending" | "success" | "reverted"; block: number | null; gasUsed: string | null };

export type BridgeQuoteRequest = { originChainId: number; amount: string; user: string; recipient?: string };

export type BridgeQuote = {
  requestId: string;
  steps: { chainId: number; to: string; data: string; value: string }[];
  amountOut: string;
  feeWei: string;
  /** Null when the route gives no estimate. */
  etaSeconds: number | null;
};

export type BridgeState = "waiting" | "pending" | "success" | "failed" | "refunded" | "unknown";

export type BridgeStatus = { status: BridgeState; originTx: string | null; destinationTx: string | null };

/** `code` is null until registered; `rank` is null with no invites; `total` counts registered codes. */
export type Referral = { code: string | null; invited: number; rank: number | null; total: number };

export type ReferralClaim = { code: string; address: string; signature: string };

export type Leaderboard = { entries: { code: string; invited: number }[] };

/** Same-origin logo path for a listed token, so the browser never contacts the host the image was recorded on. */
export function logoSrc(address: string, logo: string | null): string | null {
  return logo ? `/api/launchpad/logo/${address}` : null;
}

/** The recorded https address, tried by the browser only when the same-origin path has no image. */
export function logoFallback(logo: string | null): string | null {
  return logo && logo.startsWith("https://") ? logo : null;
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, public params: Params = {}) {
    super(code);
  }
}

const REQUEST_TIMEOUT_MS = 15_000;

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const controller = new AbortController();
  window.setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
  return controller.signal;
}

/** Aborts when any of the signals aborts. */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const any = (AbortSignal as unknown as { any?: (list: AbortSignal[]) => AbortSignal }).any;
  if (typeof any === "function") return any.call(AbortSignal, signals);
  const controller = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      controller.abort(s.reason);
      break;
    }
    s.addEventListener("abort", () => controller.abort(s.reason), { once: true });
  }
  return controller.signal;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const timeout = timeoutSignal(REQUEST_TIMEOUT_MS);
  const signal = init?.signal ? anySignal([init.signal, timeout]) : timeout;
  // A caller's own abort is passed through as is; our timeout becomes error_timeout.
  const failure = (fallback: ApiError, e: unknown): unknown => (init?.signal?.aborted ? e : timeout.aborted ? new ApiError(0, "error_timeout") : fallback);
  let res: Response;
  try {
    res = await fetch(path, { ...init, signal, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  } catch (e) {
    throw failure(new ApiError(0, "error_network"), e);
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { code?: string; params?: Params } } | null;
    if (body === null && timeout.aborted) throw new ApiError(0, "error_timeout");
    throw new ApiError(res.status, body?.error?.code ?? (res.status === 429 ? "error_rate_limited" : "error_internal"), body?.error?.params ?? {});
  }
  try {
    return (await res.json()) as T;
  } catch (e) {
    throw failure(new ApiError(res.status, "error_internal"), e);
  }
}

const query = (params: Record<string, string | number | undefined>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const api = {
  radar: (address: string): Promise<RadarResult> => request(`/api/radar/${address}`),
  token: (address: string, fresh = false): Promise<TokenResult> => request(`/api/token/${address}${fresh ? "?fresh=1" : ""}`),
  launchpadTokens: (p: { sort: LaunchpadSort; q?: string; limit?: number; offset?: number }): Promise<LaunchpadTokens> =>
    request(`/api/launchpad/tokens${query(p)}`),
  launchpadToken: (address: string): Promise<LaunchpadTokenDetail> => request(`/api/launchpad/token/${address}`),
  launchpadCandles: (address: string, tf: CandleTimeframe): Promise<LaunchpadCandles> => request(`/api/launchpad/token/${address}/candles${query({ tf })}`),
  launchpadQuote: (p: { token: string; side: TradeSide; amount: string; slippageBps: number }): Promise<LaunchpadQuote> =>
    request(`/api/launchpad/quote${query(p)}`),
  launchpadSwap: (p: { token: string; side: TradeSide; amount: string; recipient: string; slippageBps: number }): Promise<LaunchpadSwap> =>
    request(`/api/launchpad/swap${query(p)}`),
  live: (): Promise<LiveFeed> => request("/api/live"),
  vaultKeys: (owner: string): Promise<{ keys: { publicKey: `0x${string}`; block: number; logIndex: number; hash: `0x${string}` }[]; complete: boolean }> => request(`/api/vault/${owner}/keys`),
  stealth: (after: number): Promise<StealthPage> => request(`/api/stealth/announcements${query({ after })}`),
  ethPrice: (): Promise<EthPrice> => request("/api/price/eth"),
  campaign: (): Promise<Campaign> => request("/api/campaign"),
  campaignStanding: (address: string): Promise<CampaignStanding> => request(`/api/campaign/${address}`),
  campaignRecord: (body: CampaignRecord): Promise<{ credited: boolean; volumeWei: string; reason?: string }> => request("/api/campaign/record", post(body)),
  /** `tokens`: addresses always checked, whatever their rank (at most 50 are used). `fresh`: skip a cached read older than 5 s. */
  balances: (address: string, opts: { tokens?: string[]; fresh?: boolean } = {}): Promise<WalletBalances> =>
    request(`/api/wallet/${address}/balances${query({ tokens: opts.tokens?.slice(0, 50).join(","), fresh: opts.fresh ? 1 : undefined })}`),
  tokenBalance: (address: string, token: string): Promise<WalletTokenBalance> => request(`/api/wallet/${address}/balance/${token}`),
  tx: (hash: string): Promise<TxStatus> => request(`/api/tx/${hash}`),
  bridgeQuote: (body: BridgeQuoteRequest): Promise<BridgeQuote> => request("/api/bridge/quote", post(body)),
  bridgeStatus: (requestId: string): Promise<BridgeStatus> => request(`/api/bridge/status/${encodeURIComponent(requestId)}`),
  referral: (address: string): Promise<Referral> => request(`/api/referral/${address}`),
  referralRegister: (address: string): Promise<Referral & { code: string }> => request("/api/referral/register", post({ address })),
  referralClaim: (body: ReferralClaim): Promise<{ code: string; invited: number }> => request("/api/referral/claim", post(body)),
  referralLeaderboard: (): Promise<Leaderboard> => request("/api/referral/leaderboard"),
};

/** The single source of error wording: errorMessage and the code labels in app/codes.ts both read it. */
const MESSAGES: Record<string, string> = {
  error_network: "You are offline. Try again.",
  error_timeout: "That took too long. Try again.",
  error_invalid_address: "That is not a valid address.",
  error_invalid_request: "That request was not valid.",
  error_rate_limited: "Too many requests. Wait a moment.",
  error_not_found: "Not found.",
  error_internal: "Something went wrong. Try again.",
  error_upstream_unavailable: "The network is busy. Try again.",
  error_quote_unavailable: "No route for this amount",
  error_amount_out_of_range: "That amount is outside the allowed range",
  error_signature_invalid: "Signature not accepted",
  error_self_referral: "That is your own invite code",
  error_code_unknown: "That invite code does not exist",
  error_already_claimed: "Already joined",
};

/** Wording for an error that arrives with the params it names; without them MESSAGES applies. */
const WITH_PARAMS: Record<string, string> = {
  error_amount_out_of_range: "Enter an amount between {min} and {max} ETH",
};

const PLAIN_NUMBER = /^[0-9]{1,12}(\.[0-9]{1,18})?$/;

const own = (map: Record<string, string>, key: string): string | null => (Object.hasOwn(map, key) ? map[key]! : null);

/** Label for an API error code; unknown codes read as error_internal. */
export function errorLabel(code: string, params: Params = {}): string {
  const precise = own(WITH_PARAMS, code);
  if (precise) {
    const names = [...precise.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    if (names.every((k) => PLAIN_NUMBER.test(String(params[k] ?? "")))) return precise.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k]));
  }
  return own(MESSAGES, code) ?? MESSAGES.error_internal!;
}

export function errorMessage(e: unknown): string {
  return e instanceof ApiError ? errorLabel(e.code, e.params) : errorLabel("error_internal");
}

export const isAddress = (v: string): boolean => /^0x[0-9a-fA-F]{40}$/.test(v.trim());
