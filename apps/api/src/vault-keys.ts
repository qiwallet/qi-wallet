import { decodeEventLog, pad, toEventSelector, type Address, type Hex } from "viem";
import { errorKind, QUANTUM_VAULT_V3_ABI, type Logger } from "@qi/core";
import { LogsRpcError, type LogsClient } from "./logs/client";

const OPENED = toEventSelector("VaultOpened(address,bytes,uint256)");
const ROTATED = toEventSelector("KeyRotated(address,bytes)");
const FRESH_MS = 8_000;
const REQUESTS = 12;
const MAX_OWNERS = 500;

export interface VaultKey {
  publicKey: Hex;
  block: number;
  logIndex: number;
  hash: Hex;
}

export interface VaultKeysResponse {
  /** Every key the vault of this owner was opened with or rotated to, oldest first. */
  keys: VaultKey[];
  /** False while there is more of the chain to read; ask again. */
  complete: boolean;
}

export interface VaultKeysApi {
  keys(owner: Address): Promise<VaultKeysResponse>;
}

type Entry = { cursor: bigint; keys: VaultKey[]; caughtUp: boolean; at: number };

/**
 * The key history of one vault, read from the vault's own events so a receipt can be checked without
 * archive state. Public data; read only when somebody asks, and kept in memory for the few owners asked about.
 */
export class VaultKeys implements VaultKeysApi {
  private readonly owners = new Map<string, Entry>();
  private readonly busy = new Map<string, Promise<void>>();

  constructor(private readonly options: { logs: Pick<LogsClient, "head" | "step">; vault: Address; fromBlock: bigint; logger: Logger; now?: () => number }) {}

  async keys(owner: Address): Promise<VaultKeysResponse> {
    const id = owner.toLowerCase();
    const now = (this.options.now ?? Date.now)();
    let entry = this.owners.get(id);
    if (!entry || !entry.caughtUp || now - entry.at >= FRESH_MS) {
      let run = this.busy.get(id);
      if (!run) {
        run = this.refresh(id).finally(() => this.busy.delete(id));
        this.busy.set(id, run);
      }
      await run;
      entry = this.owners.get(id)!;
    }
    return { keys: entry.keys, complete: entry.caughtUp };
  }

  private async refresh(id: string): Promise<void> {
    const entry = this.owners.get(id) ?? { cursor: this.options.fromBlock, keys: [], caughtUp: false, at: 0 };
    this.owners.delete(id);
    this.owners.set(id, entry);
    if (this.owners.size > MAX_OWNERS) this.owners.delete(this.owners.keys().next().value!);
    try {
      const head = await this.options.logs.head();
      entry.caughtUp = entry.cursor > head;
      for (let i = 0; i < REQUESTS && entry.cursor <= head; i += 1) {
        const step = await this.options.logs.step({ address: this.options.vault, topics: [[OPENED, ROTATED], pad(id as Hex, { size: 32 })] }, entry.cursor, head, "forward").catch((error: unknown) => {
          if (error instanceof LogsRpcError && error.reason === "refused" && i < REQUESTS - 1) return null;
          throw error;
        });
        if (!step) continue;
        const found = step.logs
          .filter((l) => l.blockNumber >= entry.cursor && l.blockNumber <= step.to)
          .sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
        for (const log of found) {
          try {
            const e = decodeEventLog({ abi: QUANTUM_VAULT_V3_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
            if (e.eventName === "VaultOpened" || e.eventName === "KeyRotated") entry.keys.push({ publicKey: e.args.publicKey, block: Number(log.blockNumber), logIndex: log.logIndex, hash: log.transactionHash });
          } catch {
            // Not one of ours: skip it.
          }
        }
        entry.cursor = step.to + 1n;
        entry.caughtUp = entry.cursor > head;
      }
      entry.at = (this.options.now ?? Date.now)();
    } catch (error) {
      entry.caughtUp = false;
      this.options.logger.warn({ event: "vault_keys", kind: errorKind(error) }, "vault keys not read");
    }
  }
}
