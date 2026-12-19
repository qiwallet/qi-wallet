import type { BackupEnvelope } from "@qi/pq-crypto";
import type { Hex } from "viem";
import { MAINNET, type AutoLock } from "../shared/config";
import type { HistoryItem, Site } from "../shared/protocol";

export type WalletRecord = {
  address: Hex;
  kind: "phrase" | "key";
  /** Phrase or key plus the Quantum seed, sealed with the password (scrypt and AES-256-GCM). */
  envelope: BackupEnvelope;
  createdAt: number;
  backedUp: boolean;
};

/** Kept on disk. The record is useless without the password. */
export type DiskState = {
  record: WalletRecord | null;
  chainId: number;
  shield: boolean;
  autoLockMinutes: AutoLock;
  sites: Site[];
  history: HistoryItem[];
};

/** Kept in the browser's in-memory session store: gone on lock, on idle and when the browser closes. */
export type MemoryState = { key: Hex; lastActive: number };

export const EMPTY_DISK: DiskState = { record: null, chainId: MAINNET, shield: true, autoLockMinutes: 15, sites: [], history: [] };
export const HISTORY_LIMIT = 100;

export interface Area<T> {
  read(): Promise<T | null>;
  write(value: T | null): Promise<void>;
}
