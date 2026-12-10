export const IPFS_GATEWAY = "https://ipfs.io/ipfs/";

const LIMITS = { name: 64, symbol: 24, description: 1000, url: 512 } as const;
const CID = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{50,})(\/[^\s]*)?$/;
const BARE_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(\/[^\s]*)?$/i;
// C0 and C1 control characters, without tab and newline which descriptions may use.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

export const SOCIAL_KEYS = ["twitter", "telegram", "discord", "website", "farcaster"] as const;
export type SocialKey = (typeof SOCIAL_KEYS)[number];
export type Socials = Partial<Record<SocialKey, string>>;

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

export function cleanName(value: string | undefined): string {
  return clip((value ?? "").replace(CONTROL, "").replace(/\s+/g, " ").trim(), LIMITS.name);
}

export function cleanSymbol(value: string | undefined): string {
  return clip((value ?? "").replace(CONTROL, "").replace(/\s+/g, "").trim(), LIMITS.symbol);
}

export function cleanDescription(value: string | undefined): string {
  return clip((value ?? "").replace(CONTROL, "").replace(/\r\n?/g, "\n").trim(), LIMITS.description);
}

function httpsUrl(candidate: string): string | null {
  if (candidate.length > LIMITS.url) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** An https image URL: ipfs:// and bare CIDs go through a public gateway, anything else is dropped. */
export function normalizeLogo(raw: string | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  if (/^ipfs:\/\//i.test(value)) {
    const path = value.replace(/^ipfs:\/\//i, "").replace(/^ipfs\//i, "");
    return CID.test(path) ? httpsUrl(`${IPFS_GATEWAY}${path}`) : null;
  }
  if (CID.test(value)) return httpsUrl(`${IPFS_GATEWAY}${value}`);
  if (/^http:\/\//i.test(value)) return httpsUrl(value.replace(/^http:/i, "https:"));
  return httpsUrl(value);
}

/** Only non-empty https links; a bare domain such as example.org is read as https. */
/** Social links from a keyed map, such as the launchpad feed's `socials` object, under the same rules. */
export function normalizeSocialMap(map: Readonly<Record<string, unknown>>): Socials {
  return normalizeSocials(SOCIAL_KEYS.map((key) => (typeof map[key] === "string" ? (map[key] as string) : undefined)));
}

export function normalizeSocials(values: readonly (string | undefined)[]): Socials {
  const out: Socials = {};
  SOCIAL_KEYS.forEach((key, i) => {
    const value = (values[i] ?? "").trim();
    if (!value) return;
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : BARE_DOMAIN.test(value) ? `https://${value}` : null;
    const url = candidate ? httpsUrl(candidate) : null;
    if (url) out[key] = url;
  });
  return out;
}
