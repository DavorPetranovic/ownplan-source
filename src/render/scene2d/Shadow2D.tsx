/**
 * Ground shadows on the plan (gap G21). Two sources:
 *
 * - A shadow study view (`View.shadowStudy`) in this tile draws its shadows
 *   exactly as they print: the fills and hatch of `shadowLayer`, the same
 *   primitives the sheet, SVG and PDF draw.
 * - The live overlay (View ▸ Shadow Study ▸ Show on plan) casts the council
 *   set (9 am, 12 noon, 3 pm) for the overlay's date as translucent fills.
 *
 * Geometry comes from `core/solar` (every solid, projected triangles unioned
 * through the polygon-boolean-2d slot). Top-level only.
 */
import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import * as THREE from 'three';
import {
  councilShadowTimes,
  shadowLayer,
  shadowsAt,
  viewShadows,
  viewScaleOf,
  type PlanPrintLayer,
} from '@core/index';
import { type Vec2 } from '@core/geometry/vec2';
import { useStore } from '@state/store';
import { useTileReveal, useTileView } from '../tileContext';
import { useRenoContext } from '../useRenoContext';

const Z = -0.6; // below the face fills, so shadows read as ground
const ZH = -0.55; // hatch just over its fill

const shapeFromRings = (rings: Vec2[][]): THREE.Shape => {
  const ringPath = <P extends THREE.Path>(p: P, ring: Vec2[]): P => {
    p.moveTo(ring[0][0], ring[0][1]);
    for (let i = 1; i < ring.length; i++) p.lineTo(ring[i][0], ring[i][1]);
    p.closePath();
    return p;
  };
  const s = ringPath(new THREE.Shape(), rings[0]);
  for (const h of rings.slice(1)) if (h.length >= 3) s.holes.push(ringPath(new THREE.Path(), h));
  return s;
};

const LayerFills = ({ layer, opacity, prefix }: { layer: PlanPrintLayer; opacity: number; prefix: string }) => (
  <>
    {layer.fills.map((f, i) =>
      f.rings[0]?.length >= 3 ? (
        <mesh key={`${prefix}${i}`} position={[0, 0, Z]} renderOrder={-2.2}>
          <shapeGeometry args={[shapeFromRings(f.rings)]} />
          <meshBasicMaterial color={f.color} transparent opacity={opacity} depthWrite={false} />
        </mesh>
      ) : null,
    )}
  </>
);

export const Shadow2D = () => {
  const model = useStore((s) => s.model);
  const solar = useStore((s) => s.solar);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const view = useTileView();
  const reveal = useTileReveal();
  const modelActive = useStore((s) => s.activeGroupId === null && s.activeTerrainId === null) && !reveal;
  const reno = useRenoContext(!modelActive);

  // The shadow study view's own diagram, as it prints.
  const study = useMemo(() => {
    if (!modelActive || !view) return null;
    const s = viewShadows(model, view);
    return s ? shadowLayer(s, viewScaleOf(view, model)) : null;
  }, [model, view, modelActive]);

  // The live overlay: the council hours on the overlay's date.
  const live = useMemo(() => {
    if (!modelActive || !solar.showShadows || study) return [];
    return councilShadowTimes(solar.date.year).map((t) => {
      const s = shadowsAt(model, { ...t, date: solar.date }, { hiddenLayerIds, reno });
      return { hour: t.hour, layer: shadowLayer(s, view ? viewScaleOf(view, model) : 100) };
    });
  }, [model, solar, modelActive, hiddenLayerIds, reno, study, view]);

  if (!modelActive) return null;
  return (
    <>
      {study && (
        <>
          <LayerFills layer={study} opacity={1} prefix="s" />
          {study.strokes.map((st, i) => (
            <Line
              key={`h${i}`}
              points={st.segments.flatMap(([a, b]) => [
                [a[0], a[1], ZH] as [number, number, number],
                [b[0], b[1], ZH] as [number, number, number],
              ])}
              segments
              color={st.color}
              lineWidth={0.8}
            />
          ))}
        </>
      )}
      {live.map((l) => (
        <LayerFills key={l.hour} layer={{ ...l.layer, strokes: [] }} opacity={0.18} prefix={`l${l.hour}-`} />
      ))}
    </>
  );
};
