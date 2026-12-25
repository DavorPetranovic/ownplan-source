/**
 * A stair's plan symbol on the canvas: the stroke list of `stairPlanSymbol`
 * drawn with the stair style's pens and line types. Each stroke is resolved by
 * `resolveStairStroke` (the same call the style preview and print use), so
 * colour, plotted weight and dashes match them; renovation recolours and
 * re-dashes a stair like a wall.
 *
 * Width is the pen's true plotted weight at the plan scale (1 px in Thin mode
 * and when dimmed); a lit stair (selected or pre-highlighted) thickens its body
 * strokes. Dashes are tessellated in model mm; the arrow head and start mark
 * are always solid.
 */
import { useEffect, useMemo } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import {
  modelDashPattern,
  resolveStairStroke,
  type RenoContext,
  type RenovationStatus,
  type SceneModel,
  type StairSymbol,
  type StairSymbolRole,
} from '@core/index';
import { useDisplayPrefs } from '@state/displayPrefs';
import { trueWeightLine } from './BatchedEdges';
import { usePlanZoom } from './usePlanZoom';
import { dashedStairSegments } from './stairPlan2d';
import { useStable } from '../useStable';

/** The strokes of the flight itself: these thicken when the stair is lit. */
const BODY_ROLES: readonly StairSymbolRole[] = ['whole', 'lower', 'upper', 'break'];

type P3 = [number, number, number];

/** A filled arrow head: the ring as a triangle fan. */
const HeadFill = ({ ring, color, z }: { ring: [number, number][]; color: string; z: number }) => {
  const geom = useMemo(() => {
    const positions = new Float32Array(ring.length * 3);
    ring.forEach((p, i) => positions.set([p[0], p[1], z], i * 3));
    const indices: number[] = [];
    for (let i = 1; i + 1 < ring.length; i++) indices.push(0, i, i + 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    g.setIndex(indices);
    return g;
  }, [ring, z]);
  useEffect(() => () => geom.dispose(), [geom]);
  return (
    <mesh geometry={geom} frustumCulled={false}>
      <meshBasicMaterial color={color} side={THREE.DoubleSide} />
    </mesh>
  );
};

export const StairSymbolLines = ({
  symbol,
  model,
  status,
  reno,
  planScale,
  inkOverride,
  lit,
  dimmed,
  z,
}: {
  symbol: StairSymbol;
  model: SceneModel;
  status: RenovationStatus;
  reno: RenoContext | null;
  planScale: number;
  /** One colour for every stroke (selected, pre-highlighted, dimmed); absent = each stroke's pen colour. */
  inkOverride?: string;
  lit: boolean;
  dimmed: boolean;
  z: number;
}) => {
  const thin = useDisplayPrefs((s) => s.lineWeightMode) === 'thin';
  const zoom = usePlanZoom((s) => s.zoom);

  // Resolved and dashed once per symbol; a zoom only changes the widths below.
  // Stage 15: equal strokes and fills keep their arrays (useStable), so a commit that leaves the stair
  // alone rebuilds none of its lines.
  const strokes = useStable(useMemo(
    () =>
      symbol.strokes.flatMap((stroke) => {
        const a = resolveStairStroke(model, stroke.line, status, reno);
        if (a.hidden) return [];
        const pattern = stroke.role === 'head' ? [] : modelDashPattern(a.lineType, planScale);
        const points = dashedStairSegments(stroke.segments, pattern).flatMap(([p, q]): P3[] => [
          [p[0], p[1], z],
          [q[0], q[1], z],
        ]);
        return points.length >= 2 ? [{ role: stroke.role, color: a.color, weight: a.weight, points }] : [];
      }),
    [symbol, model, status, reno, planScale, z],
  ));
  const fills = useStable(useMemo(
    () =>
      symbol.fills.flatMap((fill) => {
        const a = resolveStairStroke(model, fill.line, status, reno);
        return a.hidden || fill.ring.length < 3 ? [] : [{ color: a.color, ring: fill.ring }];
      }),
    [symbol, model, status, reno],
  ));

  return (
    <>
      {strokes.map((s, i) => {
        const w = dimmed || thin ? 1 : trueWeightLine(s.weight, planScale, zoom).lineWidth;
        const lineWidth = lit && BODY_ROLES.includes(s.role) ? Math.max(w + 0.8, 2) : w;
        return <Line key={`${s.role}${i}`} points={s.points} segments color={inkOverride ?? s.color} lineWidth={lineWidth} />;
      })}
      {fills.map((f, i) => (
        <HeadFill key={i} ring={f.ring} color={inkOverride ?? f.color} z={z} />
      ))}
    </>
  );
};
