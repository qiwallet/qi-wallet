import { useEffect, useRef, useState, type ReactNode } from "react";
import { QUANTUM_VAULT } from "../lib/quantum";
import { parsePayment, qrDetector, type PaymentTarget } from "../lib/scan";
import { Sheet } from "./Sheet";

export function Scanner({ open, onClose, onResult }: { open: boolean; onClose: () => void; onResult: (t: PaymentTarget) => void }): ReactNode {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  const done = useRef(onResult);
  done.current = onResult;

  useEffect(() => {
    if (!open) return;
    setError("");
    let stream: MediaStream | null = null;
    let raf = 0;
    let last = 0;
    let alive = true;
    const detector = qrDetector();
    const loop = async (t: number): Promise<void> => {
      if (!alive) return;
      const v = video.current;
      if (detector && v && v.readyState >= 2 && t - last > 180) {
        last = t;
        const codes = await detector.detect(v).catch(() => []);
        for (const c of codes) {
          const target = parsePayment(c.rawValue, QUANTUM_VAULT.address);
          if (target) {
            alive = false;
            done.current(target);
            return;
          }
        }
        if (codes.length > 0) setError("Not an address");
      }
      raf = requestAnimationFrame((n) => void loop(n));
    };
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then((s) => {
        stream = s;
        if (!alive) return s.getTracks().forEach((tr) => tr.stop());
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play();
        }
        raf = requestAnimationFrame((n) => void loop(n));
      })
      .catch(() => setError("Camera not available"));
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [open]);

  return (
    <Sheet open={open} onClose={onClose} title="Scan QR">
      <div className="scanner">
        <video ref={video} playsInline muted aria-label="Camera" />
        <span className="scanner-frame" aria-hidden="true"><i /><i /><i /><i /></span>
      </div>
      {error && <p className="msg bad">{error}</p>}
    </Sheet>
  );
}
