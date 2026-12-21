import { decodeTransaction } from "@qi/core";
import { history } from "./history";
import { localRecord } from "./localwallet";
import { persisted } from "./store";
import { afterSend, type Hex } from "./wallet";

/** Recipients this device signed for, newest first. Only for look-alike checks, never trust. */
const signedTo = persisted<Hex[]>("qi-seen", []);
const KEEP = 300;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** Remembers whom an approved transaction pays, the token transfer recipient included. */
export function rememberRecipients(payload: unknown): void {
  const tx = (typeof payload === "object" && payload !== null ? payload : {}) as { to?: unknown; data?: unknown; value?: unknown };
  const found: string[] = [];
  if (typeof tx.to === "string") found.push(tx.to);
  try {
    const intent = decodeTransaction(tx as Parameters<typeof decodeTransaction>[0]).intent as { to?: unknown; recipient?: unknown };
    for (const v of [intent.to, intent.recipient]) if (typeof v === "string") found.push(v);
  } catch {
    // An undecodable request still remembers its target.
  }
  const fresh = found.filter((a) => ADDRESS.test(a)).map((a) => a.toLowerCase() as Hex);
  if (fresh.length === 0) return;
  signedTo.set((list) => [...new Set([...fresh, ...list])].slice(0, KEEP));
}

afterSend.add(rememberRecipients);

/** Every address this wallet has used: its own accounts, what it signed for, and everyone in its history. */
export function seenAddresses(): string[] {
  const own = localRecord.get()?.address;
  const fromHistory = history.get().flatMap((i) => {
    if (i.kind === "transfer") return [i.receipt.to];
    if (i.kind === "stealth" && i.to) return [i.to];
    return [];
  });
  return [...new Set([...(own ? [own] : []), ...signedTo.get(), ...fromHistory].map((a) => a.toLowerCase()))];
}
