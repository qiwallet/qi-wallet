export class SourceError extends Error {
  override readonly name = "SourceError";
  constructor(
    readonly kind: "http" | "rate" | "rpc" | "timeout" | "parse" | "range",
    message: string,
  ) {
    super(message);
  }
}

function combine(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

/** JSON over fetch with a hard timeout. Error messages never contain the request URL. */
export async function fetchJson(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: combine(timeoutMs, signal) });
  } catch (error) {
    const aborted = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new SourceError(aborted ? "timeout" : "http", aborted ? "timeout" : "network");
  }
  if (response.status === 429) throw new SourceError("rate", "rate limited");
  if (!response.ok) throw new SourceError("http", `status ${response.status}`);
  try {
    return (await response.json()) as unknown;
  } catch {
    throw new SourceError("parse", "invalid json");
  }
}

let rpcId = 0;

export async function jsonRpc(url: string, method: string, params: unknown[], timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  rpcId += 1;
  const body = await fetchJson(
    url,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method, params }),
    },
    timeoutMs,
    signal,
  );
  if (typeof body !== "object" || body === null) throw new SourceError("parse", "rpc body");
  const record = body as { result?: unknown; error?: { message?: unknown } };
  if (record.error) {
    const message = typeof record.error.message === "string" ? record.error.message : "rpc error";
    if (/rate limit|too many requests|request limit/i.test(message)) throw new SourceError("rate", "rate limited");
    const tooWide = /range|limit|exceed|archive|narrow/i.test(message);
    throw new SourceError(tooWide ? "range" : "rpc", tooWide ? "range refused" : "rpc error");
  }
  return record.result;
}
