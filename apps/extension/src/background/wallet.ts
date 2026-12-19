import { assessSigning, checkDomain, type AddressBookInput, type SigningVerdict } from "@qi/core";
import {
  accountAddress,
  checkPassword,
  createProvider,
  ERR,
  isAccountKey,
  KeyringError,
  normalizePhrase,
  openSecrets,
  parseBackupFile,
  phraseKey,
  ProviderRpcError,
  sealSecrets,
  signerFor,
  type RequestArgs,
  NEW_PHRASE_WORDS,
  type Review,
  type WalletSecrets,
} from "@qi/keyring";
import { newVaultSeed } from "@qi/pq-crypto";
import { getAddress, type Address, type Hex } from "viem";
import { AUTO_LOCK_CHOICES, CHAIN_IDS, INTERNAL, KNOWN_HOSTS } from "../shared/config";
import type { Draft, HistoryItem, Pending, Snapshot, UiOp, UiOps } from "../shared/protocol";
import { EMPTY_DISK, HISTORY_LIMIT, type Area, type DiskState, type MemoryState } from "./state";

/** An approval nobody answers is refused before the browser may stop the worker's event (five minutes). */
export const APPROVAL_TTL_MS = 4 * 60_000;

const NEEDS_KEY: ReadonlySet<string> = new Set(["eth_sendTransaction", "personal_sign", "eth_signTypedData_v4"]);
const CONNECTS: ReadonlySet<string> = new Set(["eth_requestAccounts", "wallet_requestPermissions"]);
/** EIP-1193: a request of this kind is already waiting for the user. */
const ALREADY_PENDING = -32002;

export interface Platform {
  disk: Area<DiskState>;
  memory: Area<MemoryState>;
  rpc(chainId: number, method: string, params: unknown[]): Promise<unknown>;
  /** Opens the approval window, or brings the open one forward. */
  openApproval(): Promise<void>;
  /** Forgets the approval window, which closes itself next. */
  releaseApproval(): void;
  /** Opens the create or import page. */
  openSetup(): Promise<void>;
  /** Called after every change the screens or connected pages may care about. */
  changed(snapshot: Snapshot, pagesToo: boolean): void;
  now(): number;
}

type Ask = Pending & { resolve: () => void; reject: (e: unknown) => void; timer: ReturnType<typeof setTimeout> };

const hex = (u: Uint8Array): string => Array.from(u, (b) => b.toString(16).padStart(2, "0")).join("");
const rejected = (message: string): ProviderRpcError => new ProviderRpcError(ERR.userRejected, message);

function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return origin;
  }
}

/**
 * The wallet behind every extension surface: storage, lock, site permissions and the approval queue.
 * It owns the only path to a signature, so Quantum Shield is enforced here and not in a screen.
 */
export class Wallet {
  private disk: DiskState = EMPTY_DISK;
  private memory: MemoryState | null = null;
  private asks: Ask[] = [];
  private seq = 0;
  private readonly ready: Promise<void>;

  constructor(private readonly platform: Platform) {
    this.ready = this.load();
  }

  private async load(): Promise<void> {
    const [disk, memory] = await Promise.all([this.platform.disk.read(), this.platform.memory.read()]);
    this.disk = { ...EMPTY_DISK, ...disk };
    this.memory = memory;
    await this.lockIfIdle();
  }

  // ---- State --------------------------------------------------------------------------------

  async snapshot(): Promise<Snapshot> {
    await this.ready;
    return this.view();
  }

  private view(): Snapshot {
    const { record, chainId, shield, autoLockMinutes, sites, history } = this.disk;
    return {
      address: record ? getAddress(record.address) : null,
      kind: record?.kind ?? null,
      backedUp: record?.backedUp ?? false,
      locked: this.memory === null,
      chainId,
      shield,
      autoLockMinutes,
      sites,
      history,
      pending: this.asks.map(({ resolve: _r, reject: _j, timer: _t, ...p }) => p),
    };
  }

  private async save(patch: Partial<DiskState>, pagesToo = false): Promise<void> {
    this.disk = { ...this.disk, ...patch };
    await this.platform.disk.write(this.disk);
    this.platform.changed(this.view(), pagesToo);
  }

