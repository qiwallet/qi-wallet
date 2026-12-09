import { useEffect, useRef, useState, type ReactNode, type KeyboardEvent } from "react";
import { haptic } from "../lib/feedback";
import { settings } from "../lib/state";
import { useStore } from "../lib/store";
import { Icon } from "./icons";

type Props = { label: string; onConfirm: () => void; disabled?: boolean; busy?: boolean; tone?: "accent" | "danger" };

const HOLD_MS = 700;

export function HoldButton({ label, onConfirm, disabled, busy, tone = "accent" }: Props): ReactNode {
  const { holdToSign } = useStore(settings);
  const [holding, setHolding] = useState(false);
  const timer = useRef(0);
  const fire = useRef(onConfirm);
  fire.current = onConfirm;

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const start = (): void => {
    if (disabled || busy || !holdToSign) return;
    setHolding(true);
    timer.current = window.setTimeout(() => {
      setHolding(false);
      haptic("success");
      fire.current();
    }, HOLD_MS);
  };
  const cancel = (): void => {
    window.clearTimeout(timer.current);
    setHolding(false);
  };
  const tap = (): void => {
    if (disabled || busy || holdToSign) return;
    haptic("tap");
    fire.current();
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (holdToSign && (e.key === " " || e.key === "Enter") && !e.repeat) {
      e.preventDefault();
      start();
    }
  };
  const onKeyUp = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (e.key === " " || e.key === "Enter") cancel();
  };

  return (
    <button
      type="button"
      className={`hold ${tone} ${holding ? "holding" : ""} ${busy ? "busy" : ""}`}
      disabled={disabled}
      onClick={tap}
      onPointerDown={(e) => { if (e.button === 0) start(); }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onKey}
      onKeyUp={onKeyUp}
      aria-label={holdToSign ? `Press and hold to ${label.toLowerCase()}` : label}
    >
      <span className="hold-fill" aria-hidden="true" />
      <span className="hold-label">{busy ? <span className="spinner" aria-hidden="true" /> : null}{label}</span>
      {holdToSign && !busy && <span className="hold-hint" aria-hidden="true">{Icon.hold}Hold</span>}
    </button>
  );
}
