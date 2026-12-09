const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

const LOOKUP: Record<string, number> = Object.fromEntries([...ALPHABET].map((c, i) => [c, i]));

/** Unpadded base64url (RFC 4648 section 5), without depending on Buffer or btoa. */
export function toBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += ALPHABET[a >> 2];
    out += ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)];
    if (b !== undefined) out += ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)];
    if (c !== undefined) out += ALPHABET[c & 63];
  }
  return out;
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error("invalid base64url");
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const n0 = LOOKUP[text[i]!]!;
    const n1 = LOOKUP[text[i + 1]!]!;
    const n2 = text[i + 2] === undefined ? undefined : LOOKUP[text[i + 2]!];
    const n3 = text[i + 3] === undefined ? undefined : LOOKUP[text[i + 3]!];
    out[o++] = (n0 << 2) | (n1 >> 4);
    if (n2 !== undefined) out[o++] = ((n1 & 15) << 4) | (n2 >> 2);
    if (n2 !== undefined && n3 !== undefined) out[o++] = ((n2 & 3) << 6) | n3;
  }
  return out;
}
