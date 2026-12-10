import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pino from "pino";
import { buildApp } from "./app";
import { loadConfig } from "./env";
import { createServices } from "./services";

const config = loadConfig();
const logger = pino({ level: config.logLevel, base: { service: "api" } });

// Both src/main.ts and the bundled dist/server.mjs sit one level below apps/api.
const here = dirname(fileURLToPath(import.meta.url));
const webDist = config.webDist ?? resolve(here, "../../web/dist");

const runtime = createServices(config, logger);
const app = await buildApp({
  services: runtime.services,
  radarRateLimit: config.radarRateLimit,
  decodeRateLimit: config.decodeRateLimit,
  trustProxy: config.trustProxy,
  webDist,
  logger,
  campaignAdminToken: config.campaignAdminToken,
  canonicalHost: config.canonicalHost,
  rpcProxy: config.rpcProxy,
  mind: config.mind,
});

const shutdown = (signal: string): void => {
  logger.info({ signal }, "shutting down");
  Promise.all([runtime.stop(), app.close()]).then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

await app.listen({ port: config.port, host: config.host });
logger.info({ port: config.port, chains: config.radarChains.map((c) => c.chain.chainId) }, "listening");
runtime.start();
