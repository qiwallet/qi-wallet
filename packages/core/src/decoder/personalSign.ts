import { hexToBytes, isHex } from "viem";
import { looksLikeSiwe, parseSiwe, type SiweMessage } from "./siwe";
import type { Intent } from "./types";

export interface DecodedPersonalSign {
  intent: Intent;
  text: string | null;
  siwe: SiweMessage | null;
  siweMalformed: boolean;
}

const MAX_TEXT = 4096;

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Readable means valid UTF-8 with no control characters other than tab, line feed and carriage return. */
export function isReadableText(text: string): boolean {
  if (text.trim().length === 0) return false;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0) || code === 0xfffd) return false;
  }
  return true;
}

/** Decodes a `personal_sign` payload: hex-encoded bytes or plain text. Never throws. */
export function decodePersonalSign(payload: unknown): DecodedPersonalSign {
  if (typeof payload !== "string") {
    return { intent: { type: "malformed", reason: "personal_sign" }, text: null, siwe: null, siweMalformed: false };
  }
  let text: string | null = payload;
  if (isHex(payload) && payload.length > 2) {
    if (payload.length % 2 !== 0) {
      return { intent: { type: "blind_signature", bytes: Math.ceil((payload.length - 2) / 2) }, text: null, siwe: null, siweMalformed: false };
    }
    const bytes = hexToBytes(payload);
    text = decodeUtf8(bytes);
    if (text === null || !isReadableText(text)) {
      return { intent: { type: "blind_signature", bytes: bytes.length }, text: null, siwe: null, siweMalformed: false };
    }
  }
  if (!isReadableText(text)) {
    return { intent: { type: "blind_signature", bytes: new TextEncoder().encode(text).length }, text: null, siwe: null, siweMalformed: false };
  }
  if (looksLikeSiwe(text)) {
    const siwe = parseSiwe(text);
    if (siwe) {
      return {
        intent: {
          type: "siwe",
          domain: siwe.domain,
          address: siwe.address,
          uri: siwe.uri,
          chainId: siwe.chainId,
          statement: siwe.statement,
          expirationTime: siwe.expirationTime,
        },
        text,
        siwe,
        siweMalformed: false,
      };
    }
    return { intent: { type: "message", text: text.slice(0, MAX_TEXT) }, text, siwe: null, siweMalformed: true };
  }
  return { intent: { type: "message", text: text.slice(0, MAX_TEXT) }, text, siwe: null, siweMalformed: false };
}
