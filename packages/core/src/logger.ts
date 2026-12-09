/** Structured logger accepted by the services; pino-compatible call shape. */
export interface Logger {
  debug(obj: Record<string, unknown>, msg?: string): void;
  info(obj: Record<string, unknown>, msg?: string): void;
  warn(obj: Record<string, unknown>, msg?: string): void;
  error(obj: Record<string, unknown>, msg?: string): void;
}

export const noopLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Error class name only: messages from chain libraries can contain addresses and URLs. */
export function errorKind(error: unknown): string {
  if (error instanceof Error) return error.name;
  return typeof error;
}
