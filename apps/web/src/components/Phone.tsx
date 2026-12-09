import { forwardRef, type ReactNode, type CSSProperties } from "react";
import { Screens, type ScreenId } from "../screens/Screens";
import "./phone.css";

type Props = {
  screen: ScreenId;
  width?: number;
  className?: string;
  style?: CSSProperties;
};

const SLICES = [-1.4, -0.95, -0.5, 0, 0.5, 0.95, 1.4];

export const Phone = forwardRef<HTMLDivElement, Props>(function Phone({ screen, width = 300, className, style }, ref): ReactNode {
  return (
    <div className={`phone-stage ${className ?? ""}`} style={{ ...style, ["--pwmax" as string]: `${width}px` }}>
      <div className="phone" ref={ref}>
        {SLICES.map((z) => (
          <div key={z} className="phone-slice" style={{ transform: `translateZ(${z}em)` }} aria-hidden="true" />
        ))}
        <div className="phone-back" aria-hidden="true">
          <img src="/brand/qi-mark-flat.svg" alt="" width="120" height="120" />
        </div>
        <div className="phone-front">
          <div className="phone-btn phone-btn-a" aria-hidden="true" />
          <div className="phone-btn phone-btn-b" aria-hidden="true" />
          <div className="phone-screen">
            <div className="phone-status" aria-hidden="true">
              <span className="mono">9:41</span>
              <span className="phone-island" />
              <span className="phone-bars">
                <i /><i /><i />
              </span>
            </div>
            <Screens active={screen} />
          </div>
          <div className="phone-glare" aria-hidden="true" />
        </div>
      </div>
      <div className="phone-shadow" aria-hidden="true" />
    </div>
  );
});
