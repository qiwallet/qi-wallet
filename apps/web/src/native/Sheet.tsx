import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type PointerEvent } from "react";
import { createPortal } from "react-dom";

export const SheetHost = createContext<HTMLElement | null>(null);

type Props = { open: boolean; onClose: () => void; title: string; children: ReactNode; accessory?: ReactNode };

export function Sheet({ open, onClose, title, children, accessory }: Props): ReactNode {
  const host = useContext(SheetHost);
  const panel = useRef<HTMLDivElement>(null);
  const start = useRef<number | null>(null);
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      const id = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true)));
      return () => cancelAnimationFrame(id);
    }
    setShown(false);
    const id = window.setTimeout(() => setMounted(false), 320);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    panel.current?.focus({ preventScroll: true });
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const down = (e: PointerEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).closest("button")) return;
    start.current = e.clientY;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>): void => {
    if (start.current === null || !panel.current) return;
    const dy = e.clientY - start.current;
    panel.current.style.transform = `translate3d(0,${dy > 0 ? dy : dy / 6}px,0)`;
  };
  const up = (e: PointerEvent<HTMLDivElement>): void => {
    if (start.current === null || !panel.current) return;
    const dy = e.clientY - start.current;
    start.current = null;
    panel.current.style.transform = "";
    if (dy > 90) onClose();
  };

  if (!host || !mounted) return null;

  return createPortal(
    <div className={`sheet ${shown ? "open" : ""}`}>
      <button className="sheet-scrim" onClick={onClose} aria-label="Close" tabIndex={-1} />
      <div className="sheet-panel" ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <div className="sheet-head" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <i className="sheet-grab" aria-hidden="true" />
          <h2 className="sheet-title display">{title}</h2>
          {accessory}
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>,
    host,
  );
}
