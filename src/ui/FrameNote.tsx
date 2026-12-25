/** A word over a drawing's frame on the open sheet while what it shows is on its way. Screen only. */
import { useEffect, useState, type ReactNode } from 'react';
import type { Viewport } from '@core/index';

/** Seconds since `from`, counting while shown. */
export const useSeconds = (from: number): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return Math.max(0, Math.round((now - from) / 1000));
};

/** Height of the words, paper mm: they grow with the frame, so a large sheet seen whole still shows them. */
const textOf = (frameWidth: number): number => Math.min(10, Math.max(3.5, frameWidth / 28));

export const FrameNote = ({ vp, pageH, children }: { vp: Viewport; pageH: number; children: ReactNode }) => {
  const r = vp.sheetRect;
  const top = pageH - r.y - r.h;
  const text = textOf(r.w);
  return (
    <g pointerEvents="none">
      <rect x={r.x} y={top} width={r.w} height={text * 2} fill="#f1f5f9" opacity={0.92} />
      <text x={r.x + text * 0.6} y={top + text * 1.35} fontSize={text} fill="#334155">
        {children}
      </text>
    </g>
  );
};
