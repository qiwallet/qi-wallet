import { useEffect, useRef, useState, type ReactNode } from "react";
import { gsap } from "../lib/motion";

export type AccordionItem = { id: string; head: ReactNode; body: ReactNode; tag?: string };

function Row({ item, open, onToggle }: { item: AccordionItem; open: boolean; onToggle: () => void }): ReactNode {
  const body = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    if (first.current) {
      first.current = false;
      gsap.set(el, { height: open ? "auto" : 0 });
      return;
    }
    gsap.killTweensOf(el);
    if (open) gsap.fromTo(el, { height: el.offsetHeight }, { height: "auto", duration: 0.7, ease: "expo.out" });
    else gsap.to(el, { height: 0, duration: 0.55, ease: "power3.inOut" });
  }, [open]);
  return (
    <div className={`acc-row ${open ? "open" : ""}`} data-reveal="up">
      <button className="acc-head" aria-expanded={open} aria-controls={`acc-${item.id}`} onClick={onToggle}>
        {item.tag && <span className="acc-tag mono">{item.tag}</span>}
        <span className="acc-title">{item.head}</span>
        <span className="acc-icon" aria-hidden="true"><i /><i /></span>
      </button>
      <div className="acc-body" id={`acc-${item.id}`} ref={body}>
        <div className="acc-inner">{item.body}</div>
      </div>
    </div>
  );
}

export function Accordion({ items, initial }: { items: AccordionItem[]; initial?: string }): ReactNode {
  const [open, setOpen] = useState<string | null>(initial ?? null);
  return (
    <div className="acc">
      {items.map((it) => (
        <Row key={it.id} item={it} open={open === it.id} onToggle={() => setOpen((cur) => (cur === it.id ? null : it.id))} />
      ))}
    </div>
  );
}
