import { formatEther, getAddress, isAddress, type Address, type Hex } from "viem";
import { PRIMARY_CHAIN_ID } from "@qi/core";
import { ApiFailure } from "./routing";

export const BRIDGE_ORIGIN_CHAINS = [1, 42161, 8453, 10] as const;
export type BridgeOriginChain = (typeof BRIDGE_ORIGIN_CHAINS)[number];

const MILLI_ETH = 1_000_000_000_000_000n;
/** Smallest deposit per origin chain: below this the provider's fixed costs eat most of it. */
export const BRIDGE_MIN_WEI: Record<BridgeOriginChain, bigint> = { 1: 2n * MILLI_ETH, 42161: MILLI_ETH, 8453: MILLI_ETH, 10: MILLI_ETH };
export const BRIDGE_MAX_WEI = 10_000n * MILLI_ETH;

/** Refusal that names the accepted range for the origin chain, in ETH, so the client can show it. */
export function amountOutOfRange(originChainId: BridgeOriginChain): ApiFailure {
  return new ApiFailure(400, "error_amount_out_of_range", { min: formatEther(BRIDGE_MIN_WEI[originChainId]), max: formatEther(BRIDGE_MAX_WEI) });
}

export interface BridgeQuoteRequest {
  originChainId: BridgeOriginChain;
  amount: bigint;
  user: Address;
  recipient: Address;
}

export interface BridgeStep {
  chainId: number;
  to: Address;
  data: Hex;
  /** Wei as a decimal string. */
  value: string;
}

export interface BridgeQuoteResponse {
  requestId: Hex;
  steps: BridgeStep[];
  /** Wei expected on chain 4663, as a decimal string. */
  amountOut: string;
  /** Wei kept by the route (amount in minus amount out), as a decimal string; origin gas is extra. */
  feeWei: string;
  etaSeconds: number | null;
}

export type BridgeStatus = "waiting" | "pending" | "success" | "failed" | "refunded" | "unknown";

export interface BridgeStatusResponse {
  status: BridgeStatus;
  originTx: Hex | null;
  destinationTx: Hex | null;
}

export interface BridgeApi {
  quote(request: BridgeQuoteRequest): Promise<BridgeQuoteResponse>;
  status(requestId: Hex): Promise<BridgeStatusResponse>;
}

