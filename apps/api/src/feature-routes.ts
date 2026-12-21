import type { FastifyInstance } from "fastify";
import type { Address, Hex } from "viem";
import { z } from "zod";
import { BRIDGE_ORIGIN_CHAINS, type BridgeApi, type BridgeStatusResponse } from "./bridge";
import { SwrCache, TtlCache } from "./cache";
import type { LiveApi } from "./live";
import type { EthPriceResponse, PriceApi } from "./price";
import { REFERRAL_CODE, type LeaderboardResponse, type ReferralApi } from "./referral";
import { ADDRESS, apiError, limited, toAddress, TX_HASH, WEI, type FeatureRateLimits } from "./routing";
import type { StealthApi } from "./stealth";
import type { VaultKeysApi } from "./vault-keys";
import type { BalancesResponse, TokenBalanceResponse, TxStatusResponse, WalletApi } from "./wallet";

/** Balances are served from memory for 60 s, then served stale while one background read refreshes them. */
const BALANCES_FRESH_MS = 60_000;
const BALANCES_MAX_STALE_MS = 10 * 60_000;
const BALANCES_MAX_ENTRIES = 2_000;
/** `fresh=1` (after a trade) waits for a new read once the cached one is this old. */
const BALANCES_FRESH_AFTER_MS = 5_000;
const TOKEN_BALANCE_TTL_MS = 5_000;
/** Most tokens a balances request may add on top of the balance list. */
export const MAX_EXTRA_TOKENS = 50;
const TX_TTL_MS = 2_000;
const BRIDGE_STATUS_TTL_MS = 3_000;
const LEADERBOARD_TTL_MS = 10_000;
const PRICE_TTL_MS = 15_000;

const AddressParams = z.object({ address: z.string().regex(ADDRESS) });
const StealthQuery = z.object({ after: z.coerce.number().int().min(0).max(1e9).default(0) });
const HashParams = z.object({ hash: z.string().regex(TX_HASH) });
const RequestIdParams = z.object({ requestId: z.string().regex(TX_HASH) });
const TokenBalanceParams = z.object({ address: z.string().regex(ADDRESS), token: z.string().regex(ADDRESS) });

const BalancesQuery = z.object({
  /** Comma-separated token addresses checked whatever their rank; duplicates dropped, the first 50 kept. */
  tokens: z
    .string()
    .max(4096)
    .transform((v) => v.split(",").map((s) => s.trim()).filter((s) => s !== ""))
    .pipe(z.array(z.string().regex(ADDRESS)).max(100))
    .optional(),
  fresh: z.enum(["1", "true"]).optional(),
});

/** Checksummed, deduplicated and sorted, so the same set always shares one cache entry. */
function extraTokens(list: readonly string[] | undefined): Address[] {
  const unique = [...new Set((list ?? []).map(toAddress))].slice(0, MAX_EXTRA_TOKENS);
  return unique.sort();
}

const BridgeQuoteBody = z.object({
  originChainId: z.literal(BRIDGE_ORIGIN_CHAINS),
  amount: z
    .string()
    .regex(WEI)
    .transform((v) => BigInt(v)),
  user: z.string().regex(ADDRESS),
  recipient: z.string().regex(ADDRESS).optional(),
});

const ClaimBody = z.object({
  code: z.string().trim().toLowerCase().regex(REFERRAL_CODE),
  address: z.string().regex(ADDRESS),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130,4096}$/),
});

const RegisterBody = z.object({ address: z.string().regex(ADDRESS) });

export interface FeatureServices {
  live: LiveApi;
  stealth: StealthApi;
  vaultKeys: VaultKeysApi;
  wallet: WalletApi;
  bridge: BridgeApi;
  referrals: ReferralApi;
  price: PriceApi;
}

