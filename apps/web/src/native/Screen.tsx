import { useEffect, useRef, useState, type ReactNode, type PointerEvent, type UIEvent } from "react";
import { Icon } from "./icons";

type Props = {
  title: string;
  subtitle?: string;
  back?: () => void;
  backLabel?: string;
  accessory?: ReactNode;
  top?: ReactNode;
  /** Pinned above the tab bar, outside the scroll area (a composer, for example). */
  footer?: ReactNode;
  children: ReactNode;
};

export function Screen({ title, subtitle, back, backLabel, accessory, top, footer, children }: Props): ReactNode {
  const [collapsed, setCollapsed] = useState(false);
  const shell = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  const hasFooter = footer !== undefined && footer !== null;

  // The scroll area leaves room for the footer, whose height changes as it grows.
  useEffect(() => {
    const el = foot.current;
    const root = shell.current;
    if (!el || !root) return;
    const sync = (): void => root.style.setProperty("--footer-h", `${el.offsetHeight}px`);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasFooter]);
  const drag = useRef({ x: 0, active: false });

  const onScroll = (e: UIEvent<HTMLDivElement>): void => {
    const next = e.currentTarget.scrollTop > 36;
    if (next !== collapsed) setCollapsed(next);
  };

  const onDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (!back || e.pointerType === "mouse") return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientX - rect.left > 24) return;
    drag.current = { x: e.clientX, active: true };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>): void => {
    if (!drag.current.active || !shell.current) return;
    shell.current.style.transform = `translate3d(${Math.max(0, e.clientX - drag.current.x)}px,0,0)`;
  };
  const onUp = (e: PointerEvent<HTMLDivElement>): void => {
    const el = shell.current;
    if (!drag.current.active || !el) return;
    drag.current.active = false;
    const dx = Math.max(0, e.clientX - drag.current.x);
    el.style.transition = "transform .28s cubic-bezier(.16,1,.3,1)";
    if (dx > el.offsetWidth * 0.28 && back) {
      el.style.transform = "translate3d(100%,0,0)";
      window.setTimeout(back, 200);
    } else {
      el.style.transform = "translate3d(0,0,0)";
      window.setTimeout(() => { el.style.transition = ""; }, 300);
    }
  };

  return (
    <div className="scr" ref={shell} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <header className={`scr-bar ${collapsed ? "collapsed" : ""}`}>
        {back ? (
          <button className="scr-back" onClick={back} aria-label={backLabel ? `Back to ${backLabel}` : "Back"}>
            {Icon.back}
            <span>{backLabel ?? "Back"}</span>
          </button>
        ) : <span />}
        <span className="scr-bar-title">{title}</span>
        <span className="scr-accessory">{accessory}</span>
      </header>
      <div className={`scr-body ${hasFooter ? "has-footer" : ""}`} onScroll={onScroll}>
        {top ?? (
          <div className="scr-large">
            <h1 className="display">{title}</h1>
            {subtitle && <p>{subtitle}</p>}
          </div>
        )}
        <div className="scr-content">{children}</div>
      </div>
      {hasFooter && <div className="scr-footer" ref={foot}>{footer}</div>}
    </div>
  );
}
