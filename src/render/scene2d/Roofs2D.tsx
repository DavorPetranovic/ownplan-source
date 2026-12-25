/**
 * Plan roofs. On a floor plan (v83): the eave outline of each roof on its home
 * storey, dashed as overhead. An unsolved roof shows its plate line dashed in
 * the danger colour. Stage 3: a roof is a pick candidate (`pick.ts` kind
 * 'roof'): it pre-highlights, shows selected, and a running Move draws it at
 * the live offset.
 *
 * On a roof plan (v87, `View.roofPlan`): eaves and verges solid, ridges, hips
 * and valleys as thin lines, the storey's walls dashed underneath and one fall
 * arrow per face with its pitch. The geometry comes from core
 * `roofs/roofPlan2d.ts`, the same resolver both sheet emitters print from.
 *
 * Roof parts (v101): a roof plan adds the fascia and gutter edges, downpipes
 * and skylight holes (`roofPartsSegments`); a floor plan adds the downpipes of
 * the roofs on its storey and above (`roofDownpipesOnPlan`).
 */
import { memo, useMemo, type ReactNode } from 'react';
import { Html, Line } from '@react-three/drei';
import * as THREE from 'three';
import { useStore, isMultiSelected } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import {
  circleRing,
  isRoofPlanView,
  roofDownpipesOnPlan,
  roofOverheadOutlines,
  roofPartsSegments,
  roofPlanSymbols,
  roofPlanWallStrokes,
  ROOF_PITCH_TEXT_PAPER,
  ROOF_RL_TEXT_PAPER,
  type RoofPlanOutline,
  type RoofPlanSymbol,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useRenoContext } from '../useRenoContext';
import { useTileLevelId, useTileView } from '../tileContext';
import { COLORS } from '../edgeStyle';

const Z = 0.025; // above the fills, under the stair symbols

/** Whether this tile shows a roof plan. */
export const useRoofPlanOn = (): boolean => isRoofPlanView(useTileView());

/** Children only on a floor plan; `fallback` on a roof plan (walls, stairs and the plan cut stand down there). */
export const FloorPlanOnly = ({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) =>
  useRoofPlanOn() ? <>{fallback}</> : <>{children}</>;

const RoofOutline2D = memo(({ o, dimmed }: { o: RoofPlanOutline; dimmed: boolean }) => {
  const active = useStore((s) => s.selectedRoofId === o.roofId || isMultiSelected(s.multiSelection, 'roof', o.roofId));
  const pre = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return c?.kind === 'roof' && c.id === o.roofId;
  });
  const dx = useStore((s) => (s.move?.target.kind === 'roof' && s.move.target.id === o.roofId ? s.move.dx : 0));
  const dy = useStore((s) => (s.move?.target.kind === 'roof' && s.move.target.id === o.roofId ? s.move.dy : 0));
  const points = useMemo(
    () => [...o.ring, o.ring[0]].map((p) => [p[0] + dx, p[1] + dy, Z] as [number, number, number]),
    [o.ring, dx, dy],
  );
  const lit = !dimmed && (active || pre || dx !== 0 || dy !== 0);
  const color = dimmed
    ? COLORS.gridMajor
    : active
      ? COLORS.selected
      : pre
        ? COLORS.preselect
        : o.solved
          ? COLORS.plain
          : COLORS.danger;
  return <Line points={points} color={color} lineWidth={lit ? 2 : 1} dashed dashSize={200} gapSize={120} />;
});
RoofOutline2D.displayName = 'RoofOutline2D';

/** Screen line widths (px) per roof line kind on a roof plan. */
const KIND_WIDTH = { eave: 2, verge: 2, ridge: 1.5, hip: 1, valley: 1 } as const;

/** Segments as one `segments` line's points. */
const segPoints = (segs: [Vec2, Vec2][]): [number, number, number][] => segs.flatMap(([a, b]) => [[a[0], a[1], Z], [b[0], b[1], Z]] as [number, number, number][]);

const labelStyle = (color: string) =>
  ({ color, fontSize: 11, whiteSpace: 'nowrap', pointerEvents: 'none', userSelect: 'none' }) as const;

