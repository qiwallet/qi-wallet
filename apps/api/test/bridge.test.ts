import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { createBridge, mapBridgeStatus, parseBridgeQuote, type BridgeQuoteRequest } from "../src/bridge";
import { ApiFailure } from "../src/routing";

const USER: Address = "0x18377963F664284213CEb9BE91909b28852657F4";
const REQUEST_ID = "0x1796798683b65452bd4dc32edbf7730f6b328d10c0aee6961ef4384f9aab5957";
const DEPOSIT_TO = "0x4cd00e387622c35bddb9b4c962c136462338bc31";
const request: BridgeQuoteRequest = { originChainId: 8453, amount: 10_000_000_000_000_000n, user: USER, recipient: USER };

// Shape of a live quote for 0.01 ETH from chain 8453, trimmed to the fields that are read.
function providerQuote(overrides: Record<string, unknown> = {}) {
  return {
    requestId: REQUEST_ID,
    steps: [
      {
        id: "deposit",
        kind: "transaction",
        requestId: REQUEST_ID,
        items: [{ status: "incomplete", data: { from: USER.toLowerCase(), to: DEPOSIT_TO, data: "0x49290c1c", value: "10000000000000000", chainId: 8453, gas: "32714" } }],
      },
    ],
    details: { currencyOut: { amount: "9983197821848411" }, timeEstimate: 1 },
    ...overrides,
  };
}

function stubFetch(status: number, body: unknown, seen: { url: string; init: RequestInit }[] = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}

describe("bridge quote parsing", () => {
  it("returns deposit steps, amount out and fee", () => {
    expect(parseBridgeQuote(providerQuote(), request)).toEqual({
      requestId: REQUEST_ID,
      steps: [{ chainId: 8453, to: "0x4cD00E387622C35bDDB9b4c962C136462338BC31", data: "0x49290c1c", value: "10000000000000000" }],
      amountOut: "9983197821848411",
      feeWei: "16802178151589",
      etaSeconds: 1,
    });
  });

  it("refuses routes that do not match the request", () => {
    const bad = [
      providerQuote({ steps: [] }),
      providerQuote({ steps: [{ kind: "signature", items: [{ data: {} }] }] }),
      providerQuote({ steps: [{ kind: "transaction", items: [{ data: { to: DEPOSIT_TO, data: "0x", value: "10000000000000000", chainId: 1 } }] }] }),
      providerQuote({ steps: [{ kind: "transaction", items: [{ data: { to: DEPOSIT_TO, data: "0x", value: "20000000000000000", chainId: 8453 } }] }] }),
      providerQuote({ steps: [{ kind: "transaction", items: [{ data: { to: "0x0000000000000000000000000000000000000000", data: "0x", value: "1", chainId: 8453 } }] }] }),
      providerQuote({ details: { currencyOut: { amount: "20000000000000000" } } }),
      providerQuote({ requestId: "nope", steps: [{ kind: "transaction", items: [{ data: { to: DEPOSIT_TO, data: "0x", value: "1", chainId: 8453 } }] }] }),
    ];
    for (const body of bad) expect(() => parseBridgeQuote(body, request)).toThrow(ApiFailure);
  });

  it("maps provider states to stable statuses", () => {
    expect(["waiting", "pending", "submitted", "success", "failure", "refund", "refunded", "odd", 7].map(mapBridgeStatus)).toEqual([
      "waiting",
      "pending",
      "pending",
      "success",
      "failed",
      "refunded",
      "refunded",
      "unknown",
      "unknown",
    ]);
  });
});