  private async setMemory(next: MemoryState | null): Promise<void> {
    this.memory = next;
    await this.platform.memory.write(next);
  }

  // ---- Lock ---------------------------------------------------------------------------------

  /** Clears the key once the idle time has passed. Runs on a browser alarm and before every request. */
  async lockIfIdle(): Promise<void> {
    if (this.memory && this.platform.now() - this.memory.lastActive >= this.disk.autoLockMinutes * 60_000) await this.lock();
  }

  async tick(): Promise<void> {
    await this.ready;
    await this.lockIfIdle();
  }

  private async lock(): Promise<void> {
    await this.setMemory(null);
    this.platform.changed(this.view(), true);
  }

  private async touch(): Promise<void> {
    if (this.memory) await this.setMemory({ ...this.memory, lastActive: this.platform.now() });
  }

  private async unlock(password: string): Promise<void> {
    const secrets = await this.open(password);
    if (!secrets.accountKey) throw new KeyringError("bad_backup");
    await this.setMemory({ key: secrets.accountKey, lastActive: this.platform.now() });
    for (const ask of this.asks.filter((a) => a.kind === "unlock")) this.settle(ask, null);
    this.platform.changed(this.view(), true);
  }

  private async open(password: string): Promise<WalletSecrets> {
    if (!this.disk.record) throw new KeyringError("bad_backup");
    return openSecrets(this.disk.record.envelope, password);
  }

  // ---- Create, import, restore ----------------------------------------------------------------

  private async adopt(draft: Draft): Promise<string> {
    let secrets: WalletSecrets;
    const createdAt = new Date(this.platform.now()).toISOString();
    if (draft.from === "file") {
      secrets = await openSecrets(parseBackupFile(draft.text), draft.password);
    } else if (draft.from === "phrase") {
      checkPassword(draft.password);
      secrets = { mnemonic: normalizePhrase(draft.phrase), accountIndex: draft.index, accountKey: phraseKey(draft.phrase, draft.index), quantumSeed: null, createdAt };
    } else {
      checkPassword(draft.password);
      const key = `0x${draft.key.trim().replace(/^0x/i, "").toLowerCase()}`;
      if (!isAccountKey(key)) throw new KeyringError("bad_key");
      secrets = { accountKey: key, quantumSeed: null, createdAt };
    }
    if (!secrets.accountKey) throw new Error("seed_only");
    const address = accountAddress(secrets.accountKey).toLowerCase() as Hex;
    const current = this.disk.record;
    if (current && current.address !== address && !draft.replace) throw new Error("has_wallet");
    // A 24-word phrase brings its Quantum Key with it. Any other wallet gets a random Quantum seed, and
    // one in a backup file is kept as it is.
    const fromPhrase = secrets.mnemonic?.split(" ").length === NEW_PHRASE_WORDS;
    const quantumSeed = secrets.quantumSeed ?? (fromPhrase ? null : hex(newVaultSeed()));
    const envelope = await sealSecrets({ ...secrets, quantumSeed }, draft.password);
    const other = current !== null && current.address !== address;
    this.rejectAll("The wallet changed");
    await this.setMemory({ key: secrets.accountKey, lastActive: this.platform.now() });
    await this.save(
      {
        record: { address, kind: secrets.mnemonic ? "phrase" : "key", envelope, createdAt: this.platform.now(), backedUp: draft.from === "file" },
        // Sites were connected to the old account and the activity was its own.
        ...(other ? { sites: [], history: [] } : {}),
      },
      true,
    );
    return getAddress(address);
  }

  // ---- Approvals ------------------------------------------------------------------------------

  private async ask(p: Pick<Pending, "kind" | "origin" | "chainId"> & Partial<Pending>): Promise<void> {
    if (this.asks.some((a) => a.origin === p.origin)) throw new ProviderRpcError(ALREADY_PENDING, "A request is already waiting in Qi Wallet");
    const id = `${this.platform.now().toString(36)}-${++this.seq}`;
    const answered = new Promise<void>((resolve, reject) => {
      const ask: Ask = {
        imitates: null,
        review: null,
        verdict: null,
        ...p,
        id,
        resolve,
        reject,
        timer: setTimeout(() => this.settle(ask, rejected("The request expired")), APPROVAL_TTL_MS),
      };
      this.asks.push(ask);
    });
    // The handler below awaits this promise; a refusal before that must not surface as unhandled.
    answered.catch(() => undefined);
    this.platform.changed(this.view(), false);
    try {
      await this.platform.openApproval();
    } catch {
      const ask = this.asks.find((a) => a.id === id);
      if (ask) this.settle(ask, rejected("The approval window could not open"));
    }
    return answered;
  }

