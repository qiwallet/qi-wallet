import { useSyncExternalStore } from "react";

export type Store<T> = {
  get: () => T;
  set: (next: T | ((prev: T) => T)) => void;
  subscribe: (fn: () => void) => () => void;
};

export function store<T>(initial: T, onSet?: (value: T) => void): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      const v = typeof next === "function" ? (next as (prev: T) => T)(value) : next;
      if (Object.is(v, value)) return;
      value = v;
      onSet?.(v);
      listeners.forEach((fn) => fn());
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  };
}

type Envelope<T> = { v: number; data: T };

function read<T>(key: string, version: number, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Envelope<T>;
    return parsed && parsed.v === version ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

export function persisted<T>(key: string, initial: T, version = 1): Store<T> {
  const s = store<T>(read(key, version, initial), (value) => {
    try {
      localStorage.setItem(key, JSON.stringify({ v: version, data: value }));
    } catch {
      return;
    }
  });
  window.addEventListener("storage", (e) => {
    if (e.key === key) s.set(read(key, version, initial));
  });
  return s;
}

export function useStore<T>(s: Store<T>): T {
  return useSyncExternalStore(s.subscribe, s.get, s.get);
}
