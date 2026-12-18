import { existsSync } from "node:fs";
import { join } from "node:path";
import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { z } from "zod";
import { evaluateRequest, REQUEST_KINDS, type FirewallRequest } from "@qi/core";
import type { RadarReport } from "@qi/radar";
import { FRESH_MIN_AGE_MS, type TokenVerdict } from "@qi/risk-engine";
import pkg from "../package.json" with { type: "json" };
import { TtlCache } from "./cache";
import { registerCampaignRoutes } from "./campaign/routes";
import { registerFeatureRoutes } from "./feature-routes";
import { registerLaunchpadRoutes } from "./launchpad/routes";
import { registerMindRoutes, type MindOptions } from "./mind/routes";
import { registerRpcProxy, type RpcProxyOptions } from "./rpc-proxy";
import { ADDRESS, ApiFailure, apiError, DEFAULT_FEATURE_LIMITS, limited, type FeatureRateLimits } from "./routing";
import type { Services } from "./services";
import { backgroundActive, needsReaders, touchActivity } from "./activity";

export interface AppOptions {
  services: Services;
  radarRateLimit: number;
  decodeRateLimit: number;
  trustProxy: number;
  webDist: string | null;
  logger?: FastifyBaseLogger;
  featureRateLimits?: Partial<FeatureRateLimits>;
  /** Unlocks the campaign payout export; without it the export answers 404. */
  campaignAdminToken?: string | null;
  /** Public host name; requests for www.<host> or a *.up.railway.app address redirect to it. */
  canonicalHost?: string | null;
  /** Wallet JSON-RPC proxy at POST /api/rpc/:chainId; off when unset. */
  rpcProxy?: RpcProxyOptions;
  /** Qi Mind chat at POST /api/mind/chat; off when unset. */
  mind?: MindOptions | null;
}

const AddressParams = z.object({ address: z.string().regex(ADDRESS) });
/** `fresh=1` asks for a new scan instead of the cached verdict. */
const TokenQuery = z.object({ fresh: z.enum(["1", "true"]).optional() });

const DecodeBody = z.object({
  kind: z.enum(REQUEST_KINDS),
  payload: z.unknown(),
  context: z.object({
    chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    from: z.string().regex(ADDRESS).optional(),
    origin: z.string().max(2048).optional(),
    mode: z.enum(["strict", "normal"]).default("strict"),
    addressBook: z
      .array(
        z.object({
          address: z.string().regex(ADDRESS),
          addedAt: z.union([z.number().nonnegative(), z.string().max(64)]),
          kind: z.enum(["recipient", "contract"]).optional(),
          label: z.string().max(64).optional(),
        }),
      )
      .max(500)
      .default([]),
  }),
});

const HEALTH_TTL_MS = 15_000;
const RESPONSE_TTL_MS = 60_000;

/**
 * Policy for the web app. Every script, style, font, manifest and fetch is same-origin (chain reads
 * go through this api; wallets are injected extensions). Token logos fall back to their recorded
 * https address, so images allow any https origin.
 */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join("; ");

/** JSON answers are never rendered as documents. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'";

/** Where a request should go instead, or null when its host is already the public one. */
export function canonicalRedirect(canonicalHost: string | null | undefined, host: string | undefined, url: string): string | null {
  if (!canonicalHost || !host || url === "/api/health" || url.startsWith("/api/health?")) return null;
  const name = host.toLowerCase().replace(/:\d+$/, "");
  if (name === canonicalHost) return null;
  if (name !== `www.${canonicalHost}` && !name.endsWith(".up.railway.app")) return null;
  return `https://${canonicalHost}${url.startsWith("/") ? url : `/${url}`}`;
}