  private settle(ask: Ask, error: unknown): void {
    clearTimeout(ask.timer);
    this.asks = this.asks.filter((a) => a !== ask);
    if (error === null) ask.resolve();
    else ask.reject(error);
    this.platform.changed(this.view(), false);
  }

  /** Closing the approval window refuses whatever was waiting in it. */
  rejectAll(message = "Rejected in Qi Wallet"): void {
    for (const ask of [...this.asks]) this.settle(ask, rejected(message));
  }

  private answer(id: string, ok: boolean): void {
    const ask = this.asks.find((a) => a.id === id);
    if (!ask) return;
    if (!ok) return this.settle(ask, rejected("Rejected in Qi Wallet"));
    if (!this.memory) throw new Error("locked");
    const stopped = this.disk.shield && (ask.imitates !== null || ask.verdict?.tone === "blocked");
    if (stopped) throw new Error("blocked");
    this.settle(ask, null);
  }

  // ---- Provider -------------------------------------------------------------------------------

  private site(origin: string): DiskState["sites"][number] | undefined {
    return this.disk.sites.find((s) => s.origin === origin);
  }

  private chainOf(origin: string): number {
    return this.site(origin)?.chainId ?? this.disk.chainId;
  }

  private accounts(origin: string): Address[] {
    if (!this.memory || !this.disk.record) return [];
    return origin === INTERNAL || this.site(origin) ? [getAddress(this.disk.record.address)] : [];
  }

  /** Past recipients, so an address that imitates one of them is caught. */
  private recipients(): AddressBookInput[] {
    const first = new Map<string, AddressBookInput>();
    for (const h of this.disk.history) if (h.to) first.set(h.to.toLowerCase(), { address: h.to, addedAt: h.at });
    return [...first.values()];
  }

  private async connect(origin: string): Promise<Address[]> {
    const domain = checkDomain(hostOf(origin), KNOWN_HOSTS);
    await this.ask({ kind: "connect", origin, chainId: this.disk.chainId, imitates: domain.status === "lookalike" ? domain.target : null });
    await this.touch();
    await this.save({ sites: [...this.disk.sites.filter((s) => s.origin !== origin), { origin, chainId: this.disk.chainId, connectedAt: this.platform.now() }] }, true);
    return this.accounts(origin);
  }

  private async setChain(origin: string, chainId: number): Promise<void> {
    if (origin === INTERNAL) return this.save({ chainId });
    const site = this.site(origin);
    if (!site) throw new ProviderRpcError(ERR.unauthorized, "Connect this site to Qi Wallet first");
    await this.save({ sites: this.disk.sites.map((s) => (s === site ? { ...s, chainId } : s)) }, true);
  }

  private async review(review: Review): Promise<SigningVerdict> {
    const verdict = assessSigning({
      kind: review.kind,
      payload: review.payload,
      chainId: review.chainId,
      origin: review.origin,
      from: review.from,
      addressBook: this.recipients(),
    });
    await this.ask({ kind: "review", origin: review.origin, chainId: review.chainId, review, verdict });
    await this.touch();
    return verdict;
  }

