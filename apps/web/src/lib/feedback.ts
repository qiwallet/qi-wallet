import { store } from "./store";

export type Toast = { id: number; text: string; tone: "ok" | "bad" | "info" };

export const toasts = store<Toast[]>([]);

let seq = 0;

export function toast(text: string, tone: Toast["tone"] = "info"): void {
  const id = ++seq;
  toasts.set((list) => [...list.slice(-2), { id, text, tone }]);
  window.setTimeout(() => toasts.set((list) => list.filter((t) => t.id !== id)), 2400);
}

const PATTERNS = { tap: 10, success: [12, 40, 18], attention: [24, 60, 24], blocked: [40, 50, 40, 50, 40] } as const;

export function haptic(kind: keyof typeof PATTERNS): void {
  if ("vibrate" in navigator) navigator.vibrate(PATTERNS[kind] as number | number[]);
}

export async function copyText(text: string, done = "Copied"): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toast(done, "ok");
    haptic("tap");
    return true;
  } catch {
    toast("Copy failed", "bad");
    return false;
  }
}

export async function shareText(data: { title: string; text: string; url?: string }): Promise<"shared" | "copied" | "none"> {
  if (typeof navigator.share === "function") {
    try {
      await navigator.share(data);
      return "shared";
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return "none";
    }
  }
  return (await copyText(data.url ? `${data.text}\n${data.url}` : data.text)) ? "copied" : "none";
}
