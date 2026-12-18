import { createReadStream } from "node:fs";
import { setImmediate as yieldLoop } from "node:timers/promises";

const TOKENS_KEY = Buffer.from('"tokens":');
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;

export interface SavedIndexReader {
  /** Every field saved before the token list; return false to ignore the file. */
  header(value: unknown): boolean;
  /** Saved tokens in order, a batch at a time. */
  tokens(batch: unknown[]): void;
  /** Every field saved after the token list. */
  footer(value: unknown): void;
}

/**
 * Reads an index saved as one JSON document, one token at a time, so a file of any size loads in
 * little memory and without holding up requests. Resolves to false when the file is missing,
 * malformed or refused by `header`.
 */
export async function readSavedIndex(file: string, reader: SavedIndexReader, batchSize = 250): Promise<boolean> {
  let mode: "head" | "tokens" | "tail" = "head";
  let depth = 0;
  let inString = false;
  let escaped = false;
  let carry: Buffer = Buffer.alloc(0);
  const tail: Buffer[] = [];
  let batch: unknown[] = [];
  const hand = async (): Promise<void> => {
    if (batch.length === 0) return;
    reader.tokens(batch);
    batch = [];
    await yieldLoop();
  };
  try {
    for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>) {
      if (mode === "tail") {
        tail.push(chunk);
        continue;
      }
      const buffer: Buffer = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
      let start = 0;
      for (let i = carry.length; i < buffer.length; i += 1) {
        const byte = buffer[i]!;
        if (inString) {
          if (escaped) escaped = false;
          else if (byte === BACKSLASH) escaped = true;
          else if (byte === QUOTE) inString = false;
          continue;
        }
        if (byte === QUOTE) inString = true;
        else if (byte === OPEN_BRACE || byte === OPEN_BRACKET) {
          depth += 1;
          if (mode === "head" && byte === OPEN_BRACKET && depth === 2 && buffer.subarray(0, i).subarray(-TOKENS_KEY.length).equals(TOKENS_KEY)) {
            if (!reader.header(JSON.parse(`${buffer.toString("utf8", 0, i)}[]}`))) return false;
            mode = "tokens";
            start = i + 1;
          } else if (mode === "tokens" && depth === 3) start = i;
        } else if (byte === CLOSE_BRACE || byte === CLOSE_BRACKET) {
          depth -= 1;
          if (mode !== "tokens") continue;
          if (depth === 2) {
            batch.push(JSON.parse(buffer.toString("utf8", start, i + 1)));
            start = i + 1;
            if (batch.length >= batchSize) await hand();
          } else if (depth === 1) {
            mode = "tail";
            tail.push(buffer.subarray(i + 1));
            break;
          }
        }
      }
      // Copied, so the whole chunk is not kept alive by its last bytes.
      carry = (mode as string) === "tail" ? Buffer.alloc(0) : Buffer.from(buffer.subarray(start));
    }
    await hand();
    if (mode !== "tail") return false;
    reader.footer(JSON.parse(`{${Buffer.concat(tail).toString("utf8").trim().replace(/^,/, "")}`));
    return true;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
