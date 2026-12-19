import { store } from "../../../web/src/lib/store";
import { UI_PORT, type Reply, type Snapshot, type UiMessage, type UiOp, type UiOps } from "../shared/protocol";

/** Latest state from the worker, or null until the first answer. */
export const snapshot = store<Snapshot | null>(null);

const BEAT_MS = 20_000;

/** Keeps a port to the worker: state comes in, and the beat keeps the worker running while a screen is open. */
export function listen(): void {
  const port = chrome.runtime.connect({ name: UI_PORT });
  port.onMessage.addListener((s: Snapshot) => snapshot.set(s));
  const beat = window.setInterval(() => port.postMessage(1), BEAT_MS);
  port.onDisconnect.addListener(() => {
    window.clearInterval(beat);
    window.setTimeout(listen, 250);
  });
}

export class CallError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export async function call<K extends UiOp>(op: K, args: UiOps[K]["args"]): Promise<UiOps[K]["value"]> {
  const message: UiMessage = { to: "wallet", op, args };
  const reply = (await chrome.runtime.sendMessage(message)) as Reply<UiOps[K]["value"]>;
  if (!reply.ok) throw new CallError(reply.error.code, reply.error.message);
  return reply.value;
}

const TEXT: Record<string, string> = {
  wrong_password: "Wrong password",
  weak_password: "Use 12 characters or more",
  bad_phrase: "That phrase is not valid",
  bad_key: "That key is not valid",
  bad_backup: "Not a Qi Wallet backup file",
  seed_only: "This file holds only a Quantum key, not a wallet",
  blocked: "Quantum Shield stopped this request",
  locked: "Unlock the wallet first",
};

export function errorText(e: unknown): string {
  if (!(e instanceof CallError)) return "Something went wrong";
  const known = TEXT[e.message];
  if (known) return known;
  if (e.code === 4001) return "Rejected";
  if (e.code === -32002) return "A request is already waiting";
  if (e.code === 4900) return "The network could not be reached";
  const low = e.message.toLowerCase();
  if (low.includes("insufficient")) return "Insufficient balance";
  if (low.includes("revert")) return "The transaction would fail";
  return "Something went wrong";
}

export function downloadText(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const backupName = (): string => `qi-wallet-backup-${new Date().toISOString().slice(0, 10)}.json`;