const isApiUrl = (url: string): boolean => url === "/api" || url.startsWith("/api/") || url.startsWith("/api?");

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([promise.catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const hops = options.trustProxy;
  const common = {
    logController: new LogController({ disableRequestLogging: true }),
    // Trust only the platform's own proxy hops, so a client cannot pick its rate-limit key.
    trustProxy: hops > 0 ? (_address: string, hop: number) => hop < hops : false,
    bodyLimit: 256 * 1024,
  };
  const app: FastifyInstance = options.logger ? Fastify({ ...common, loggerInstance: options.logger }) : Fastify({ ...common, logger: false });

  // One public address: www and the platform address move permanently to the canonical host.
  // GET and HEAD get 301; other methods 308 so a body is never replayed as a GET.
  const canonicalHost = options.canonicalHost ?? null;
  if (canonicalHost) {
    app.addHook("onRequest", async (request, reply) => {
      const target = canonicalRedirect(canonicalHost, request.headers.host, request.url);
      if (!target) return;
      return reply.code(request.method === "GET" || request.method === "HEAD" ? 301 : 308).header("location", target).send();
    });
  }

  // Requests that need launchpad data keep the background chain readers awake (activity.ts).
  app.addHook("onRequest", async (request) => {
    if (needsReaders(request.url)) touchActivity();
  });

  // Route pattern, status and duration only: never the URL, which carries the checked address.
  app.addHook("onResponse", async (request, reply) => {
    request.log.info({ route: request.routeOptions.url ?? "unmatched", method: request.method, status: reply.statusCode, ms: Math.round(reply.elapsedTime) }, "request");
  });

  // Security headers on every answer: the app shell, static files and the api. A route that sets its
  // own policy (the logo proxy) keeps it. The referrer policy stays at no-referrer, stricter than
  // strict-origin-when-cross-origin, so fallback logo hosts never learn which page asked.
  app.addHook("onSend", async (request, reply) => {
    const api = isApiUrl(request.url);
    reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-frame-options", "DENY");
    if (!reply.hasHeader("content-security-policy")) reply.header("content-security-policy", api ? API_CSP : APP_CSP);
    if (api && !reply.hasHeader("cache-control")) reply.header("cache-control", "no-store");
  });

  app.setErrorHandler((error: { statusCode?: number; code?: string; name?: string }, request, reply) => {
    if (error instanceof ApiFailure) return reply.code(error.status).send(apiError(error.code, error.params));
    const status = typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
    if (status === 429) return reply.code(429).send(apiError("error_rate_limited"));
    if (status >= 500) request.log.error({ route: request.routeOptions.url ?? "unmatched", kind: error.code ?? error.name ?? "error" }, "request failed");
    return reply.code(status).send(apiError(status >= 500 ? "error_internal" : "error_invalid_request"));
  });

  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_request, context) => ({ statusCode: context.statusCode, ...apiError("error_rate_limited") }),
  });

  const radarCache = new TtlCache<RadarReport>(RESPONSE_TTL_MS);
  const tokenCache = new TtlCache<TokenVerdict>(RESPONSE_TTL_MS);
  let health: { at: number; value: Promise<Record<string, { ok: boolean; block: number | null }>> } | null = null;

  // The platform polls this route around the clock, so it reads the chains only while the app is in
  // use; otherwise it answers with the last reading. Any steady outbound call would keep an idle
  // server from sleeping.
  app.get("/api/health", async () => {
    const t = Date.now();
    if (backgroundActive(t) && (!health || t - health.at > HEALTH_TTL_MS)) {
      health = {
        at: t,
        value: Promise.all(
          options.services.health.map(async ({ chainId, client }) => {
            const block = await withTimeout(client.getBlockNumber(), 3000);
            return [String(chainId), { ok: block !== null, block: block === null ? null : Number(block) }] as const;
          }),
        ).then((entries) => Object.fromEntries(entries)),
      };
    }
    const chains = health ? await health.value : {};
    const primary = chains["4663"];
    return { ok: primary ? primary.ok : true, version: pkg.version, chains, launchpad: options.services.launchpad.health() };
  });

  app.get("/api/radar/:address", limited(options.radarRateLimit), async (request, reply) => {
    const params = AddressParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_address"));
    return radarCache.get(params.data.address, () => options.services.radar.check(params.data.address as `0x${string}`));
  });

  app.get("/api/token/:address", limited(options.radarRateLimit), async (request, reply) => {
    const params = AddressParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send(apiError("error_invalid_address"));
    const fresh = TokenQuery.safeParse(request.query).data?.fresh !== undefined;
    const address = params.data.address as `0x${string}`;
    return tokenCache.get(address, () => options.services.riskEngine.checkToken(address, { fresh }), fresh ? FRESH_MIN_AGE_MS : undefined);
  });

  app.post("/api/decode", limited(options.decodeRateLimit), async (request, reply) => {
    const body = DecodeBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send(apiError("error_invalid_request"));
    return evaluateRequest(body.data as FirewallRequest);
  });

  if (options.rpcProxy) registerRpcProxy(app, options.rpcProxy);

  const featureLimits: FeatureRateLimits = { ...DEFAULT_FEATURE_LIMITS, ...options.featureRateLimits };
  registerLaunchpadRoutes(app, options.services.launchpad, featureLimits);
  registerFeatureRoutes(app, options.services, featureLimits);
  registerCampaignRoutes(app, options.services.campaign, featureLimits, options.campaignAdminToken ?? null);
  registerMindRoutes(app, options.mind ?? null, options.services);

  const webDist = options.webDist;
  const hasWeb = webDist !== null && existsSync(join(webDist, "index.html"));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webDist,
      prefix: "/",
      setHeaders: (res, filePath) => {
        const hashed = /[\\/]assets[\\/]/.test(filePath);
        res.header("cache-control", hashed ? "public, max-age=31536000, immutable" : "no-cache");
      },
    });
  }

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/") || request.url === "/api" || !hasWeb || (request.method !== "GET" && request.method !== "HEAD")) {
      return reply.code(404).send(apiError("error_not_found"));
    }
    return reply.header("cache-control", "no-cache").sendFile("index.html");
  });

  return app;
}
