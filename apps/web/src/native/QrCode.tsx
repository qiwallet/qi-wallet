import { useMemo, type ReactNode } from "react";
import { encode } from "uqr";

const R = 0.32;

function moduleRect(x: number, y: number): string {
  const s = 1 - 2 * R;
  return `M${x + R} ${y}h${s}a${R} ${R} 0 0 1 ${R} ${R}v${s}a${R} ${R} 0 0 1 -${R} ${R}h-${s}a${R} ${R} 0 0 1 -${R} -${R}v-${s}a${R} ${R} 0 0 1 ${R} -${R}z`;
}

function build(value: string): { size: number; path: string; eyes: [number, number][]; logo: number } {
  let qr = encode(value, { ecc: "H", border: 0 });
  const withLogo = qr.version < 7;
  if (!withLogo) qr = encode(value, { ecc: "M", border: 0 });
  const n = qr.size;
  const logo = withLogo ? Math.floor(n * 0.24) | 1 : 0;
  const lo = (n - logo) / 2;
  const hi = lo + logo;
  const inEye = (x: number, y: number): boolean => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  let path = "";
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!qr.data[y]?.[x] || inEye(x, y)) continue;
      if (logo && x >= lo - 0.5 && x < hi && y >= lo - 0.5 && y < hi) continue;
      path += moduleRect(x, y);
    }
  }
  return { size: n, path, eyes: [[0, 0], [n - 7, 0], [0, n - 7]], logo };
}

export function QrCode({ value, label }: { value: string; label: string }): ReactNode {
  const { size, path, eyes, logo } = useMemo(() => build(value), [value]);
  const pad = 2;
  const box = size + pad * 2;
  const c = box / 2;
  return (
    <svg className="qr" viewBox={`0 0 ${box} ${box}`} role="img" aria-label={label}>
      <rect width={box} height={box} rx={box * 0.08} className="qr-bg" />
      <g transform={`translate(${pad} ${pad})`} className="qr-ink">
        <path d={path} />
        {eyes.map(([x, y]) => (
          <g key={`${x}-${y}`}>
            <rect x={x + 0.5} y={y + 0.5} width={6} height={6} rx={1.9} fill="none" strokeWidth={1} className="qr-eye" />
            <rect x={x + 2} y={y + 2} width={3} height={3} rx={0.9} />
          </g>
        ))}
      </g>
      {logo > 0 && (
        <g>
          <rect x={c - logo / 2 + 0.4} y={c - logo / 2 + 0.4} width={logo - 0.8} height={logo - 0.8} rx={logo * 0.26} className="qr-logo-bg" />
          <image href="/brand/app-icon-192.png" x={c - logo / 2 + 1} y={c - logo / 2 + 1} width={logo - 2} height={logo - 2} />
        </g>
      )}
    </svg>
  );
}
