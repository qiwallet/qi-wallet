import { ACCOUNT, PERMIT2, USDG_4663 } from "./fixtures";

const EIP712_DOMAIN = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
];

export function erc2612(spender: string, value: string, chainId = 4663): Record<string, unknown> {
  return {
    types: {
      EIP712Domain: EIP712_DOMAIN,
      Permit: [
        { name: "owner", type: "address" },
        { name: "spender", type: "address" },
        { name: "value", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Permit",
    domain: { name: "Stable Token", version: "1", chainId, verifyingContract: USDG_4663 },
    message: { owner: ACCOUNT, spender, value, nonce: "0", deadline: "1900000000" },
  };
}

export function permitSingle(spender: string, amount: string): Record<string, unknown> {
  return {
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      PermitSingle: [
        { name: "details", type: "PermitDetails" },
        { name: "spender", type: "address" },
        { name: "sigDeadline", type: "uint256" },
      ],
      PermitDetails: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint160" },
        { name: "expiration", type: "uint48" },
        { name: "nonce", type: "uint48" },
      ],
    },
    primaryType: "PermitSingle",
    domain: { name: "Permit2", chainId: "0x1237", verifyingContract: PERMIT2 },
    message: { details: { token: USDG_4663, amount, expiration: "1900000000", nonce: "0" }, spender, sigDeadline: "1900000000" },
  };
}


export const SIWE_TEXT = [
  "app.example.org wants you to sign in with your Ethereum account:",
  ACCOUNT,
  "",
  "Sign in to the example app.",
  "",
  "URI: https://app.example.org/login",
  "Version: 1",
  "Chain ID: 4663",
  "Nonce: 32891756",
  "Issued At: 2026-12-08T10:00:00Z",
  "Expiration Time: 2026-12-09T10:00:00Z",
  "Resources:",
  "- https://app.example.org/terms",
].join("\n");

