/**
 * A site's setback lines on the plan (v93, gap G27): each boundary edge with
 * a setback draws its line inside the lot, dashed, captioned with its
 * distance in the middle of the setback strip. Geometry from core
 * `setbackLines`, the same lines both print emitters draw.
 */
import { useMemo } from 'react';
import { Line, Html } from '@react-three/drei';
import { setbackLines, dashSegmentsAlong, SETBACK_INK, SETBACK_DASH, type Terrain } from '@core/index';
import { useDisplayPrefs } from '@state/displayPrefs';

const Z = 0.05;

export const SiteSetbacks2D = ({ terrain }: { terrain: Terrain }) => {
  const planScale = useDisplayPrefs((s) => s.planScale);
  const lines = useMemo(() => setbackLines(terrain), [terrain]);
  const points = useMemo(() => {
    const pattern = SETBACK_DASH.map((d) => d * planScale);
    const pts: [number, number, number][] = [];
    for (const l of lines)
      for (const [a, b] of l.segments)
        for (const [f, t] of dashSegmentsAlong(a, b, pattern)) pts.push([f[0], f[1], Z], [t[0], t[1], Z]);
    return pts;
  }, [lines, planScale]);
  if (lines.length === 0) return null;
  return (
    <>
      {points.length >= 2 && <Line points={points} segments color={SETBACK_INK} lineWidth={1.3} />}
      {lines.map((l) => (
        <Html key={l.edge} wrapperClass="plan-html" position={[l.labelAt[0], l.labelAt[1], Z]} center style={{ pointerEvents: 'none' }}>
          <div className="small" style={{ whiteSpace: 'nowrap', color: SETBACK_INK, transform: `rotate(${(-l.angle * 180) / Math.PI}deg)` }}>
            {l.label}
          </div>
        </Html>
      ))}
    </>
  );
};
