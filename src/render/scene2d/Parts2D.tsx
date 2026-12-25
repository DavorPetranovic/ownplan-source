/**
 * Plan building parts (v99, gap G11). On a floor plan: each ramp's arrow up
 * its run with its gradient (in the danger colour when steeper than 1:14). On
 * a reflected ceiling plan (`View.partsPlan: 'ceiling'`): each ceiling's
 * outline and height. On a footing plan (`'footing'`): the merged footing
 * outline and each footing's size. The geometry comes from core
 * `parts/plan2d.ts`, the same resolver both sheet emitters print from.
 */
import { memo, useMemo } from 'react';
import { Html, Line } from '@react-three/drei';
import * as THREE from 'three';
import { useStore, isMultiSelected } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { partsPlanOf, partsPlanSymbols, PART_TEXT_PAPER, type PartOutline, type RampArrow } from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useRenoContext } from '../useRenoContext';
import { useTileLevelId, useTileView } from '../tileContext';
import { COLORS } from '../edgeStyle';

const Z = 0.026; // above the fills and the roof lines

const labelStyle = (color: string) =>
  ({ color, fontSize: 11, whiteSpace: 'nowrap', pointerEvents: 'none', userSelect: 'none' }) as const;

const pts = (ring: Vec2[]): [number, number, number][] => [...ring, ring[0]].map((p) => [p[0], p[1], Z]);

/** Selected or pre-selected (a part is a solid: its candidate is a face). */
const useLit = (id: string): { active: boolean; pre: boolean } => {
  const active = useStore((s) => s.selectedExtrusionId === id || isMultiSelected(s.multiSelection, 'extrusion', id));
  const pre = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return c?.kind === 'face' && c.id === id;
  });
  return { active, pre };
};

const colorOf = (dimmed: boolean, active: boolean, pre: boolean, base: string): string =>
  dimmed ? COLORS.gridMajor : active ? COLORS.selected : pre ? COLORS.preselect : base;

const Outline2D = memo(({ o, dimmed, scale, stroke }: { o: PartOutline; dimmed: boolean; scale: number; stroke: boolean }) => {
  const { active, pre } = useLit(o.id);
  const color = colorOf(dimmed, active, pre, COLORS.plain);
  const at: [number, number, number] = [o.labelAt[0], o.labelAt[1] + (PART_TEXT_PAPER * scale) / 2, Z];
  return (
    <>
      {(stroke || active || pre) &&
        o.rings.map((r, i) => <Line key={i} points={pts(r)} color={color} lineWidth={active || pre ? 2 : 1} />)}
      <Html wrapperClass="plan-html" position={at} center style={{ pointerEvents: 'none' }}>
        <span style={labelStyle(color)}>{o.label}</span>
      </Html>
    </>
  );
});
Outline2D.displayName = 'PartOutline2D';

const Ramp2D = memo(({ a, dimmed, scale }: { a: RampArrow; dimmed: boolean; scale: number }) => {
  const { active, pre } = useLit(a.id);
  const color = colorOf(dimmed, active, pre, a.status === 'steep' ? COLORS.danger : COLORS.plain);
  const head = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(a.head.flatMap((p) => [p[0], p[1], Z]), 3));
    return g;
  }, [a.head]);
  const at: [number, number, number] = [a.labelAt[0], a.labelAt[1] + (PART_TEXT_PAPER * scale) / 2, Z];
  return (
    <>
      <Line points={[[a.tail[0], a.tail[1], Z], [a.tip[0], a.tip[1], Z]]} color={color} lineWidth={1} />
      <mesh geometry={head} renderOrder={2}>
        <meshBasicMaterial color={color} side={THREE.DoubleSide} />
      </mesh>
      <Html wrapperClass="plan-html" position={at} center style={{ pointerEvents: 'none' }}>
        <span style={labelStyle(color)}>{a.label}</span>
      </Html>
    </>
  );
});
Ramp2D.displayName = 'Ramp2D';

export const Parts2D = () => {
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const workingScale = useStore((s) => s.workingScale);
  const prefScale = useDisplayPrefs((s) => s.planScale);
  const scale = workingScale ?? prefScale;
  const view = useTileView();
  const levelId = useTileLevelId();
  const mode = partsPlanOf(view);
  const dimmed = activeGroupId !== null || activeTerrainId !== null;
  const reno = useRenoContext(dimmed);
  const sym = useMemo(
    () => partsPlanSymbols(model, levelId, mode, scale, { hiddenLayerIds, hiddenElementIds, reno }),
    [model, levelId, mode, scale, hiddenLayerIds, hiddenElementIds, reno],
  );
  if (sym.outlines.length === 0 && sym.arrows.length === 0) return null;
  const color = dimmed ? COLORS.gridMajor : COLORS.plain;
  return (
    <>
      {sym.merged.map((r, i) => (
        <Line key={`m${i}`} points={pts(r)} color={color} lineWidth={2} />
      ))}
      {sym.outlines.map((o) => (
        <Outline2D key={o.id} o={o} dimmed={dimmed} scale={scale} stroke={o.part === 'ceiling'} />
      ))}
      {sym.arrows.map((a) => (
        <Ramp2D key={a.id} a={a} dimmed={dimmed} scale={scale} />
      ))}
    </>
  );
};
