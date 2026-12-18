import { PassThrough } from "node:stream";
import type { FastifyInstance } from "fastify";
import type { Address } from "viem";
import { z } from "zod";
import type { RiskEngine } from "@qi/risk-engine";
import type { LaunchpadApi, TokenSummary } from "../launchpad/types";
import type { PriceApi } from "../price";
import { apiError, limited, toAddress } from "../routing";
import { contextBlock, MIND_BRIEF, refusal, type ContextCheck, type ContextToken, type MindContext } from "./prompt";
import { streamAnswer, type InputMessage, type MindEvent, type ProviderOptions } from "./provider";

export interface MindOptions extends ProviderOptions {
  /** Questions per minute per client. */
  rateLimit: number;
  /** Questions per UTC day per client. */
  dailyPerClient: number;
  /** Spend cap per UTC day across all clients, in USD; questions past it answer 503 until the next day. */
  dailyBudgetUsd: number;
  maxConcurrent?: number;
  timeoutMs?: number;
}

export interface MindDeps {
  price: PriceApi;
  launchpad: LaunchpadApi;
  riskEngine: RiskEngine;
}

/** The endpoint reports cost in units of 1e-10 USD. */
const TICKS_PER_USD = 10_000_000_000;
const MAX_MESSAGES = 24;
const MAX_MESSAGE_CHARS = 8_000;
const MAX_QUESTION_CHARS = 2_000;
/** History sent upstream: the latest turns that fit in this many characters. */
const HISTORY_CHARS = 16_000;
const HISTORY_TURNS = 12;
const CHECK_TIMEOUT_MS = 6_000;
const PING_MS = 15_000;
const MAX_TRACKED_CLIENTS = 100_000;
const ADDRESS_IN_TEXT = /0x[0-9a-fA-F]{40}/g;
/** Quantum Check codes that mean the address holds no token contract. */
const ACCOUNT_CODES = new Set(["check_no_code", "check_delegated_account"]);

const Message = z.object({ role: z.enum(["user", "assistant"]), text: z.string().trim().min(1).max(MAX_MESSAGE_CHARS) });
const Body = z.object({ messages: z.array(Message).min(1).max(MAX_MESSAGES) });

/** Daily counters, reset at 00:00 UTC. */
export class MindLedger {
  private day = "";
  private spent = 0;
  private readonly asked = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  private roll(): void {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (day === this.day) return;
    this.day = day;
    this.spent = 0;
    this.asked.clear();
  }

  overBudget(budgetUsd: number): boolean {
    this.roll();
    return this.spent >= budgetUsd * TICKS_PER_USD;
  }

  /** Counts one question for the client; false when the client already used its daily allowance. */
  take(client: string, perDay: number): boolean {
    this.roll();
    const used = this.asked.get(client) ?? 0;
    if (used >= perDay) return false;
    if (this.asked.size >= MAX_TRACKED_CLIENTS) this.asked.clear();
    this.asked.set(client, used + 1);
    return true;
  }

  spend(ticks: number): void {
    this.roll();
    this.spent += Math.max(0, ticks);
  }
}

