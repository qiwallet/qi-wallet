import { useRef, type ReactNode, type MouseEvent, type PointerEvent } from "react";
import "./qubit-button.css";

type Props = {
  children: ReactNode;
  variant?: "accent" | "glass";
  size?: "md" | "sm";
  href?: string;
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  icon?: ReactNode;
  type?: "button" | "submit";
  disabled?: boolean;
};

const Arrow = (): ReactNode => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <path d="M5 12h13M13 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function QubitButton({ children, variant = "accent", size = "md", href, onClick, icon, type = "button", disabled }: Props): ReactNode {
  const ref = useRef<HTMLElement | null>(null);
  const frame = useRef(0);

  const onMove = (e: PointerEvent<HTMLElement>): void => {
    const el = ref.current;
    if (!el || e.pointerType !== "mouse") return;
    const r = el.getBoundingClientRect();
    const dx = (e.clientX - r.left) / r.width;
    const dy = (e.clientY - r.top) / r.height;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      el.style.setProperty("--mx", `${((dx - 0.5) * 12).toFixed(2)}px`);
      el.style.setProperty("--my", `${((dy - 0.5) * 8).toFixed(2)}px`);
      el.style.setProperty("--hx", `${(dx * 100).toFixed(1)}%`);
      el.style.setProperty("--hy", `${(dy * 100).toFixed(1)}%`);
    });
  };
  const onLeave = (): void => {
    const el = ref.current;
    if (!el) return;
    cancelAnimationFrame(frame.current);
    el.style.setProperty("--mx", "0px");
    el.style.setProperty("--my", "0px");
  };
  const ripple = (e: PointerEvent<HTMLElement>): void => {
    const el = ref.current;
    if (!el) return;
    const face = el.querySelector<HTMLElement>(".qb-face");
    if (!face) return;
    const r = face.getBoundingClientRect();
    const dot = document.createElement("span");
    dot.className = "qb-ripple";
    dot.style.left = `${e.clientX - r.left}px`;
    dot.style.top = `${e.clientY - r.top}px`;
    face.appendChild(dot);
    window.setTimeout(() => dot.remove(), 700);
  };

  const inner = (
    <>
      <span className="qb-base" aria-hidden="true" />
      <span className="qb-face">
        <span className="qb-label">{children}</span>
        <span className="qb-chip" aria-hidden="true">
          <span className="qb-chip-in">{icon ?? <Arrow />}</span>
          <span className="qb-chip-in qb-chip-next">{icon ?? <Arrow />}</span>
        </span>
        <span className="qb-shine" aria-hidden="true" />
      </span>
    </>
  );
  const common = {
    className: `qb qb-${variant} qb-${size}${disabled ? " qb-disabled" : ""}`,
    onPointerMove: onMove,
    onPointerLeave: onLeave,
    onPointerDown: ripple,
  };
  if (href) {
    return (
      <a {...common} href={href} ref={(n) => { ref.current = n; }} onClick={onClick ? (e) => { e.preventDefault(); onClick(e); } : undefined}>
        {inner}
      </a>
    );
  }
  return (
    <button {...common} type={type} disabled={disabled} ref={(n) => { ref.current = n; }} onClick={onClick}>
      {inner}
    </button>
  );
}
