import type { SigningVerdict } from "@qi/core";
import type { Review } from "@qi/keyring";
import type { AutoLock } from "./config";

/** Page script and content script share one window, so their messages carry these tags. */
export const PAGE_REQUEST = "qi-wallet:request";
export const PAGE_RESPONSE = "qi-wallet:response";
export const PAGE_CHANGED = "qi-wallet:changed";

export type RpcArgs = { method: string; params?: unknown };
export type WireError = { code: number; message: string };
export type Reply<T = unknown> = { ok: true; value: T } | { ok: false; error: WireError };

export type HistoryItem = {
  hash: string;
  chainId: number;
  at: number;
  origin: string;
  to: string | null;
  value: string;
  code: string;
  params: Record<string, string | number | boolean>;
};

export type Site = { origin: string; chainId: number; connectedAt: number };

export type Pending = {
  id: string;
  kind: "unlock" | "connect" | "review";
  origin: string;
  chainId: number;
  /** The site's host imitates ours: the connection is refused while Shield is on. */
  imitates: string | null;
  review: Review | null;
  verdict: SigningVerdict | null;
};

/** Everything an extension screen may see. It never holds a key, a phrase or the sealed record. */
export type Snapshot = {
  address: string | null;
  kind: "phrase" | "key" | null;
  backedUp: boolean;
  locked: boolean;
  chainId: number;
  shield: boolean;
  autoLockMinutes: AutoLock;
  sites: Site[];
  history: HistoryItem[];
  pending: Pending[];
};

export type Draft =
  | { from: "phrase"; phrase: string; index: number; password: string; replace: boolean }
  | { from: "key"; key: string; password: string; replace: boolean }
  | { from: "file"; text: string; password: string; replace: boolean };

/** Operations only the extension's own pages may call. */
export type UiOps = {
  save: { args: Draft; value: string };
  unlock: { args: { password: string }; value: null };
  lock: { args: null; value: null };
  reveal: { args: { password: string }; value: { kind: "phrase" | "key"; secret: string } };
  backup: { args: { password: string }; value: string };
  remove: { args: null; value: null };
  answer: { args: { id: string; ok: boolean }; value: null };
  /** The approval window has nothing left to show; true lets it close. */
  done: { args: null; value: boolean };
  chain: { args: { chainId: number }; value: null };
  shield: { args: { on: boolean }; value: null };
  autoLock: { args: { minutes: AutoLock }; value: null };
  forget: { args: { origin: string }; value: null };
  request: { args: RpcArgs; value: unknown };
};
export type UiOp = keyof UiOps;

export type UiMessage = { to: "wallet"; op: UiOp; args: unknown };
export type PageMessage = { to: "provider"; args: RpcArgs };

/** Port the extension's pages keep open: snapshots come in, a beat goes out so the worker stays up. */
export const UI_PORT = "qi-ui";