  /** One request from a page (its browser-reported origin) or from the extension's own Send screen. */
  async request(origin: string, args: RequestArgs): Promise<unknown> {
    await this.ready;
    await this.lockIfIdle();
    const method = typeof args?.method === "string" ? args.method : "";
    const known = origin === INTERNAL || this.site(origin) !== undefined;
    if (CONNECTS.has(method) && !this.disk.record) {
      await this.platform.openSetup();
      throw new ProviderRpcError(ERR.unauthorized, "Set up Qi Wallet first");
    }
    if (this.disk.record && !this.memory && known && (NEEDS_KEY.has(method) || CONNECTS.has(method))) {
      await this.ask({ kind: "unlock", origin, chainId: this.chainOf(origin) });
    }

    let sent: { review: Review; verdict: SigningVerdict } | null = null;
    const handle = createProvider({
      chains: CHAIN_IDS,
      chainId: () => this.chainOf(origin),
      switchChain: (id) => this.setChain(origin, id),
      accounts: (o) => this.accounts(o),
      connect: (o) => this.connect(o),
      disconnect: (o) => this.forget(o),
      signer: (from) => (this.memory && this.disk.record?.address === from.toLowerCase() ? signerFor(this.memory.key) : null),
      rpc: (id, m, params) => this.platform.rpc(id, m, params),
      review: async (r) => {
        sent = { review: r, verdict: await this.review(r) };
      },
    });
    const value = await handle(origin, args);
    if (method === "eth_sendTransaction" && sent && typeof value === "string") await this.remember(value, sent);
    return value;
  }

  private async remember(hash: string, { review, verdict }: { review: Review; verdict: SigningVerdict }): Promise<void> {
    const { intent, summary } = verdict.result;
    const tx = review.payload as { to?: string; value?: string };
    const to = intent.type === "erc20_transfer" || intent.type === "native_transfer" ? intent.to : null;
    const item: HistoryItem = { hash, chainId: review.chainId, at: this.platform.now(), origin: review.origin, to, value: tx.value ?? "0x0", code: summary.code, params: summary.params };
    await this.save({ history: [item, ...this.disk.history].slice(0, HISTORY_LIMIT) });
  }

  private async forget(origin: string): Promise<void> {
    if (this.site(origin)) await this.save({ sites: this.disk.sites.filter((s) => s.origin !== origin) }, true);
  }

  // ---- Operations for the extension's own pages -------------------------------------------------

  private readonly ops: { [K in UiOp]: (args: UiOps[K]["args"]) => Promise<UiOps[K]["value"]> } = {
    save: (draft) => this.adopt(draft),
    unlock: async ({ password }) => {
      await this.unlock(password);
      return null;
    },
    lock: async () => {
      this.rejectAll("Qi Wallet was locked");
      await this.lock();
      return null;
    },
    reveal: async ({ password }) => {
      const s = await this.open(password);
      if (s.mnemonic) return { kind: "phrase", secret: s.mnemonic };
      if (!s.accountKey) throw new KeyringError("bad_backup");
      return { kind: "key", secret: s.accountKey };
    },
    backup: async ({ password }) => {
      // The stored envelope already is a backup file; opening it proves the password the user will need.
      await this.open(password);
      const record = this.disk.record!;
      await this.save({ record: { ...record, backedUp: true } });
      return JSON.stringify(record.envelope, null, 2);
    },
    remove: async () => {
      this.rejectAll("The wallet was removed");
      await this.setMemory(null);
      await this.save({ ...EMPTY_DISK }, true);
      return null;
    },
    answer: async ({ id, ok }) => {
      this.answer(id, ok);
      return null;
    },
    done: async () => {
      if (this.asks.length > 0) return false;
      this.platform.releaseApproval();
      return true;
    },
    chain: async ({ chainId }) => {
      if (!CHAIN_IDS.includes(chainId)) throw new Error("bad_chain");
      await this.save({ chainId });
      return null;
    },
    shield: async ({ on }) => {
      await this.save({ shield: on });
      return null;
    },
    autoLock: async ({ minutes }) => {
      if (!AUTO_LOCK_CHOICES.includes(minutes)) throw new Error("bad_minutes");
      await this.save({ autoLockMinutes: minutes });
      return null;
    },
    forget: async ({ origin }) => {
      await this.forget(origin);
      return null;
    },
    request: (args) => this.request(INTERNAL, args),
  };

  async run<K extends UiOp>(op: K, args: UiOps[K]["args"]): Promise<UiOps[K]["value"]> {
    await this.ready;
    const fn = Object.hasOwn(this.ops, op) ? this.ops[op] : null;
    if (!fn) throw new Error("bad_op");
    await this.lockIfIdle();
    await this.touch();
    return fn(args);
  }
}
