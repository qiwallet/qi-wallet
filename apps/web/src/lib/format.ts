import { formatUnits, parseUnits } from "viem";

export const toMs = (t: number): number => (t < 1e12 ? t * 1000 : t);

export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - toMs(at)) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export function when(at: number): string {
  return new Date(toMs(at)).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export const shortAddr = (a: string): string => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

export const shortHash = (h: string): string => (h.length > 20 ? `${h.slice(0, 10)}…${h.slice(-8)}` : h);

export const addressGroups = (a: string): string[] => a.slice(2).toLowerCase().match(/.{1,4}/g) ?? [];

function trim(n: string): string {
  return n.includes(".") ? n.replace(/0+$/, "").replace(/\.$/, "") : n;
}

export function fmtUnits(raw: bigint | string, decimals = 18, digits = 5): string {
  const v = typeof raw === "string" ? safeBig(raw) : raw;
  const s = formatUnits(v, decimals);
  const [int = "0", frac = ""] = s.split(".");
  const n = Number(s);
  if (n !== 0 && Math.abs(n) < 10 ** -digits) return `<${(10 ** -digits).toFixed(digits)}`;
  const grouped = BigInt(int.replace("-", "") || "0").toLocaleString("en-US");
  return trim(`${int.startsWith("-") ? "-" : ""}${grouped}.${frac.slice(0, digits)}`);
}

export const fmtEth = (wei: bigint | string, digits = 5): string => fmtUnits(wei, 18, digits);

export function safeBig(v: string | null | undefined): bigint {
  try {
    return v ? BigInt(v) : 0n;
  } catch {
    return 0n;
  }
}

export function parseAmount(input: string, decimals = 18): bigint | null {
  const v = input.trim().replace(",", ".");
  if (!/^\d*\.?\d+$|^\d+\.$/.test(v)) return null;
  try {
    const out = parseUnits(v.endsWith(".") ? v.slice(0, -1) : v, decimals);
    return out > 0n ? out : null;
  } catch {
    return null;
  }
}

function fmtUsd(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e6) return `$${fmtCompact(n)}`;
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: abs < 1 && abs > 0 ? 4 : 2 });
}

export function fmtCompact(n: number): string {
  return n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
}

export function fmtNum(n: number, digits = 4): string {
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs < 10 ** -digits) {
    const exp = Math.floor(Math.log10(abs));
    return `${(n / 10 ** exp).toFixed(2)}e${exp}`;
  }
  if (abs >= 1e6) return fmtCompact(n);
  return n.toLocaleString("en-US", { maximumFractionDigits: abs < 1 ? digits + 2 : digits });
}

export function fmtPct(n: number): string {
  return `${n > 0 ? "+" : ""}${n.toFixed(Math.abs(n) >= 100 ? 0 : 1)}%`;
}

export function money(eth: number, ethUsd: number | null, currency: "USD" | "ETH"): string {
  if (currency === "USD" && ethUsd !== null) return fmtUsd(eth * ethUsd);
  return `${fmtNum(eth, 5)} ETH`;
}

const SUBSCRIPT = "₀₁₂₃₄₅₆₇₈₉";

/** Four significant digits; a run of four or more leading zeros collapses to a subscript count. */
function unitPrice(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  const p = n >= 1 ? n : Number(n.toPrecision(4));
  if (p >= 1) return p.toLocaleString("en-US", { maximumFractionDigits: p >= 1000 ? 2 : 4 });
  const lead = Math.max(0, -Math.floor(Math.log10(p)) - 1);
  const frac = p.toFixed(Math.min(100, lead + 5)).split(".")[1] ?? "";
  const zeros = frac.length - frac.replace(/^0+/, "").length;
  const digits = frac.slice(zeros, zeros + 4).replace(/0+$/, "") || "0";
  if (zeros < 4) return `0.${"0".repeat(zeros)}${digits}`;
  const count = String(zeros).replace(/\d/g, (d) => SUBSCRIPT[Number(d)]!);
  return `0.0${count}${digits}`;
}

/** Price of one whole token, readable down to fractions of a cent. */
export function fmtPrice(eth: number, ethUsd: number | null, currency: "USD" | "ETH"): string {
  if (currency === "USD" && ethUsd !== null) return `$${unitPrice(eth * ethUsd)}`;
  return `${unitPrice(eth)} ETH`;
}

export const randomId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
