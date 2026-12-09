import { getAddress, isAddress, type Address } from "viem";
import { fetchJson, SourceError } from "./http";

export interface HolderBalance {
  address: Address;
  balance: bigint;
  isContract: boolean | null;
}

/** Opaque cursor of the explorer's v2 API: the query parameters of the next page. */
export type ExplorerCursor = Record<string, string>;

export interface HolderPage {
  holders: HolderBalance[];
  next: ExplorerCursor | null;
}

interface HoldersResponse {
  items?: { address?: { hash?: unknown; is_contract?: unknown }; value?: unknown }[];
  next_page_params?: unknown;
}

interface TokenResponse {
  holders_count?: unknown;
  holders?: unknown;
}

const MAX_CURSOR_KEYS = 8;

function apiUrl(baseUrl: string, path: string, params: Record<string, string>, apiKey?: string): string {
  const query = new URLSearchParams(params);
  if (apiKey) query.set("apikey", apiKey);
  const text = query.toString();
  return `${baseUrl.replace(/\/+$/, "")}${path}${text ? `?${text}` : ""}`;
}

function cursorOf(value: unknown): ExplorerCursor | null {
  if (typeof value !== "object" || value === null) return null;
  const entries = Object.entries(value as Record<string, unknown>).filter(
    (e): e is [string, string | number] => typeof e[1] === "string" || (typeof e[1] === "number" && Number.isFinite(e[1])),
  );
  if (entries.length === 0 || entries.length > MAX_CURSOR_KEYS) return null;
  return Object.fromEntries(entries.map(([k, v]) => [k, String(v).slice(0, 128)]));
}

/** One page of a token's holders from an explorer's v2 API, largest first. */
export async function explorerHolderPage(
  baseUrl: string,
  token: Address,
  timeoutMs: number,
  options: { signal?: AbortSignal; apiKey?: string; cursor?: ExplorerCursor | null } = {},
): Promise<HolderPage> {
  const url = apiUrl(baseUrl, `/api/v2/tokens/${token}/holders`, options.cursor ?? {}, options.apiKey);
  const body = (await fetchJson(url, { method: "GET", headers: { accept: "application/json" } }, timeoutMs, options.signal)) as HoldersResponse;
  if (!Array.isArray(body.items)) throw new SourceError("parse", "holders");
  const holders: HolderBalance[] = [];
  for (const item of body.items) {
    const hash = item.address?.hash;
    const value = item.value;
    if (typeof hash !== "string" || !isAddress(hash, { strict: false })) continue;
    if (typeof value !== "string" || !/^[0-9]+$/.test(value)) continue;
    holders.push({
      address: getAddress(hash),
      balance: BigInt(value),
      isContract: typeof item.address?.is_contract === "boolean" ? item.address.is_contract : null,
    });
  }
  holders.sort((a, b) => (a.balance === b.balance ? 0 : a.balance > b.balance ? -1 : 1));
  return { holders, next: cursorOf(body.next_page_params) };
}

/** Largest holders of a token from an explorer's v2 API, largest first (first page only). */
export async function explorerTopHolders(
  baseUrl: string,
  token: Address,
  timeoutMs: number,
  signal?: AbortSignal,
  apiKey?: string,
): Promise<HolderBalance[]> {
  return (await explorerHolderPage(baseUrl, token, timeoutMs, { ...(signal ? { signal } : {}), ...(apiKey ? { apiKey } : {}) })).holders;
}

/** The explorer's count of addresses holding the token, or null when it does not report one. */
export async function explorerHolderCount(baseUrl: string, token: Address, timeoutMs: number, options: { signal?: AbortSignal; apiKey?: string } = {}): Promise<number | null> {
  const body = (await fetchJson(apiUrl(baseUrl, `/api/v2/tokens/${token}`, {}, options.apiKey), { method: "GET", headers: { accept: "application/json" } }, timeoutMs, options.signal)) as TokenResponse;
  const raw = body.holders_count ?? body.holders;
  const count = typeof raw === "string" && /^[0-9]{1,12}$/.test(raw) ? Number(raw) : typeof raw === "number" && Number.isSafeInteger(raw) ? raw : null;
  return count !== null && count >= 0 ? count : null;
}
