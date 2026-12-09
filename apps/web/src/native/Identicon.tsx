import { useMemo, type ReactNode } from "react";

type Dot = { x: number; y: number; r: number; o: number };

function dotsFor(address: string): Dot[] {
  const raw = address.toLowerCase().replace(/^0x/, "").padEnd(40, "0").slice(0, 40);
  const bytes = Array.from({ length: 20 }, (_, i) => parseInt(raw.slice(i * 2, i * 2 + 2), 16) || 0);
  const folded = bytes.slice(0, 8);
  bytes.slice(8).forEach((b, i) => { folded[i % 8] = (folded[i % 8]! ^ ((b << (i % 3)) & 0xff)) & 0xff; });
  const bit = (n: number): number => (folded[Math.floor(n / 8) % 8]! >> (n % 8)) & 1;
  const slots: { x: number; y: number }[] = [];
  for (let row = 0; row < 5; row++) {
    const xs = row % 2 ? [11.5, 20.5] : [7, 16, 25];
    xs.forEach((x) => slots.push({ x, y: 9 + row * 8 }));
  }
  let cells = slots.map((s, i) => ({ ...s, on: bit(i * 4) === 1, size: bit(i * 4 + 1) * 2 + bit(i * 4 + 2), dim: bit(i * 4 + 3) }));
  if (cells.filter((c) => c.on).length < 5) cells = cells.map((c) => ({ ...c, on: !c.on }));
  const dots: Dot[] = [];
  for (const c of cells) {
    if (!c.on) continue;
    const r = [2.2, 2.8, 3.4, 4][c.size]!;
    const o = c.dim ? 0.5 : 1;
    dots.push({ x: c.x, y: c.y, r, o });
    if (c.x !== 25) dots.push({ x: 50 - c.x, y: c.y, r, o });
  }
  return dots;
}

export function Identicon({ address, size = 40 }: { address: string; size?: number }): ReactNode {
  const dots = useMemo(() => dotsFor(address), [address]);
  return (
    <svg className="identicon" viewBox="0 0 50 50" width={size} height={size} aria-hidden="true">
      <rect x="0.75" y="0.75" width="48.5" height="48.5" rx="15" className="identicon-bg" />
      {dots.map((d, i) => <circle key={i} cx={d.x} cy={d.y} r={d.r} opacity={d.o} className="identicon-dot" />)}
    </svg>
  );
}