async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([promise.catch(() => null), new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

function contextToken(t: TokenSummary, ethUsd: number | null): ContextToken {
  const progress = t.stage === "curve" && t.curveProgress !== null ? ` ${Math.round(t.curveProgress)}%` : "";
  return {
    symbol: t.symbol,
    name: t.name,
    address: t.address,
    priceUsd: t.priceEth !== null && ethUsd !== null ? t.priceEth * ethUsd : null,
    marketCapUsd: t.marketCapEth !== null && ethUsd !== null ? t.marketCapEth * ethUsd : null,
    change1h: t.change1h,
    stage: `${t.stage}${progress}`,
  };
}

async function checkAddress(address: Address, deps: MindDeps, ethUsd: number | null): Promise<ContextCheck> {
  const detail = await deps.launchpad.detail(address);
  const token = detail ? contextToken(detail, ethUsd) : null;
  const verdict = await within(deps.riskEngine.checkToken(address), CHECK_TIMEOUT_MS);
  if (!verdict) return { address, label: detail?.symbol ?? "", verdict: "unavailable", reasons: [], token };
  if (!detail && verdict.checks.some((c) => ACCOUNT_CODES.has(c.code) && c.status !== "pass")) return { address, label: "", verdict: "wallet", reasons: [], token: null };
  return { address, label: detail?.symbol ?? verdict.token.symbol ?? "", verdict: verdict.verdict, reasons: verdict.reasons.slice(0, 6), token };
}

export async function buildContext(question: string, deps: MindDeps, now: Date): Promise<MindContext> {
  await Promise.all([deps.price.ensure?.(), deps.launchpad.ready?.()]);
  const ethUsd = deps.price.eth().ethUsd;
  const list = (sort: "top" | "movers", limit: number): ContextToken[] => {
    try {
      return deps.launchpad.list({ sort, limit, offset: 0 }).tokens.map((t) => contextToken(t, ethUsd));
    } catch {
      return [];
    }
  };
  const addresses = [...new Set((question.match(ADDRESS_IN_TEXT) ?? []).map((a) => a.toLowerCase()))].slice(0, 2);
  const checks = await Promise.all(addresses.map((a) => checkAddress(toAddress(a), deps, ethUsd)));
  return { now, ethUsd, top: list("top", 6), movers: list("movers", 5).filter((t) => t.change1h !== null), checks };
}

/** The latest turns that fit the history budget, oldest first, always ending with the question. */
export function trimHistory(messages: readonly { role: "user" | "assistant"; text: string }[]): InputMessage[] {
  const out: InputMessage[] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0 && out.length < HISTORY_TURNS; i--) {
    const m = messages[i]!;
    chars += m.text.length;
    if (out.length > 0 && chars > HISTORY_CHARS) break;
    out.unshift({ role: m.role, content: m.text });
  }
  while (out.length > 1 && out[0]!.role !== "user") out.shift();
  return out;
}

/**
 * GET /api/mind tells the app whether chat is on. POST /api/mind/chat streams one answer as
 * server-sent events, each `data:` line a MindEvent. Question text is never logged.
 */
export function registerMindRoutes(app: FastifyInstance, options: MindOptions | null, deps: MindDeps, now: () => number = Date.now): void {
  app.get("/api/mind", async () => ({ chat: options !== null }));
  if (!options) return;

  const ledger = new MindLedger(now);
  const maxConcurrent = options.maxConcurrent ?? 8;
  const timeoutMs = options.timeoutMs ?? 120_000;
  let active = 0;

  app.post("/api/mind/chat", limited(options.rateLimit), async (request, reply) => {
    const body = Body.safeParse(request.body);
    const question = body.success ? body.data.messages.at(-1) : undefined;
    if (!body.success || !question || question.role !== "user" || question.text.length > MAX_QUESTION_CHARS) {
      return reply.code(400).send(apiError("error_invalid_request"));
    }
    if (active >= maxConcurrent) return reply.code(429).send(apiError("error_rate_limited"));
    if (ledger.overBudget(options.dailyBudgetUsd)) return reply.code(503).send(apiError("error_upstream_unavailable"));
    if (!ledger.take(request.ip, options.dailyPerClient)) return reply.code(429).send(apiError("error_rate_limited"));

    active++;
    const controller = new AbortController();
    const stream = new PassThrough();
    const send = (event: MindEvent): void => {
      if (!stream.writableEnded) stream.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const ping = setInterval(() => {
      if (!stream.writableEnded) stream.write(": ping\n\n");
    }, PING_MS);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    reply.raw.on("close", () => controller.abort());

    void (async () => {
      let ended = false;
      let wrote = false;
      let searches = 0;
      let costTicks: number | null = null;
      try {
        const context = await buildContext(question.text, deps, new Date(now()));
        const input: InputMessage[] = [{ role: "system", content: MIND_BRIEF }, { role: "system", content: contextBlock(context) }, ...trimHistory(body.data.messages)];
        const answer = streamAnswer(options, input, controller.signal);
        for (;;) {
          const step = await answer.next();
          if (step.done) {
            costTicks = step.value.costTicks;
            searches = step.value.searches;
            break;
          }
          if (step.value.type === "refused") {
            send({ type: "text", delta: refusal(question.text) });
            send({ type: "done" });
            wrote = true;
            ended = true;
            continue;
          }
          if (step.value.type === "text") wrote = true;
          if (step.value.type === "done" || step.value.type === "error") ended = true;
          send(step.value);
        }
      } catch {
        // Context reads fail soft; anything else ends the answer below.
      } finally {
        if (!ended && !controller.signal.aborted) send(wrote ? { type: "done" } : { type: "error", code: "error_upstream_unavailable" });
        if (!ended && controller.signal.aborted && wrote) send({ type: "done" });
        if (costTicks !== null) ledger.spend(costTicks);
        clearInterval(ping);
        clearTimeout(timer);
        active--;
        stream.end();
        request.log.info({ route: "/api/mind/chat", searches, costUsd: costTicks === null ? null : Math.round((costTicks / TICKS_PER_USD) * 10_000) / 10_000 }, "mind answer");
      }
    })();

    return reply
      .header("content-type", "text/event-stream; charset=utf-8")
      .header("cache-control", "no-store")
      .header("x-accel-buffering", "no")
      .send(stream);
  });
}
