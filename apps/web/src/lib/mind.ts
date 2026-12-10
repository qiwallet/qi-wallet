export type MindEvent =
  | { type: "think" }
  | { type: "search"; source: "social" | "web"; query: string }
  | { type: "text"; delta: string }
  | { type: "source"; url: string }
  | { type: "done" }
  | { type: "error"; code: string };

export type ChatTurn = { role: "user" | "assistant"; text: string };

/** Why a question got no answer: too many questions, the daily allowance is spent, or the service is down. */
export type MindFailure = "rate" | "busy" | "down";

export class MindError extends Error {
  constructor(readonly reason: MindFailure) {
    super(reason);
  }
}

let available: Promise<boolean> | null = null;

/** Whether the server has chat turned on; asked once per page load. */
export function mindChatAvailable(): Promise<boolean> {
  available ??= fetch("/api/mind")
    .then((r) => (r.ok ? (r.json() as Promise<{ chat?: boolean }>) : { chat: false }))
    .then((j) => j.chat === true)
    .catch(() => {
      available = null;
      return false;
    });
  return available;
}

/** Streams one answer; resolves when the stream ends. Throws MindError when no answer starts. */
export async function askMind(messages: readonly ChatTurn[], onEvent: (event: MindEvent) => void, signal: AbortSignal): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/mind/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages }), signal });
  } catch (e) {
    if (signal.aborted) return;
    throw e instanceof MindError ? e : new MindError("down");
  }
  if (!res.ok || !res.body) throw new MindError(res.status === 429 ? "rate" : res.status === 503 ? "busy" : "down");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut: number;
      while ((cut = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, cut).trim();
        buffer = buffer.slice(cut + 1);
        if (!line.startsWith("data:")) continue;
        try {
          onEvent(JSON.parse(line.slice(5)) as MindEvent);
        } catch {
          // skip a malformed line
        }
      }
    }
  } catch {
    if (!signal.aborted) onEvent({ type: "error", code: "error_upstream_unavailable" });
  }
}

/**
 * Brand names the model may still write despite its brief are shown as plain descriptions, per the
 * no-other-brands rule. Applied to everything Qi Mind displays.
 */
export function plainWords(text: string): string {
  return text
    .replace(/\b(on|from|in|across|via|searching|search) (X|Twitter)\b/g, "$1 social posts")
    .replace(/\b(X|Twitter) (posts?|search(?:es)?|users?|threads?|accounts?)\b/g, "social $2")
    .replace(/\bTwitter\b/g, "social posts")
    .replace(/\b(Grok|xAI)\b/g, "Qi Mind")
    .replace(/\s?\u2014\s?/g, ", ");
}
