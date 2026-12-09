export type DomainMatchKind = "exact" | "subdomain" | "homoglyph" | "typo" | "combo" | "tld_swap";

export interface DomainCheck {
  status: "match" | "lookalike" | "unknown" | "invalid";
  host: string;
  target: string | null;
  kind: DomainMatchKind | null;
}

// Confusable characters mapped to the Latin letter they imitate. Covers the Cyrillic, Greek and
// Latin-extended letters and the digit swaps seen in wallet phishing, not the full Unicode
// confusables table.
const HOMOGLYPHS: Record<string, string> = {
  "а": "a", "ɑ": "a", "α": "a", "à": "a", "á": "a", "â": "a", "ã": "a", "ä": "a", "å": "a",
  "в": "b", "ƅ": "b",
  "с": "c", "ϲ": "c", "ç": "c",
  "ԁ": "d", "ɗ": "d",
  "е": "e", "ё": "e", "è": "e", "é": "e", "ê": "e", "ë": "e", "ε": "e",
  "ɡ": "g", "ց": "g",
  "һ": "h", "հ": "h",
  "і": "i", "ı": "i", "ì": "i", "í": "i", "î": "i", "ï": "i", "ι": "i", "1": "l",
  "ј": "j",
  "κ": "k", "к": "k",
  "ӏ": "l", "ł": "l", "ⅼ": "l",
  "м": "m",
  "ո": "n", "η": "n", "ñ": "n",
  "о": "o", "ο": "o", "ò": "o", "ó": "o", "ô": "o", "õ": "o", "ö": "o", "ø": "o", "0": "o",
  "р": "p", "ρ": "p",
  "ԛ": "q",
  "г": "r",
  "ѕ": "s", "š": "s",
  "т": "t", "τ": "t",
  "υ": "u", "ս": "u", "ù": "u", "ú": "u", "û": "u", "ü": "u",
  "ν": "v", "ѵ": "v",
  "ѡ": "w", "ԝ": "w",
  "х": "x", "χ": "x",
  "у": "y", "ý": "y", "ÿ": "y",
  "ʐ": "z", "ż": "z", "ž": "z",
};

const MULTI_CHAR: readonly [string, string][] = [
  ["rn", "m"],
  ["vv", "w"],
  ["cl", "d"],
];

const TWO_LEVEL_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "com.au", "net.au", "co.id", "or.id", "web.id", "my.id", "co.jp",
  "co.kr", "com.br", "com.sg", "com.my", "com.ph", "co.in", "co.nz", "com.vn", "co.th", "com.tr",
]);

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;

function adapt(delta: number, numPoints: number, firstTime: boolean): number {
  let d = firstTime ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / numPoints);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

function digitValue(code: number): number {
  if (code >= 48 && code <= 57) return code - 22;
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 97;
  return BASE;
}

/** RFC 3492 decoder for one label without the `xn--` prefix. Returns null on malformed input. */
export function decodePunycodeLabel(input: string): string | null {
  const output: number[] = [];
  const basic = input.lastIndexOf("-");
  for (let j = 0; j < Math.max(basic, 0); j += 1) {
    const c = input.charCodeAt(j);
    if (c >= 0x80) return null;
    output.push(c);
  }
  let n = INITIAL_N;
  let bias = INITIAL_BIAS;
  let i = 0;
  for (let index = basic > 0 ? basic + 1 : 0; index < input.length; ) {
    const oldi = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (index >= input.length) return null;
      const digit = digitValue(input.charCodeAt(index));
      index += 1;
      if (digit >= BASE) return null;
      i += digit * w;
      if (i > 0x7fffffff) return null;
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (digit < t) break;
      w *= BASE - t;
    }
    const len = output.length + 1;
    bias = adapt(i - oldi, len, oldi === 0);
    n += Math.floor(i / len);
    if (n > 0x10ffff) return null;
    i %= len;
    output.splice(i, 0, n);
    i += 1;
  }
  return String.fromCodePoint(...output);
}

