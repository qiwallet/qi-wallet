import { PAGE_CHANGED, PAGE_REQUEST, PAGE_RESPONSE, type PageMessage, type Reply, type RpcArgs } from "../shared/protocol";

// Runs in the browser's isolated world: it only carries messages. The worker reads the page's origin
// from the browser, never from what the page says.
const DISCONNECTED: Reply = { ok: false, error: { code: 4900, message: "Qi Wallet was updated. Reload the page." } };

const post = (message: unknown): void => window.postMessage(message, window.location.origin);

window.addEventListener("message", (event: MessageEvent<{ tag?: unknown; id?: unknown; args?: unknown }>) => {
  if (event.source !== window || event.data?.tag !== PAGE_REQUEST || typeof event.data.id !== "string") return;
  const { id, args } = event.data;
  const answer = (reply: Reply): void => post({ tag: PAGE_RESPONSE, id, reply });
  try {
    const message: PageMessage = { to: "provider", args: args as RpcArgs };
    chrome.runtime.sendMessage(message).then((r: Reply | undefined) => answer(r ?? DISCONNECTED), () => answer(DISCONNECTED));
  } catch {
    answer(DISCONNECTED);
  }
});

chrome.runtime.onMessage.addListener((message: { to?: unknown }, sender) => {
  if (sender.id === chrome.runtime.id && message?.to === "page") post({ tag: PAGE_CHANGED });
  return false;
});
