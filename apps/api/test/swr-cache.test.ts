import { describe, expect, it } from "vitest";
import { SwrCache } from "../src/cache";

function clock(start = 1_000_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("SwrCache", () => {
  it("shares one load between concurrent callers and serves a fresh value from memory", async () => {
    const c = clock();
    const cache = new SwrCache<number>(60_000, 600_000, 10, c.now);
    let calls = 0;
    const load = async () => ++calls;
    const [a, b] = await Promise.all([cache.get("k", load), cache.get("K", load)]);
    expect([a, b, calls]).toEqual([1, 1, 1]);
    c.t += 59_000;
    expect(await cache.get("k", load)).toBe(1);
    expect(calls).toBe(1);
  });

  it("serves a stale value at once and refreshes it once in the background", async () => {
    const c = clock();
    const cache = new SwrCache<string>(60_000, 600_000, 10, c.now);
    await cache.get("k", async () => "old");
    c.t += 61_000;
    const next = deferred<string>();
    let calls = 0;
    const load = () => (calls++, next.promise);
    expect(await cache.get("k", load)).toBe("old");
    expect(await cache.get("k", load)).toBe("old");
    expect(calls).toBe(1);
    next.resolve("new");
    await flush();
    expect(await cache.get("k", load)).toBe("new");
    expect(calls).toBe(1);
  });

  it("keeps the stale value when a background refresh fails", async () => {
    const c = clock();
    const cache = new SwrCache<string>(60_000, 600_000, 10, c.now);
    await cache.get("k", async () => "old");
    c.t += 61_000;
    expect(await cache.get("k", async () => Promise.reject(new Error("rpc down")))).toBe("old");
    await flush();
    expect(await cache.get("k", async () => "new")).toBe("old");
    await flush();
    expect(await cache.get("k", async () => "newer")).toBe("new");
  });

  it("does not cache a failed first load and waits for a new load past the stale limit", async () => {
    const c = clock();
    const cache = new SwrCache<string>(60_000, 600_000, 10, c.now);
    await expect(cache.get("k", async () => Promise.reject(new Error("rpc down")))).rejects.toThrow("rpc down");
    expect(cache.size).toBe(0);
    await cache.get("k", async () => "a");
    c.t += 600_000;
    expect(await cache.get("k", async () => "b")).toBe("b");
  });

  it("waits for a new load when the caller asks for a refresh of an old enough value", async () => {
    const c = clock();
    const cache = new SwrCache<string>(60_000, 600_000, 10, c.now);
    await cache.get("k", async () => "a");
    c.t += 4_000;
    expect(await cache.get("k", async () => "b", 5_000)).toBe("a");
    c.t += 1_000;
    expect(await cache.get("k", async () => "c", 5_000)).toBe("c");
  });

  it("keeps at most maxEntries keys, dropping the least recently loaded", async () => {
    const c = clock();
    const cache = new SwrCache<string>(60_000, 600_000, 2, c.now);
    await cache.get("a", async () => "a1");
    await cache.get("b", async () => "b1");
    await cache.get("c", async () => "c1");
    expect(cache.size).toBe(2);
    expect(await cache.get("a", async () => "a2")).toBe("a2");
    expect(await cache.get("c", async () => "c2")).toBe("c1");
  });
});
