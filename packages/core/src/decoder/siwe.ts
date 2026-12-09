import { getAddress, isAddress, type Address } from "viem";

export interface SiweMessage {
  scheme: string | null;
  domain: string;
  address: Address | null;
  statement: string | null;
  uri: string | null;
  version: string | null;
  chainId: number | null;
  nonce: string | null;
  issuedAt: string | null;
  expirationTime: string | null;
  notBefore: string | null;
  requestId: string | null;
  resources: string[];
}

const HEADER = /^(?:([a-zA-Z][a-zA-Z0-9+.-]*):\/\/)?([^\s/?#]+) wants you to sign in with your Ethereum account:$/;

type SiweField = "uri" | "version" | "chainId" | "nonce" | "issuedAt" | "expirationTime" | "notBefore" | "requestId";

const FIELDS: Record<string, SiweField> = {
  "URI": "uri",
  "Version": "version",
  "Chain ID": "chainId",
  "Nonce": "nonce",
  "Issued At": "issuedAt",
  "Expiration Time": "expirationTime",
  "Not Before": "notBefore",
  "Request ID": "requestId",
};

/** True when the text opens with an EIP-4361 header line, even if the rest is malformed. */
export function looksLikeSiwe(text: string): boolean {
  return /wants you to sign in with your Ethereum account:/.test(text.split("\n", 1)[0] ?? "");
}

/** Parses an EIP-4361 message. Returns null when the header or address line is missing. */
export function parseSiwe(text: string): SiweMessage | null {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const header = HEADER.exec(lines[0] ?? "");
  if (!header) return null;
  const addressLine = (lines[1] ?? "").trim();
  if (!isAddress(addressLine, { strict: false })) return null;

  const message: SiweMessage = {
    scheme: header[1] ?? null,
    domain: (header[2] ?? "").toLowerCase(),
    address: getAddress(addressLine),
    statement: null,
    uri: null,
    version: null,
    chainId: null,
    nonce: null,
    issuedAt: null,
    expirationTime: null,
    notBefore: null,
    requestId: null,
    resources: [],
  };

  let index = 2;
  if ((lines[index] ?? "") === "") index += 1;
  const maybeStatement = lines[index] ?? "";
  if (maybeStatement !== "" && !/^[A-Z][A-Za-z ]+: /.test(maybeStatement)) {
    message.statement = maybeStatement;
    index += 1;
    if ((lines[index] ?? "") === "") index += 1;
  }

  let inResources = false;
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (inResources) {
      if (line.startsWith("- ")) message.resources.push(line.slice(2));
      continue;
    }
    if (line === "Resources:") {
      inResources = true;
      continue;
    }
    const sep = line.indexOf(": ");
    if (sep < 0) continue;
    const key = FIELDS[line.slice(0, sep)];
    const value = line.slice(sep + 2).trim();
    if (!key) continue;
    if (key === "chainId") message.chainId = /^[0-9]+$/.test(value) ? Number(value) : null;
    else message[key] = value;
  }
  return message;
}
