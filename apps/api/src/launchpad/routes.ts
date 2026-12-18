import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { TtlCache } from "../cache";
import { ADDRESS, apiError, limited, MAX_UINT128, toAddress, WEI, type FeatureRateLimits } from "../routing";
import type { LaunchpadApi, QuoteResponse } from "./types";

const QUOTE_TTL_MS = 3_000;

const TokensQuery = z.object({
  sort: z.enum(["new", "top", "movers"]).default("new"),
  q: z.string().trim().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

const TradeQuery = z.object({
  token: z.string().regex(ADDRESS),
  side: z.enum(["buy", "sell"]),
  amount: z
    .string()
    .regex(WEI)
    .transform((v) => BigInt(v))
    .refine((v) => v <= MAX_UINT128),
  slippageBps: z.coerce.number().int().min(0).max(5000).default(100),
});

const SwapQuery = TradeQuery.extend({ recipient: z.string().regex(ADDRESS) });
const TokenParams = z.object({ address: z.string().regex(ADDRESS) });
const CandlesQuery = z.object({ tf: z.enum(["5m", "1h", "1d"]).default("5m") });

export function registerLaunchpadRoutes(app: FastifyInstance, api: LaunchpadApi, limits: FeatureRateLimits): void {
  const quotes = new TtlCache<QuoteResponse>(QUOTE_TTL_MS);

  app.get("/api/launchpad/tokens", limited(limits.launchpad), async (request, reply) => {
    const query = TokensQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send(apiError("error_invalid_request"));
    await api.ready?.();
    return api.list(query.data);
  });

  app.get("/api/launchpad/token/:address", limited(limits.launchpad), async (request, reply) => {
    const params = TokenParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_address"));
    const detail = await api.detail(toAddress(params.data.address));
    return detail ?? reply.code(404).send(apiError("error_not_found"));
  });

  app.get("/api/launchpad/token/:address/candles", limited(limits.launchpad), async (request, reply) => {
    const params = TokenParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_address"));
    const query = CandlesQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send(apiError("error_invalid_request"));
    const candles = await api.candles(toAddress(params.data.address), query.data.tf);
    return candles ?? reply.code(404).send(apiError("error_not_found"));
  });

  // Same-origin images: the browser never contacts the host a logo was recorded with.
  app.get("/api/launchpad/logo/:address", limited(limits.logo), async (request, reply) => {
    const params = TokenParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_address"));
    const image = await api.logo(toAddress(params.data.address));
    if (!image) return reply.code(404).header("cache-control", "public, max-age=600").send(apiError("error_not_found"));
    return reply
      .header("content-type", image.type)
      .header("cache-control", "public, max-age=86400, immutable")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .send(image.body);
  });

  app.get("/api/launchpad/quote", limited(limits.quote), async (request, reply) => {
    const query = TradeQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send(apiError("error_invalid_request"));
    const { token, side, amount, slippageBps } = query.data;
    const tokenAddress = toAddress(token);
    return quotes.get(`${tokenAddress}:${side}:${amount}:${slippageBps}`, () => api.quote({ token: tokenAddress, side, amount, slippageBps }));
  });

  app.get("/api/launchpad/swap", limited(limits.swap), async (request, reply) => {
    const query = SwapQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send(apiError("error_invalid_request"));
    const { token, side, amount, slippageBps, recipient } = query.data;
    return api.swap({ token: toAddress(token), side, amount, slippageBps, recipient: toAddress(recipient) });
  });
}
