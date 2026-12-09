import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Hex } from "viem";
import { z } from "zod";
import { TtlCache } from "../cache";
import { ADDRESS, apiError, limited, toAddress, TX_HASH, type FeatureRateLimits } from "../routing";
import type { CampaignApi, CampaignResponse } from "./store";

const SUMMARY_TTL_MS = 5_000;

const AddressParams = z.object({ address: z.string().regex(ADDRESS) });
const ExportQuery = z.object({ round: z.coerce.number().int().positive().max(1_000_000) });
const RecordBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("trade"), hash: z.string().regex(TX_HASH) }),
  z.object({ kind: z.literal("bridge"), requestId: z.string().regex(TX_HASH) }),
]);

/** Constant-time check of a bearer token: both sides are hashed first, so lengths never leak. */
function bearerMatches(header: string | undefined, token: string): boolean {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const given = createHash("sha256").update(header.slice(7)).digest();
  const expected = createHash("sha256").update(token).digest();
  return timingSafeEqual(given, expected);
}

/**
 * Volume campaign routes. The payout export answers 404 unless an admin token is configured and
 * presented, so its existence is not advertised.
 */
export function registerCampaignRoutes(app: FastifyInstance, api: CampaignApi, limits: FeatureRateLimits, adminToken: string | null): void {
  const summary = new TtlCache<CampaignResponse>(SUMMARY_TTL_MS, 1);

  app.get("/api/campaign", limited(limits.campaign), async () => summary.get("summary", () => api.summary()));

  app.get("/api/campaign/export", limited(limits.campaign), async (request, reply) => {
    if (!adminToken || !bearerMatches(request.headers.authorization, adminToken)) return reply.code(404).send(apiError("error_not_found"));
    const query = ExportQuery.safeParse(request.query);
    if (!query.success) return reply.code(400).send(apiError("error_invalid_request"));
    const rows = await api.exportRound(query.data.round);
    return rows ?? reply.code(404).send(apiError("error_not_found"));
  });

  app.get("/api/campaign/:address", limited(limits.campaign), async (request, reply) => {
    const params = AddressParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_address"));
    return api.lookup(toAddress(params.data.address));
  });

  app.post("/api/campaign/record", limited(limits.campaignRecord), async (request, reply) => {
    const body = RecordBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send(apiError("error_invalid_request"));
    const record = body.data;
    return api.record(record.kind === "trade" ? { kind: "trade", hash: record.hash as Hex } : { kind: "bridge", requestId: record.requestId as Hex });
  });
}