export interface BridgeOptions {
  apiUrl: string;
  /** With a key the keyed quote endpoint is used; without one, the public endpoint. */
  apiKey: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const NATIVE: Address = "0x0000000000000000000000000000000000000000";
const REQUEST_ID = /^0x[0-9a-fA-F]{64}$/;
const DIGITS = /^[0-9]{1,78}$/;
const HEX_DATA = /^0x([0-9a-fA-F]{2})*$/;

interface ProviderItem {
  data?: { to?: unknown; data?: unknown; value?: unknown; chainId?: unknown };
}

interface ProviderStep {
  kind?: unknown;
  requestId?: unknown;
  items?: ProviderItem[];
}

interface ProviderQuote {
  requestId?: unknown;
  steps?: unknown;
  details?: { currencyOut?: { amount?: unknown }; timeEstimate?: unknown };
  errorCode?: unknown;
}

interface ProviderStatus {
  status?: unknown;
  inTxHashes?: unknown;
  txHashes?: unknown;
}

const STATUS_MAP: Record<string, BridgeStatus> = {
  waiting: "waiting",
  pending: "pending",
  submitted: "pending",
  delayed: "pending",
  success: "success",
  failure: "failed",
  failed: "failed",
  refund: "refunded",
  refunded: "refunded",
};

export function mapBridgeStatus(value: unknown): BridgeStatus {
  return typeof value === "string" ? (STATUS_MAP[value.toLowerCase()] ?? "unknown") : "unknown";
}

function firstHash(value: unknown): Hex | null {
  if (!Array.isArray(value)) return null;
  const hash = value.find((v): v is string => typeof v === "string" && REQUEST_ID.test(v));
  return hash ? (hash as Hex) : null;
}

/** Turns the provider's quote into deposit transactions, refusing any route that does not match the request. */
export function parseBridgeQuote(body: ProviderQuote, request: BridgeQuoteRequest): BridgeQuoteResponse {
  const invalid = () => new ApiFailure(502, "error_upstream_unavailable");
  if (!Array.isArray(body.steps) || body.steps.length === 0) throw invalid();
  const steps: BridgeStep[] = [];
  let requestId: string | null = typeof body.requestId === "string" ? body.requestId : null;
  for (const step of body.steps as ProviderStep[]) {
    if (step.kind !== "transaction" || !Array.isArray(step.items) || step.items.length === 0) throw invalid();
    if (!requestId && typeof step.requestId === "string") requestId = step.requestId;
    for (const item of step.items) {
      const d = item.data;
      const chainId = typeof d?.chainId === "number" ? d.chainId : Number(d?.chainId);
      if (!d || typeof d.to !== "string" || !isAddress(d.to, { strict: false }) || typeof d.data !== "string" || !HEX_DATA.test(d.data)) throw invalid();
      if (chainId !== request.originChainId || typeof d.value !== "string" || !DIGITS.test(d.value) || BigInt(d.value) > request.amount) throw invalid();
      const to = getAddress(d.to.toLowerCase());
      if (to === NATIVE) throw invalid();
      steps.push({ chainId, to, data: d.data as Hex, value: d.value });
    }
  }
  const out = body.details?.currencyOut?.amount;
  if (!requestId || !REQUEST_ID.test(requestId) || typeof out !== "string" || !DIGITS.test(out)) throw invalid();
  const amountOut = BigInt(out);
  if (amountOut === 0n || amountOut > request.amount) throw invalid();
  const eta = body.details?.timeEstimate;
  return {
    requestId: requestId as Hex,
    steps,
    amountOut: amountOut.toString(),
    feeWei: (request.amount - amountOut).toString(),
    etaSeconds: typeof eta === "number" && Number.isFinite(eta) && eta >= 0 ? Math.round(eta) : null,
  };
}

/** Bridge quotes and status through an external bridge provider; its name and messages never reach a client. */
export function createBridge(options: BridgeOptions): BridgeApi {
  const base = options.apiUrl.replace(/\/+$/, "");
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const headers = (json: boolean): Record<string, string> => ({
    ...(json ? { "content-type": "application/json" } : {}),
    ...(options.apiKey ? { "x-api-key": options.apiKey } : {}),
  });

  async function call(path: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
    try {
      const response = await doFetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const body = (await response.json().catch(() => null)) as unknown;
      return { status: response.status, body };
    } catch {
      throw new ApiFailure(503, "error_upstream_unavailable");
    }
  }

  return {
    async quote(request) {
      if (request.amount < BRIDGE_MIN_WEI[request.originChainId] || request.amount > BRIDGE_MAX_WEI) throw amountOutOfRange(request.originChainId);
      const { status, body } = await call(`/quote/${options.apiKey ? "v3" : "v2"}`, {
        method: "POST",
        headers: headers(true),
        body: JSON.stringify({
          user: request.user,
          recipient: request.recipient,
          originChainId: request.originChainId,
          destinationChainId: PRIMARY_CHAIN_ID,
          originCurrency: NATIVE,
          destinationCurrency: NATIVE,
          amount: request.amount.toString(),
          tradeType: "EXACT_INPUT",
        }),
      });
      const quote = (body ?? {}) as ProviderQuote;
      if (status >= 500 || status === 429 || status === 401 || status === 403) throw new ApiFailure(503, "error_upstream_unavailable");
      if (status >= 400) {
        const code = typeof quote.errorCode === "string" ? quote.errorCode.toUpperCase() : "";
        // The provider's own limit is not known here, so this refusal carries no range.
        throw code.includes("AMOUNT") ? new ApiFailure(400, "error_amount_out_of_range") : new ApiFailure(422, "error_quote_unavailable");
      }
      return parseBridgeQuote(quote, request);
    },

    async status(requestId) {
      const { status, body } = await call(`/intents/status/v3?requestId=${encodeURIComponent(requestId)}`, { method: "GET", headers: headers(false) });
      if (status >= 500 || status === 429) throw new ApiFailure(503, "error_upstream_unavailable");
      const s = (status >= 400 ? {} : (body ?? {})) as ProviderStatus;
      return { status: mapBridgeStatus(s.status), originTx: firstHash(s.inTxHashes), destinationTx: firstHash(s.txHashes) };
    },
  };
}
