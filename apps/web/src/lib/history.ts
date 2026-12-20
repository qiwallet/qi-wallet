import { api, ApiError, type BridgeState, type CampaignRecord, type TradeSide } from "./api";
import { randomId } from "./format";
import { spendRan, type QuantumReceipt } from "./quantum";
import { persisted } from "./store";
import type { Hex } from "./wallet";

/** "expired": still unresolved when tracking stopped, so the outcome is not known here. */
export type ItemStatus = "pending" | "success" | "failed" | "rehearsal" | "expired";

/**
 * Campaign credit for a confirmed trade or bridge, kept apart from the item's own status:
 * "pending" is retried, "credited" is done, anything else is a final reason.
 */
export type CreditState = "pending" | "credited" | "not_ours" | "outside_round" | "failed" | "rejected" | "expired";

export type CampaignCredit = { state: CreditState; tries: number; nextAt: number };

type Base = { id: string; at: number; account: Hex | null; status: ItemStatus };

export type TransferItem = Base & { kind: "transfer"; receipt: QuantumReceipt };

export type BridgeItem = Base & {
  kind: "bridge";
  originChainId: number;
  amountWei: string;
  amountOutWei: string;
  feeWei: string;
  requestId: string;
  originTx: string | null;
  destinationTx: string | null;
  bridge: BridgeState;
  credit?: CampaignCredit;
};

export type TradeItem = Base & {
  kind: "trade";
  side: TradeSide;
  token: string;
  symbol: string;
  decimals: number;
  amountIn: string;
  amountOut: string;
  hash: Hex | null;
  credit?: CampaignCredit;
};

export type ReceiveItem = Base & { kind: "receive"; target: "wallet" | "vault"; uri: string };

export type VaultItem = Base & { kind: "vault"; op: "open" | "deposit" | "exit" | "cancel" | "rotate" | "close"; amountWei: string; hash: Hex | null };

export type StealthItem = Base & { kind: "stealth"; op: "register" | "send" | "move"; to: Hex | null; amountWei: string; hash: Hex };

export type HistoryItem = TransferItem | BridgeItem | TradeItem | ReceiveItem | VaultItem | StealthItem;

type Draft<T extends HistoryItem> = Omit<T, "id" | "at"> & Partial<Pick<T, "id" | "at">>;

export const history = persisted<HistoryItem[]>("qi-history", []);

export function record<T extends HistoryItem>(draft: Draft<T>): T {
  const item = { ...draft, id: draft.id ?? randomId(), at: draft.at ?? Date.now() } as T;
  history.set((list) => [item, ...list.filter((i) => i.id !== item.id)].slice(0, 200));
  return item;
}

function patch(id: string, update: Partial<HistoryItem>): void {
  history.set((list) => list.map((i) => (i.id === id ? ({ ...i, ...update } as HistoryItem) : i)));
}

function txHashOf(item: HistoryItem): Hex | null {
  if (item.kind === "transfer") return item.receipt.hash;
  if (item.kind === "trade" || item.kind === "vault" || item.kind === "stealth") return item.hash;
  return null;
}

const BRIDGE_DONE: Partial<Record<BridgeState, ItemStatus>> = { success: "success", failed: "failed", refunded: "failed" };

const UNSEEN_GRACE_MS = 120_000;
/** Status checks per poll; the least recently checked items go first, so every pending item gets a turn. */
const CHECKS_PER_POLL = 6;
/** A pending item still unresolved this long after it was sent stops being tracked and becomes "expired". */
const PENDING_MAX_AGE_MS = 6 * 60 * 60_000;

/** One campaign report per poll (every 5 s) keeps a client well under the api's per-minute limit. */
const CREDIT_REPORTS_PER_POLL = 1;
const CREDIT_RETRY_BASE_MS = 15_000;
const CREDIT_RETRY_MAX_MS = 30 * 60_000;
/** Reports are retried for this long after the item was sent; after that the credit is "expired". */
const CREDIT_MAX_AGE_MS = 24 * 60 * 60_000;
/** Answers from POST /api/campaign/record that will never change. "duplicate" counts as credited. */
const FINAL_REASONS = new Map<string, CreditState>([
  ["not_ours", "not_ours"],
  ["outside_round", "outside_round"],
  ["failed", "failed"],
]);

/** When this item was last checked, so the next poll starts with the ones that waited longest. */
const lastChecked = new Map<string, number>();

let busy = false;

/** No answer from the api (offline, timeout): it says nothing about the item. */
const unanswered = (e: unknown): boolean => !(e instanceof ApiError) || e.status === 0;

export async function trackPending(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await checkPending();
    await reportCredits();
  } finally {
    busy = false;
  }
}

