import type { CSSProperties, ReactNode } from "react";
import type { Tone } from "../native/ui";

export type Blip = { id: string; address: string; tone: Tone };
export type Node = { label: string; tone: Tone };

const OUTER = 11;
const INNER = 7;

/** Fixed places on the disc, clear of the core and of each other, so a tap always meets one blip. */
const SLOTS: { x: number; y: number }[] = [
  ...ring(OUTER, 41, 0.3),
  ...ring(INNER, 27, 0.75),
];

function ring(count: number, radius: number, turn: number): { x: number; y: number }[] {
  return Array.from({ length: count }, (_, i) => {
    const a = ((i + turn) / count) * Math.PI * 2;
    return { x: 50 + Math.cos(a) * radius, y: 50 + Math.sin(a) * radius };
  });
}

/** Oldest first, so a blip keeps its place while newer ones arrive around it. */
function placed(blips: readonly Blip[]): (Blip & { x: number; y: number })[] {
  const free = new Set(SLOTS.keys());
  const out: (Blip & { x: number; y: number })[] = [];
  for (const b of [...blips].reverse()) {
    if (free.size === 0) break;
    let slot = (parseInt(b.address.slice(2, 10), 16) || 0) % SLOTS.length;
    while (!free.has(slot)) slot = (slot + 5) % SLOTS.length;
    free.delete(slot);
    out.push({ ...b, ...SLOTS[slot]! });
  }
  return out;
}

const at = (x: number, y: number): CSSProperties => ({ left: `${x}%`, top: `${y}%` });

/**
 * The radar disc. While idle it shows live addresses to tap; with a result it shows one point per
 * network that was read.
 */
export function RadarScope({ blips = [], nodes, scanning = false, onPick, children }: {
  blips?: readonly Blip[];
  nodes?: readonly Node[];
  scanning?: boolean;
  onPick?: (address: string) => void;
  children: ReactNode;
}): ReactNode {
  return (
    <div className={`scope ${scanning ? "scanning" : ""} ${nodes ? "done" : ""}`}>
      <svg className="scope-grid" viewBox="0 0 200 200" aria-hidden="true">
        <circle cx="100" cy="100" r="99" />
        <circle cx="100" cy="100" r="82" className="dash" />
        <circle cx="100" cy="100" r="54" className="dash" />
        <path d="M100 1v14M100 185v14M1 100h14M185 100h14" />
      </svg>
      <span className="scope-sweep" aria-hidden="true" />
      {!nodes && placed(blips).map((b) => (
        <button key={b.id} type="button" className={`blip s-${b.tone}`} style={at(b.x, b.y)} onClick={() => onPick?.(b.address)} disabled={scanning} aria-label={`Check ${b.address}`}>
          <i />
        </button>
      ))}
      {nodes?.map((n, i) => {
        const a = ((i + 0.5) / nodes.length) * Math.PI * 2 - Math.PI / 2;
        return (
          <span key={n.label} className={`scope-node s-${n.tone}`} style={at(50 + Math.cos(a) * 41, 50 + Math.sin(a) * 41)} title={n.label}>
            <i aria-hidden="true" />
          </span>
        );
      })}
      <div className="scope-core">{children}</div>
    </div>
  );
}
