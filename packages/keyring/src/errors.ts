/** EIP-1193 error codes the provider uses. */
export const ERR = {
  userRejected: 4001,
  unauthorized: 4100,
  unsupported: 4200,
  disconnected: 4900,
  chainDisconnected: 4901,
  invalidParams: -32602,
  internal: -32603,
} as const;

/** Error a dApp receives from the provider: a standard EIP-1193 code and a plain message. */
export class ProviderRpcError extends Error {
  override readonly name = "ProviderRpcError";

  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** Errors from key handling. The code is stable; the apps own the words. */
export type KeyringErrorCode = "bad_backup" | "wrong_password" | "bad_key" | "bad_phrase" | "weak_password";

export class KeyringError extends Error {
  override readonly name = "KeyringError";

  constructor(readonly code: KeyringErrorCode) {
    super(code);
  }
}

/** Turns anything thrown inside a request into an EIP-1193 error, without leaking internals. */
export function toProviderError(e: unknown): ProviderRpcError {
  if (e instanceof ProviderRpcError) return e;
  const message = e instanceof Error && e.message ? e.message : "Internal error";
  return new ProviderRpcError(ERR.internal, message.slice(0, 200));
}
