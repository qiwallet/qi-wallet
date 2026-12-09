import type { Hex } from "./wallet";

export type PaymentTarget = { address: Hex; chainId: number | null; valueWei: bigint | null; toVault: boolean };

type Detector = { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };
type DetectorCtor = new (opts: { formats: string[] }) => Detector;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function detectorCtor(): DetectorCtor | null {
  return (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector ?? null;
}

export const canScan = (): boolean => detectorCtor() !== null && typeof navigator.mediaDevices?.getUserMedia === "function";

export function qrDetector(): Detector | null {
  const Ctor = detectorCtor();
  return Ctor ? new Ctor({ formats: ["qr_code"] }) : null;
}

function weiFrom(raw: string | null): bigint | null {
  if (!raw) return null;
  const m = /^(\d+)(?:\.(\d+))?(?:e(\d+))?$/i.exec(raw.trim());
  if (!m) return null;
  const [, int = "0", frac = "", exp = "0"] = m;
  const e = Number(exp);
  if (frac.length > e) return null;
  return BigInt(int + frac.padEnd(e, "0"));
}

export function parsePayment(text: string, vault: Hex | null = null): PaymentTarget | null {
  const raw = text.trim();
  if (ADDRESS.test(raw)) return { address: raw.toLowerCase() as Hex, chainId: null, valueWei: null, toVault: false };
  const m = /^ethereum:(?:pay-)?(0x[0-9a-fA-F]{40})(?:@(\d+))?(?:\/([A-Za-z0-9_]+))?(?:\?(.*))?$/.exec(raw);
  if (!m) return null;
  const [, target = "", chain, fn, qs = ""] = m;
  const params = new URLSearchParams(qs);
  const chainId = chain ? Number(chain) : null;
  if (fn === "depositTo") {
    const owner = params.get("address") ?? "";
    if (!ADDRESS.test(owner)) return null;
    const isOurVault = vault !== null && target.toLowerCase() === vault.toLowerCase();
    return { address: owner.toLowerCase() as Hex, chainId, valueWei: weiFrom(params.get("value")), toVault: isOurVault };
  }
  if (fn) return null;
  return { address: target.toLowerCase() as Hex, chainId, valueWei: weiFrom(params.get("value")), toVault: false };
}
