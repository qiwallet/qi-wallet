/**
 * Streaming client for the Qi Mind model endpoint. The endpoint speaks the Responses wire format
 * over server-sent events; which provider, model and server-side tools sit behind it is set in the
 * environment only.
 */

export type SearchSource = "social" | "web";

/**
 * `think` marks a reasoning step without its text: the model's own summaries can paraphrase the
 * brief, so they never leave the server. `refused` is internal: the route turns it into the standard
 * refusal and never forwards it.
 */
export type MindEvent =
  | { type: "think" }
  | { type: "refused" }
  | { type: "search"; source: SearchSource; query: string }
  | { type: "text"; delta: string }
  | { type: "source"; url: string }
  | { type: "done" }
  | { type: "error"; code: "error_upstream_unavailable" };

export interface MindUsage {
  /** Cost reported by the endpoint, in its own unit (1e-10 USD); null when not reported. */
  costTicks: number | null;
  searches: number;
}

export interface ProviderOptions {
  /** Base URL, for example https://host/v1; the client posts to `${url}/responses`. */
  url: string;
  apiKey: string;
  model: string;
  /** Server-side tool types the model may call (searches). */
  tools: readonly string[];
  maxOutputTokens: number;
  /** Reasoning effort sent to the model when set. */
  reasoningEffort?: "low" | "medium" | "high" | null;
  /** Upper bound on server-side tool calls per answer, sent when set. */
  maxToolCalls?: number | null;
  fetchImpl?: typeof fetch;
}

export type InputMessage = { role: "system" | "user" | "assistant"; content: string };

const MAX_QUERY_CHARS = 120;

/** Server tools named like `x_*` read public social posts; every other search reads the web. */
export function searchSource(name: string): SearchSource {
  return /^x_/i.test(name) ? "social" : "web";
}

function queryOf(rawInput: unknown): string {
  if (typeof rawInput !== "string" || !rawInput) return "";
  try {
    const parsed = JSON.parse(rawInput) as Record<string, unknown>;
    const q = parsed.query ?? parsed.q ?? parsed.keywords;
    return typeof q === "string" ? q.slice(0, MAX_QUERY_CHARS) : "";
  } catch {
    return "";
  }
}

/** Splits an SSE byte stream into the JSON payloads of its `data:` lines. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, cut).replace(/\r$/, "");
        buffer = buffer.slice(cut + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        try {
          yield JSON.parse(data) as unknown;
        } catch {
          // A malformed line is skipped; the stream's end still settles the answer.
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

type Item = { type?: string; name?: string; input?: unknown; action?: { query?: unknown } };
type StreamEvent = {
  type?: string;
  delta?: unknown;
  item?: Item;
  annotation?: { type?: string; url?: unknown };
  response?: { usage?: { cost_in_usd_ticks?: unknown } };
};

/**
 * Streams one answer as MindEvents and returns the usage. Never throws for an upstream failure: it
 * yields an error event instead, so the route always ends its stream cleanly.
 */
export async function* streamAnswer(options: ProviderOptions, input: readonly InputMessage[], signal: AbortSignal): AsyncGenerator<MindEvent, MindUsage> {
  const usage: MindUsage = { costTicks: null, searches: 0 };
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${options.url.replace(/\/+$/, "")}/responses`, {
      method: "POST",
      signal,
      headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({
        model: options.model,
        stream: true,
        store: false,
        max_output_tokens: options.maxOutputTokens,
        input,
        ...(options.tools.length > 0 ? { tools: options.tools.map((type) => ({ type })) } : {}),
        ...(options.tools.length > 0 && options.maxToolCalls ? { max_tool_calls: options.maxToolCalls } : {}),
        ...(options.reasoningEffort ? { reasoning: { effort: options.reasoningEffort } } : {}),
      }),
    });
  } catch {
    if (!signal.aborted) yield { type: "error", code: "error_upstream_unavailable" };
    return usage;
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    // The endpoint's own safety filter answers 403 to requests it will not serve, such as asking
    // for the instructions; those get the standard refusal instead of an error.
    yield response.status === 403 ? { type: "refused" } : { type: "error", code: "error_upstream_unavailable" };
    return usage;
  }

  const seen = new Set<string>();
  let wrote = false;
  let finished = false;
  try {
    for await (const raw of sseData(response.body)) {
      const event = raw as StreamEvent;
      switch (event.type) {
        case "response.reasoning_summary_text.done":
          yield { type: "think" };
          break;
        case "response.output_item.done": {
          const item = event.item;
          if (!item) break;
          if (item.type === "custom_tool_call" && typeof item.name === "string") {
            usage.searches++;
            yield { type: "search", source: searchSource(item.name), query: queryOf(item.input) };
          } else if (item.type === "web_search_call") {
            usage.searches++;
            yield { type: "search", source: "web", query: typeof item.action?.query === "string" ? item.action.query.slice(0, MAX_QUERY_CHARS) : "" };
          }
          break;
        }
        case "response.output_text.delta":
          if (typeof event.delta === "string" && event.delta) {
            wrote = true;
            yield { type: "text", delta: event.delta };
          }
          break;
        case "response.output_text.annotation.added": {
          const url = event.annotation?.type === "url_citation" ? event.annotation.url : null;
          if (typeof url === "string" && /^https:\/\//.test(url) && !seen.has(url) && seen.size < 12) {
            seen.add(url);
            yield { type: "source", url };
          }
          break;
        }
        case "response.completed":
        case "response.incomplete": {
          const ticks = event.response?.usage?.cost_in_usd_ticks;
          if (typeof ticks === "number" && Number.isFinite(ticks)) usage.costTicks = ticks;
          finished = true;
          break;
        }
        case "response.failed":
        case "error":
          if (!wrote) yield { type: "error", code: "error_upstream_unavailable" };
          finished = true;
          break;
        default:
          break;
      }
      if (finished) break;
    }
  } catch {
    if (!signal.aborted && !wrote) yield { type: "error", code: "error_upstream_unavailable" };
    return usage;
  } finally {
    await response.body.cancel().catch(() => undefined);
  }
  if (wrote) yield { type: "done" };
  else if (!signal.aborted) yield { type: "error", code: "error_upstream_unavailable" };
  return usage;
}
