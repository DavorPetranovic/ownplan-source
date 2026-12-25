/**
 * Object plan symbols on the plan canvas (v90, decision D4): a placed object
 * whose type carries its own plan symbol draws it here, in place of its
 * members' linework, fills, hatches, plan cut and projection (Edges2D,
 * Fills2D, Hatch2D, PlanCut2D and Projections2D stand down for it). The
 * geometry comes from core (`groupPlanSymbolPaths`), the same paths the sheet
 * emitters print (planPrint.ts `planSymbolPrint`), in the same ink.
 *
 * Incremental scale stage 15: a symbol's local paths are flattened once per
 * def content (`localPlanSymbolPaths`) and placed by the object's transform;
 * each object's placed geometry is kept per group record, so a commit that
 * leaves an object alone keeps its arrays, and its strokes and fills are
 * members of the layer's plan chunks (PlanBatch2D) rather than a mesh and two
 * lines each.
 *
 * Display only: a click on the object goes through the group's pick
 * candidates, which still follow its members.
 */
import { memo, useMemo } from 'react';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import type { Vec2 } from '@core/geometry/vec2';
import {
  SYMBOL_INK,
  buildLevelIndex,
  drawsPlanSymbol,
  groupPlanSymbolPaths,
  isGroupHidden,
  isRenoHidden,
  isShownOnLevel,
  renoStyle,
  statusOf,
  type Group,
  type SymbolPaths,
} from '@core/index';
import { useStore } from '@state/store';
import { useTileLevelId, useTileReveal } from '../tileContext';
import { useRenoContext } from '../useRenoContext';
import { BatchFill, BatchLine, PlanBatch2D } from './PlanBatch2D';
import type { P3 } from './planBatch';

const Z_FILL = -0.55; // under the face highlight and edges, over fills
const Z_LINE = 0.05;

/** A flat fill of one ring as positions (z 0) and triangle indices, or null when it does not triangulate. */
const ringTriangles = (ring: Vec2[]): { positions: Float32Array; index: Uint32Array } | null => {
  if (ring.length < 3) return null;
  const flat: number[] = [];
  for (const p of ring) flat.push(p[0], p[1]);
  const tris = triangulateFlat(flat, []);
  if (tris.length === 0) return null;
  const positions = new Float32Array(ring.length * 3);
  ring.forEach((p, i) => positions.set([p[0], p[1], 0], i * 3));
  return { positions, index: new Uint32Array(tris) };
};

export interface SymbolGeom {
  fills: { positions: Float32Array; index: Uint32Array; color: string }[];
  solid: P3[];
  dashed: P3[];
}

/** Symbol paths as batch geometry: triangulated fills, solid and dashed strokes as segment pairs. */
export const symbolGeomOf = (paths: SymbolPaths): SymbolGeom => {
  const segs = (dashed: boolean): P3[] =>
    paths.strokes
      .filter((s) => s.dashed === dashed)
      .flatMap((s) => s.points.slice(1).flatMap((p, i) => [[s.points[i][0], s.points[i][1], Z_LINE] as P3, [p[0], p[1], Z_LINE] as P3]));
  return {
    fills: paths.fills.flatMap((f) => {
      const t = ringTriangles(f.ring);
      return t ? [{ ...t, color: f.color }] : [];
    }),
    solid: segs(false),
    dashed: segs(true),
  };
};

/** Each placed object's symbol geometry, kept per group record (an unchanged group keeps its object). */
const geomCache = new WeakMap<Group, SymbolGeom>();
export const symbolGeom = (g: Group): SymbolGeom => {
  const hit = geomCache.get(g);
  if (hit) return hit;
  const out = symbolGeomOf(groupPlanSymbolPaths(g));
  geomCache.set(g, out);
  return out;
};

/** One symbol as members of the enclosing PlanBatch2D. */
export const PlanSymbolView = memo(function PlanSymbolView({ geom, color, opacity }: { geom: SymbolGeom; color: string; opacity: number }) {
  return (
    <>
      {geom.fills.map((f, i) => (
        <BatchFill key={i} positions={f.positions} index={f.index} color={f.color} opacity={opacity} transparent depthWrite={false} renderOrder={-1.5} z={Z_FILL} layer={i} />
      ))}
      {geom.solid.length >= 2 && <BatchLine points={geom.solid} segments color={color} lineWidth={1} transparent opacity={opacity} />}
      {geom.dashed.length >= 2 && (
        <BatchLine points={geom.dashed} segments color={color} lineWidth={1} dashed dashSize={60} gapSize={40} transparent opacity={opacity} />
      )}
    </>
  );
});

export const PlanSymbols2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const revealHidden = useTileReveal();
  const levelId = useTileLevelId();
  const modelActive = activeGroupId === null && activeTerrainId === null && !revealHidden;
  const reno = useRenoContext(!modelActive);

  const drawn = useMemo(() => {
    const levelIndex = buildLevelIndex(model);
    const out: { id: string; geom: SymbolGeom; color: string }[] = [];
    for (const g of Object.values(model.groups)) {
      if (!drawsPlanSymbol(g) || g.id === activeGroupId) continue;
      if (isGroupHidden(g, hiddenLayerIds) || isRenoHidden(g, reno)) continue;
      if (!isShownOnLevel(g, levelId, levelIndex)) continue;
      out.push({ id: g.id, geom: symbolGeom(g), color: renoStyle(statusOf(g), reno)?.color ?? SYMBOL_INK });
    }
    return out;
  }, [model, activeGroupId, hiddenLayerIds, reno, levelId]);

  // Dimmed while another context (a group, a terrain) is open, as the rest of the model.
  const opacity = modelActive ? 1 : 0.35;
  return (
    <PlanBatch2D name="symbols">
      {drawn.map((d) => (
        <PlanSymbolView key={d.id} geom={d.geom} color={d.color} opacity={opacity} />
      ))}
    </PlanBatch2D>
  );
};
