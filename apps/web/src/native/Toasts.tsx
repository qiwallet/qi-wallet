import type { ReactNode } from "react";
import { toasts } from "../lib/feedback";
import { useStore } from "../lib/store";
import { Glyph } from "./ui";

export function Toasts(): ReactNode {
  const list = useStore(toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          <Glyph tone={t.tone === "ok" ? "safe" : t.tone === "bad" ? "blocked" : "info"} size={16} />
          {t.text}
        </div>
      ))}
    </div>
  );
}