const RoofPlanSymbol2D = memo(({ sym, dimmed, scale }: { sym: RoofPlanSymbol; dimmed: boolean; scale: number }) => {
  const active = useStore((s) => s.selectedRoofId === sym.roofId || isMultiSelected(s.multiSelection, 'roof', sym.roofId));
  const pre = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] : null;
    return c?.kind === 'roof' && c.id === sym.roofId;
  });
  const color = dimmed
    ? COLORS.gridMajor
    : active
      ? COLORS.selected
      : pre
        ? COLORS.preselect
        : sym.solved
          ? COLORS.plain
          : COLORS.danger;
  const heads = useMemo(() => {
    if (sym.arrows.length === 0) return null;
    const pos: number[] = [];
    for (const a of sym.arrows) for (const p of a.head) pos.push(p[0], p[1], Z);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return g;
  }, [sym.arrows]);
  if (!sym.solved)
    return sym.plate ? (
      <Line
        points={[...sym.plate, sym.plate[0]].map((p) => [p[0], p[1], Z] as [number, number, number])}
        color={color}
        lineWidth={1}
        dashed
        dashSize={200}
        gapSize={120}
      />
    ) : null;
  const lift = active || pre ? 0.5 : 0;
  const partSegs = sym.parts ? roofPartsSegments(sym.parts) : null;
  const partPoints = partSegs ? segPoints([...partSegs.trim, ...partSegs.downpipe, ...partSegs.opening]) : [];
  return (
    <>
      {partPoints.length > 0 && <Line points={partPoints} segments color={color} lineWidth={1} />}
      {sym.lines.map((l, i) => (
        <Line key={`l${i}`} points={[[l.a[0], l.a[1], Z], [l.b[0], l.b[1], Z]]} color={color} lineWidth={KIND_WIDTH[l.kind] + lift} />
      ))}
      {sym.arrows.map((a, i) => (
        <Line key={`a${i}`} points={[[a.tail[0], a.tail[1], Z], [a.tip[0], a.tip[1], Z]]} color={color} lineWidth={1} />
      ))}
      {heads && (
        <mesh geometry={heads} renderOrder={2}>
          <meshBasicMaterial color={color} side={THREE.DoubleSide} />
        </mesh>
      )}
      {/* The core gives each text's baseline centre (print); the screen centres
          the label half a text height above it, turned like the print. */}
      {sym.arrows.map((a, i) => {
        const pos: [number, number, number] = [a.labelAt[0], a.labelAt[1] + (ROOF_PITCH_TEXT_PAPER * scale) / 2, Z];
        return (
          <Html wrapperClass="plan-html" key={`t${i}`} position={pos} center style={{ pointerEvents: 'none' }}>
            <span style={labelStyle(color)}>{a.label}</span>
          </Html>
        );
      })}
      {sym.rlTexts.map((t, i) => {
        const h = (ROOF_RL_TEXT_PAPER * scale) / 2;
        const pos: [number, number, number] = [t.at[0] - Math.sin(t.rotation) * h, t.at[1] + Math.cos(t.rotation) * h, Z];
        const turn = { display: 'inline-block', transform: `rotate(${-t.rotation}rad)` };
        return (
          <Html wrapperClass="plan-html" key={`r${i}`} position={pos} center style={{ pointerEvents: 'none' }}>
            <span style={{ ...labelStyle(color), ...turn }}>{t.text}</span>
          </Html>
        );
      })}
    </>
  );
});
RoofPlanSymbol2D.displayName = 'RoofPlanSymbol2D';

/** A roof plan: the storey's walls dashed, then every roof on the storey and below. */
const RoofPlan2D = ({ dimmed }: { dimmed: boolean }) => {
  const model = useStore((s) => s.model);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const view = useTileView();
  const levelId = useTileLevelId();
  const reno = useRenoContext(dimmed);
  // The scale the canvas draws at (the working scale, else the display default), as saveCurrentView reads it.
  const workingScale = useStore((s) => s.workingScale);
  const prefScale = useDisplayPrefs((s) => s.planScale);
  const scale = workingScale ?? prefScale;
  const rl = view?.roofPlanRl === true;
  const symbols = useMemo(
    () => roofPlanSymbols(model, levelId, scale, { hiddenLayerIds, hiddenElementIds, reno, rl }),
    [model, levelId, scale, hiddenLayerIds, hiddenElementIds, reno, rl],
  );
  const walls = useMemo(() => roofPlanWallStrokes(model, levelId, { hiddenLayerIds, reno }), [model, levelId, hiddenLayerIds, reno]);
  const wallPoints = useMemo(
    () => walls.flatMap(([a, b]) => [[a[0], a[1], Z], [b[0], b[1], Z]] as [number, number, number][]),
    [walls],
  );
  return (
    <>
      {wallPoints.length > 0 && (
        <Line
          points={wallPoints}
          segments
          color={dimmed ? COLORS.gridMajor : COLORS.plain}
          lineWidth={1}
          dashed
          dashSize={150}
          gapSize={100}
        />
      )}
      {symbols.map((s) => (
        <RoofPlanSymbol2D key={s.roofId} sym={s} dimmed={dimmed} scale={scale} />
      ))}
    </>
  );
};

export const Roofs2D = () => {
  const roofs = useStore((s) => s.model.roofs);
  const levels = useStore((s) => s.model.levels);
  const parameters = useStore((s) => s.model.parameters);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const hiddenElementIds = useStore((s) => s.hiddenElementIds);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const levelId = useTileLevelId();
  const roofPlan = useRoofPlanOn();
  const dimmed = activeGroupId !== null || activeTerrainId !== null;
  const reno = useRenoContext(dimmed);
  const outlines = useMemo(
    () =>
      roofPlan ? [] : roofOverheadOutlines({ roofs, levels, parameters }, levelId, { hiddenLayerIds, hiddenElementIds, reno }),
    [roofPlan, roofs, levels, parameters, levelId, hiddenLayerIds, hiddenElementIds, reno],
  );
  const pipes = useMemo(() => {
    if (roofPlan) return [];
    const ds = roofDownpipesOnPlan({ roofs, levels, parameters }, levelId, { hiddenLayerIds, hiddenElementIds, reno });
    return segPoints(ds.flatMap((d) => circleRing(d.centre, d.diameter).map((p, i, r) => [p, r[(i + 1) % r.length]] as [Vec2, Vec2])));
  }, [roofPlan, roofs, levels, parameters, levelId, hiddenLayerIds, hiddenElementIds, reno]);
  if (roofPlan) return <RoofPlan2D dimmed={dimmed} />;
  if (outlines.length === 0 && pipes.length === 0) return null;
  return (
    <>
      {outlines.map((o) => (
        <RoofOutline2D key={o.roofId} o={o} dimmed={dimmed} />
      ))}
      {pipes.length > 0 && <Line points={pipes} segments color={dimmed ? COLORS.gridMajor : COLORS.plain} lineWidth={1} />}
    </>
  );
};