describe("bridge client", () => {
  it("uses the keyed endpoint only with a key", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    await createBridge({ apiUrl: "https://bridge.example/", apiKey: null, fetchImpl: stubFetch(200, providerQuote(), seen) }).quote(request);
    await createBridge({ apiUrl: "https://bridge.example", apiKey: "secret", fetchImpl: stubFetch(200, providerQuote(), seen) }).quote(request);
    expect(seen.map((s) => s.url)).toEqual(["https://bridge.example/quote/v2", "https://bridge.example/quote/v3"]);
    expect((seen[0]!.init.headers as Record<string, string>)["x-api-key"]).toBeUndefined();
    expect((seen[1]!.init.headers as Record<string, string>)["x-api-key"]).toBe("secret");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({
      user: USER,
      recipient: USER,
      originChainId: 8453,
      destinationChainId: 4663,
      originCurrency: "0x0000000000000000000000000000000000000000",
      destinationCurrency: "0x0000000000000000000000000000000000000000",
      amount: "10000000000000000",
      tradeType: "EXACT_INPUT",
    });
  });

  it("checks amount bounds before calling out and hides provider errors", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const bridge = (status: number, body: unknown) => createBridge({ apiUrl: "https://bridge.example", apiKey: null, fetchImpl: stubFetch(status, body, seen) });
    const codeOf = (p: Promise<unknown>) => p.then(() => "ok", (e: ApiFailure) => `${e.status}:${e.code}`);
    expect(await codeOf(bridge(200, {}).quote({ ...request, amount: 1n }))).toBe("400:error_amount_out_of_range");
    expect(await codeOf(bridge(200, {}).quote({ ...request, amount: 11n * 10n ** 18n }))).toBe("400:error_amount_out_of_range");
    expect(await codeOf(bridge(200, {}).quote({ ...request, originChainId: 1, amount: 15n * 10n ** 14n }))).toBe("400:error_amount_out_of_range");
    expect(seen).toHaveLength(0);
    const paramsOf = (p: Promise<unknown>) => p.then(() => null, (e: ApiFailure) => e.params);
    expect(await paramsOf(bridge(200, {}).quote({ ...request, originChainId: 1, amount: 15n * 10n ** 14n }))).toEqual({ min: "0.002", max: "10" });
    expect(await paramsOf(bridge(200, {}).quote({ ...request, amount: 1n }))).toEqual({ min: "0.001", max: "10" });
    expect(await codeOf(bridge(400, { message: "Provider says no", errorCode: "AMOUNT_TOO_LOW" }).quote(request))).toBe("400:error_amount_out_of_range");
    // The provider's own limit is unknown, so its refusal names no range.
    expect(await paramsOf(bridge(400, { message: "Provider says no", errorCode: "AMOUNT_TOO_LOW" }).quote(request))).toEqual({});
    expect(await codeOf(bridge(400, { message: "Invalid recipient", errorCode: "INVALID_ADDRESS" }).quote(request))).toBe("422:error_quote_unavailable");
    expect(await codeOf(bridge(500, {}).quote(request))).toBe("503:error_upstream_unavailable");
    const failing = createBridge({ apiUrl: "https://bridge.example", apiKey: null, fetchImpl: (async () => Promise.reject(new TypeError("fetch failed"))) as unknown as typeof fetch });
    expect(await codeOf(failing.quote(request))).toBe("503:error_upstream_unavailable");
  });

  it("reads status and transaction hashes", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const hash = `0x${"ab".repeat(32)}`;
    const bridge = createBridge({ apiUrl: "https://bridge.example", apiKey: null, fetchImpl: stubFetch(200, { status: "success", inTxHashes: [hash], txHashes: ["bad", hash] }, seen) });
    expect(await bridge.status(REQUEST_ID)).toEqual({ status: "success", originTx: hash, destinationTx: hash });
    expect(seen[0]!.url).toBe(`https://bridge.example/intents/status/v3?requestId=${REQUEST_ID}`);
    const unknown = createBridge({ apiUrl: "https://bridge.example", apiKey: null, fetchImpl: stubFetch(404, { message: "not found" }) });
    expect(await unknown.status(REQUEST_ID)).toEqual({ status: "unknown", originTx: null, destinationTx: null });
  });
});
