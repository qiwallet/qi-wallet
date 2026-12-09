import { createHmac, randomBytes } from "node:crypto";

/**
 * In-memory TTL cache keyed by an HMAC of the lookup key, with a key generated at boot, so the
 * process memory never holds a checked address as a map key.
 */
export class TtlCache<V> {
  private readonly entries = new Map<string, { created: number; expires: number; value: Promise<V> }>();
  private readonly secret = randomBytes(32);

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 5000,
    private readonly now: () => number = Date.now,
  ) {}

  private key(raw: string): string {
    return createHmac("sha256", this.secret).update(raw.toLowerCase()).digest("base64url");
  }

  /**
   * Returns the cached value or runs `load`; concurrent callers share one in-flight load. With
   * `refreshAfterMs`, an entry at least that old is replaced by a new load.
   */
  get(raw: string, load: () => Promise<V>, refreshAfterMs?: number): Promise<V> {
    const t = this.now();
    const key = this.key(raw);
    const hit = this.entries.get(key);
    if (hit && hit.expires > t && !(refreshAfterMs !== undefined && t - hit.created >= refreshAfterMs)) return hit.value;
    if (this.entries.size >= this.maxEntries) {
      for (const [k, e] of this.entries) if (e.expires <= t) this.entries.delete(k);
      if (this.entries.size >= this.maxEntries) {
        const oldest = this.entries.keys().next().value;
        if (oldest !== undefined) this.entries.delete(oldest);
      }
    }
    const value = load();
    this.entries.delete(key);
    this.entries.set(key, { created: t, expires: t + this.ttlMs, value });
    value.catch(() => this.entries.delete(key));
    return value;
  }
}

interface SwrEntry<V> {
  /** When the current value was loaded; meaningless until `loaded`. */
  at: number;
  loaded: boolean;
  value: V | undefined;
  pending: Promise<V> | null;
}

/**
 * Stale-while-revalidate cache, keyed by an HMAC like TtlCache. A value younger than `freshMs` is
 * served as is. An older one, up to `maxStaleMs`, is served at once while a single background load
 * replaces it; a failed refresh keeps the old value. A failed first load is not cached. At most
 * `maxEntries` keys are kept, least recently loaded dropped first.
 */
export class SwrCache<V> {
  private readonly entries = new Map<string, SwrEntry<V>>();
  private readonly secret = randomBytes(32);

  constructor(
    private readonly freshMs: number,
    private readonly maxStaleMs: number,
    private readonly maxEntries = 5000,
    private readonly now: () => number = Date.now,
  ) {}

  private key(raw: string): string {
    return createHmac("sha256", this.secret).update(raw.toLowerCase()).digest("base64url");
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * Returns the cached value, refreshing it as described above. With `refreshAfterMs`, a value at
   * least that old is not served: the caller waits for a new load.
   */
  get(raw: string, load: () => Promise<V>, refreshAfterMs?: number): Promise<V> {
    const key = this.key(raw);
    const hit = this.entries.get(key);
    if (!hit) {
      const entry: SwrEntry<V> = { at: 0, loaded: false, value: undefined, pending: null };
      this.insert(key, entry);
      return this.refresh(key, entry, load);
    }
    if (!hit.loaded) return this.refresh(key, hit, load);
    const age = this.now() - hit.at;
    if (refreshAfterMs !== undefined && age >= refreshAfterMs) return this.refresh(key, hit, load);
    if (age < this.freshMs) return Promise.resolve(hit.value as V);
    if (age < this.maxStaleMs) {
      void this.refresh(key, hit, load);
      return Promise.resolve(hit.value as V);
    }
    return this.refresh(key, hit, load);
  }

  private insert(key: string, entry: SwrEntry<V>): void {
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, entry);
  }

  /** One load per key at a time; concurrent callers share it. */
  private refresh(key: string, entry: SwrEntry<V>, load: () => Promise<V>): Promise<V> {
    if (entry.pending) return entry.pending;
    const pending = new Promise<V>((resolve) => resolve(load())).then(
      (value) => {
        entry.value = value;
        entry.loaded = true;
        entry.at = this.now();
        entry.pending = null;
        if (this.entries.get(key) === entry) this.insert(key, entry);
        return value;
      },
      (error: unknown) => {
        entry.pending = null;
        if (!entry.loaded && this.entries.get(key) === entry) this.entries.delete(key);
        throw error;
      },
    );
    entry.pending = pending;
    // A background refresh has no caller; its failure must not surface as an unhandled rejection.
    pending.catch(() => undefined);
    return pending;
  }
}