async function checkPending(): Promise<void> {
  const pending = history.get().filter((i) => i.status === "pending");
  const ids = new Set(pending.map((i) => i.id));
  for (const id of lastChecked.keys()) if (!ids.has(id)) lastChecked.delete(id);
  const turn = [...pending].sort((a, b) => (lastChecked.get(a.id) ?? 0) - (lastChecked.get(b.id) ?? 0)).slice(0, CHECKS_PER_POLL);

  for (const item of turn) {
    lastChecked.set(item.id, Date.now());
    const stale = Date.now() - item.at > PENDING_MAX_AGE_MS;
    try {
      if (item.kind === "bridge") {
        const s = await api.bridgeStatus(item.requestId);
        const done = BRIDGE_DONE[s.status];
        patch(item.id, {
          bridge: s.status,
          originTx: s.originTx ?? item.originTx,
          destinationTx: s.destinationTx,
          status: done ?? (stale ? "expired" : "pending"),
          ...(done === "success" ? { credit: newCredit() } : {}),
        } as Partial<BridgeItem>);
        continue;
      }
      const hash = txHashOf(item);
      if (!hash) {
        if (stale) patch(item.id, { status: "expired" });
        continue;
      }
      const s = await api.tx(hash);
      if (s.status === "pending" || (s.status === "unknown" && Date.now() - item.at < UNSEEN_GRACE_MS)) {
        if (stale) patch(item.id, { status: "expired" });
        continue;
      }
      // A vault spend can be mined and still be skipped, with the funds left in the vault.
      const signedSpend = item.kind === "transfer" || (item.kind === "vault" && (item.op === "rotate" || item.op === "cancel"));
      const ok = s.status === "success" && (!signedSpend || (await spendRan(hash)));
      patch(item.id, { status: ok ? "success" : "failed", ...(ok && item.kind === "trade" ? { credit: newCredit() } : {}) } as Partial<TradeItem>);
    } catch (e) {
      if (stale && !unanswered(e)) patch(item.id, { status: "expired" });
    }
  }
}

function newCredit(): CampaignCredit {
  return { state: "pending", tries: 0, nextAt: 0 };
}

type Creditable = TradeItem | BridgeItem;

function recordBody(item: Creditable): CampaignRecord | null {
  if (item.kind === "bridge") return { kind: "bridge", requestId: item.requestId };
  return item.hash ? { kind: "trade", hash: item.hash } : null;
}

/** A confirmed trade or bridge from before credits were stored gets one while it is young enough. */
function creditOf(item: HistoryItem, now: number): { item: Creditable; credit: CampaignCredit } | null {
  if ((item.kind !== "trade" && item.kind !== "bridge") || item.status !== "success") return null;
  if (item.credit) return { item, credit: item.credit };
  return now - item.at < CREDIT_MAX_AGE_MS ? { item, credit: newCredit() } : null;
}

function retryLater(credit: CampaignCredit): CampaignCredit {
  const tries = credit.tries + 1;
  return { state: "pending", tries, nextAt: Date.now() + Math.min(CREDIT_RETRY_BASE_MS * 2 ** (tries - 1), CREDIT_RETRY_MAX_MS) };
}

async function reportCredits(): Promise<void> {
  const now = Date.now();
  const due: { item: Creditable; credit: CampaignCredit }[] = [];
  for (const entry of history.get()) {
    const found = creditOf(entry, now);
    if (!found || found.credit.state !== "pending") continue;
    if (now - found.item.at > CREDIT_MAX_AGE_MS || !recordBody(found.item)) {
      patch(found.item.id, { credit: { ...found.credit, state: "expired" } });
      continue;
    }
    if (found.credit.nextAt <= now) due.push(found);
  }
  due.sort((a, b) => a.credit.nextAt - b.credit.nextAt);
  for (const { item, credit } of due.slice(0, CREDIT_REPORTS_PER_POLL)) {
    patch(item.id, { credit: await report(item, credit) });
  }
}

async function report(item: Creditable, credit: CampaignCredit): Promise<CampaignCredit> {
  const body = recordBody(item);
  if (!body) return { ...credit, state: "expired" };
  try {
    const answer = await api.campaignRecord(body);
    if (answer.credited || answer.reason === "duplicate") return { ...credit, state: "credited", tries: credit.tries + 1 };
    const final = answer.reason ? FINAL_REASONS.get(answer.reason) : undefined;
    // "pending" (the api cannot see it yet) and any reason this client does not know are retried.
    return final ? { ...credit, state: final, tries: credit.tries + 1 } : retryLater(credit);
  } catch (e) {
    // No answer, rate limits and server errors are retried; any other refusal is final.
    const retry = unanswered(e) || (e instanceof ApiError && (e.status === 429 || e.status >= 500));
    return retry ? retryLater(credit) : { ...credit, state: "rejected", tries: credit.tries + 1 };
  }
}