function toUnicodeHost(host: string): string | null {
  const labels = host.split(".");
  const out: string[] = [];
  for (const label of labels) {
    if (label.startsWith("xn--")) {
      const decoded = decodePunycodeLabel(label.slice(4));
      if (decoded === null) return null;
      out.push(decoded.toLowerCase());
    } else {
      out.push(label);
    }
  }
  return out.join(".");
}

/** Extracts and lower-cases the host from an origin, URL or bare host. */
export function normalizeHost(input: string): string | null {
  const trimmed = input.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const host = new URL(withScheme).hostname.replace(/\.$/, "");
    return host.length > 0 ? host : null;
  } catch {
    return null;
  }
}

export function skeleton(text: string): string {
  let out = "";
  for (const ch of text.normalize("NFKC").toLowerCase()) out += HOMOGLYPHS[ch] ?? ch;
  for (const [from, to] of MULTI_CHAR) out = out.split(from).join(to);
  return out.replace(/-/g, "");
}

function splitRegistrable(host: string): { label: string; suffix: string; sub: string } {
  const parts = host.split(".");
  if (parts.length < 2) return { label: host, suffix: "", sub: "" };
  const lastTwo = parts.slice(-2).join(".");
  const suffixParts = TWO_LEVEL_SUFFIXES.has(lastTwo) && parts.length >= 3 ? 2 : 1;
  const suffix = parts.slice(-suffixParts).join(".");
  const label = parts[parts.length - suffixParts - 1] ?? "";
  const sub = parts.slice(0, parts.length - suffixParts - 1).join(".");
  return { label, suffix, sub };
}

/** Optimal string alignment distance (adjacent swaps count as one edit). */
export function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < rows; i += 1) d[i]![0] = i;
  for (let j = 0; j < cols; j += 1) d[0]![j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, d[i - 2]![j - 2]! + 1);
      }
      d[i]![j] = best;
    }
  }
  return d[rows - 1]![cols - 1]!;
}

/**
 * Compares a connected host against a list of known-good domains, without any network call.
 * `match` means the host is a listed domain or a subdomain of one; `lookalike` means it imitates
 * one (homoglyphs, a typo, the brand label inside another domain, or the same label on another
 * suffix); `unknown` means neither.
 */
export function checkDomain(input: string, knownDomains: readonly string[]): DomainCheck {
  const host = normalizeHost(input);
  if (host === null) return { status: "invalid", host: input, target: null, kind: null };
  const unicodeHost = toUnicodeHost(host);
  if (unicodeHost === null) return { status: "invalid", host, target: null, kind: null };

  const known = knownDomains.map((d) => normalizeHost(d)).filter((d): d is string => d !== null);
  for (const target of known) {
    if (host === target) return { status: "match", host, target, kind: "exact" };
    if (host.endsWith(`.${target}`)) return { status: "match", host, target, kind: "subdomain" };
  }

  const candidate = splitRegistrable(unicodeHost);
  const candidateSkeleton = skeleton(candidate.label);
  for (const target of known) {
    const t = splitRegistrable(target);
    const targetSkeleton = skeleton(t.label);
    if (targetSkeleton.length === 0) continue;
    if (candidate.label !== t.label && candidateSkeleton === targetSkeleton) {
      return { status: "lookalike", host, target, kind: "homoglyph" };
    }
    if (candidate.label === t.label && candidate.suffix !== t.suffix) {
      return { status: "lookalike", host, target, kind: "tld_swap" };
    }
    const allowed = targetSkeleton.length >= 9 ? 2 : targetSkeleton.length >= 4 ? 1 : 0;
    if (allowed > 0 && editDistance(candidateSkeleton, targetSkeleton) <= allowed) {
      return { status: "lookalike", host, target, kind: "typo" };
    }
    const subSkeleton = skeleton(candidate.sub);
    if (targetSkeleton.length >= 4 && (candidateSkeleton.includes(targetSkeleton) || subSkeleton.includes(targetSkeleton))) {
      return { status: "lookalike", host, target, kind: "combo" };
    }
  }
  return { status: "unknown", host, target: null, kind: null };
}