export function registerFeatureRoutes(app: FastifyInstance, services: FeatureServices, limits: FeatureRateLimits): void {
  const balances = new SwrCache<BalancesResponse>(BALANCES_FRESH_MS, BALANCES_MAX_STALE_MS, BALANCES_MAX_ENTRIES);
  const tokenBalances = new TtlCache<TokenBalanceResponse>(TOKEN_BALANCE_TTL_MS);
  const receipts = new TtlCache<TxStatusResponse>(TX_TTL_MS);
  const bridgeStatus = new TtlCache<BridgeStatusResponse>(BRIDGE_STATUS_TTL_MS);
  const leaderboard = new TtlCache<LeaderboardResponse>(LEADERBOARD_TTL_MS, 1);
  const ethPrice = new TtlCache<EthPriceResponse>(PRICE_TTL_MS, 1);

  app.get("/api/live", limited(limits.live), async () => services.live.snapshot());

  app.get("/api/stealth/announcements", limited(limits.stealth), async (request, reply) => {
    const query = StealthQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send(apiError("error_invalid_request"));
    return services.stealth.announcements(query.data.after);
  });

  app.get("/api/vault/:owner/keys", limited(limits.vaultKeys), async (request, reply) => {
    const owner = (request.params as { owner?: string }).owner ?? "";
    if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) return reply.code(400).send(apiError("error_invalid_address"));
    return services.vaultKeys.keys(owner.toLowerCase() as `0x${string}`);
  });

  app.get("/api/price/eth", limited(limits.price), async () =>
    ethPrice.get("eth", async () => {
      await services.price.ensure?.();
      return services.price.eth();
    }),
  );

  app.get("/api/wallet/:address/balances", limited(limits.wallet), async (request, reply) => {
    const params = AddressParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_address"));
    const query = BalancesQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send(apiError("error_invalid_request"));
    const owner = toAddress(params.data.address);
    const extra = extraTokens(query.data.tokens);
    const key = extra.length > 0 ? `${owner}|${extra.join(",")}` : owner;
    return balances.get(key, () => services.wallet.balances(owner, extra), query.data.fresh ? BALANCES_FRESH_AFTER_MS : undefined);
  });

  app.get("/api/wallet/:address/balance/:token", limited(limits.wallet), async (request, reply) => {
    const params = TokenBalanceParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_address"));
    const owner = toAddress(params.data.address);
    const token = toAddress(params.data.token);
    return tokenBalances.get(`${owner}|${token}`, () => services.wallet.tokenBalance(owner, token));
  });

  app.get("/api/tx/:hash", limited(limits.tx), async (request, reply) => {
    const params = HashParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_request"));
    const hash = params.data.hash.toLowerCase() as Hex;
    return receipts.get(hash, () => services.wallet.txStatus(hash));
  });

  app.post("/api/bridge/quote", limited(limits.bridgeQuote), async (request, reply) => {
    const body = BridgeQuoteBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send(apiError("error_invalid_request"));
    const user = toAddress(body.data.user);
    return services.bridge.quote({
      originChainId: body.data.originChainId,
      amount: body.data.amount,
      user,
      recipient: body.data.recipient ? toAddress(body.data.recipient) : user,
    });
  });

  app.get("/api/bridge/status/:requestId", limited(limits.bridgeStatus), async (request, reply) => {
    const params = RequestIdParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_request"));
    const requestId = params.data.requestId.toLowerCase() as Hex;
    return bridgeStatus.get(requestId, () => services.bridge.status(requestId));
  });

  app.get("/api/referral/leaderboard", limited(limits.referral), async () => leaderboard.get("top", () => services.referrals.leaderboard()));

  app.get("/api/referral/:address", limited(limits.referral), async (request, reply) => {
    const params = AddressParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_address"));
    return services.referrals.lookup(toAddress(params.data.address));
  });

  // Creating a code is a write, so it is a POST with the stricter write limit; the GET above never creates one.
  app.post("/api/referral/register", limited(limits.referralClaim), async (request, reply) => {
    const body = RegisterBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send(apiError("error_invalid_address"));
    return services.referrals.register(toAddress(body.data.address));
  });

  app.post("/api/referral/claim", limited(limits.referralClaim), async (request, reply) => {
    const body = ClaimBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send(apiError("error_invalid_request"));
    return services.referrals.claim({ code: body.data.code, address: toAddress(body.data.address), signature: body.data.signature as Hex });
  });
}
