/**
 * Apply a 2D region boolean to a terrain (Phase C — boundary reshape / site voids)
 * or one of its material regions (Phase B).
 *
 * A material region's `outline` is a **single ring** (no holes — it drapes onto the
 * surface and later regions overpaint earlier ones), so the mapper mirrors the
 * others but rejects any result that would need a hole. A cut-through splits it into
 * **sibling regions** (cheap — they overpaint), and an interior subtract (which
 * would leave a hole) is rejected: paint the base material back on top instead.
 */
import { cloneData } from '../cloneData';
import { type SceneModel, type Id } from '../types';
import { type Vec3 } from '../geometry/vec3';
import { polygonArea } from '../geometry/polygon';
import { unionRegion, subtractRegion, type Ring } from '../geometry/regionBoolean';
import {
  makeId,
  createPolygonProfile,
  replaceProfileRing,
  ensureTerrainRegionProfile,
  captureHiddenEdges,
  restoreHiddenEdges,
  pruneOrphanEdgeOverrides,
} from '../model';
import { type Link } from '../types';
import { sampleTerrainElevation } from '../terrain/triangulate';
import { envelopeAfterBoundaryRewrite } from '../site/edgeRemap';
import { type RegionBooleanOp, type RegionBooleanOutcome } from './types';

/**
 * Rim-elevation assigner for a boundary reshape. Priority per new vertex:
 * an old rim vertex at the same XY keeps its Z; a vertex on the old surface
 * samples it (barycentric TIN); a vertex outside (an added area) extends flat
 * from the nearest old rim vertex. Built BEFORE the terrain mutates.
 */
const makeRimZ = (terrain: SceneModel['terrains'][string]): ((x: number, y: number) => number) => {
  const rim: Vec3[] = [...terrain.boundary, ...(terrain.holes ?? []).flat()];
  const key = new Map<string, number>();
  for (const p of rim) key.set(`${Math.round(p[0] * 1e4)}|${Math.round(p[1] * 1e4)}`, p[2]);
  // Snapshot the pre-edit terrain for surface sampling (the caller mutates it).
  const before = cloneData(terrain);
  return (x, y) => {
    const exact = key.get(`${Math.round(x * 1e4)}|${Math.round(y * 1e4)}`);
    if (exact !== undefined) return exact;
    const sampled = sampleTerrainElevation(before, [x, y]);
    if (sampled !== null) return sampled;
    let best = 0;
    let bestD = Infinity;
    for (const p of rim) {
      const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
      if (d < bestD) {
        bestD = d;
        best = p[2];
      }
    }
    return best;
  };
};

/**
 * Reshape a terrain's boundary / punch a site void (Phase C). The boundary plus
 * existing holes form one piece; `add` unions the drawn ring into it, `subtract`
 * differences it out — a subtract fully inside the boundary becomes a **hole in
 * the mesh**. A result that would split the terrain into several pieces is
 * rejected (contours / spots / material regions can't be partitioned safely);
 * nibble from the edge instead. Rim Z for new vertices comes from the pre-edit
 * surface (see {@link makeRimZ}).
 */
export const applyTerrainBoolean = (
  m: SceneModel,
  terrainId: Id,
  op: RegionBooleanOp,
  cutter: Ring,
): RegionBooleanOutcome => {
  const terrain = m.terrains[terrainId];
  if (!terrain || terrain.boundary.length < 3 || cutter.length < 3)
    return { ok: false, reason: 'degenerate', createdIds: [] };

  const base = [
    {
      outer: terrain.boundary.map((p) => [p[0], p[1]]) as Ring,
      holes: (terrain.holes ?? []).map((h) => h.map((p) => [p[0], p[1]]) as Ring),
    },
  ];
  const res = op === 'add' ? unionRegion(base, cutter) : subtractRegion(base, cutter);
  if (!res.ok) return { ok: false, reason: res.reason, createdIds: [] };
  if (res.pieces.length !== 1) return { ok: false, reason: 'degenerate', createdIds: [] };

  const zOf = makeRimZ(terrain);
  const piece = res.pieces[0];
  const oldBoundary = terrain.boundary;
  terrain.boundary = piece.outer.map(([x, y]) => [x, y, zOf(x, y)] as Vec3);
  // v93: setbacks are keyed by edge index; carry each onto the new edges that
  // lie on its old edge.
  envelopeAfterBoundaryRewrite(terrain, oldBoundary);
  const holes = piece.holes.map((h) => h.map(([x, y]) => [x, y, zOf(x, y)] as Vec3));
  if (holes.length > 0) terrain.holes = holes;
  else delete terrain.holes;
  return { ok: true, createdIds: [] };
};

/** Boolean-edit a terrain material region's outline (Phase B). */
export const applyTerrainRegionBoolean = (
  m: SceneModel,
  terrainId: Id,
  regionId: Id,
  op: RegionBooleanOp,
  cutter: Ring,
): RegionBooleanOutcome => {
  const terrain = m.terrains[terrainId];
  const region = terrain?.regions[regionId];
  if (!region) return { ok: false, reason: 'degenerate', createdIds: [] };

  const base = [{ outer: region.outline, holes: [] as Ring[] }];
  const res = op === 'add' ? unionRegion(base, cutter) : subtractRegion(base, cutter);
  if (!res.ok) return { ok: false, reason: res.reason, createdIds: [] };
  // Single-ring only: a result needing a hole can't be stored (a region has no
  // holes). Reject so the user paints the base material on top instead.
  if (res.pieces.some((p) => p.holes.length > 0)) return { ok: false, reason: 'degenerate', createdIds: [] };

  const pieces = [...res.pieces].sort((a, b) => polygonArea(b.outer) - polygonArea(a.outer));
  region.outline = pieces[0].outer;

  // The outline is a closed profile of real edges: reshape it in place with the
  // same capture → rebuild → restore sandwich fill regions use, so unchanged
  // segments keep their per-view hidden state; links anchored to dropped edges
  // are pruned (the delete-path contract).
  ensureTerrainRegionProfile(m, region); // pre-v30 region: mint before reshaping
  const pid = region.outlineProfileId;
  const oldEdgeIds = new Set<Id>(pid ? m.profiles[pid]?.edgeIds ?? [] : []);
  const hiddenSnapshot = captureHiddenEdges(m, oldEdgeIds);
  if (pid) replaceProfileRing(m, pid, pieces[0].outer);
  for (const [lid, link] of Object.entries(m.links) as [Id, Link][]) {
    if (oldEdgeIds.has(link.referenceEdgeId) || oldEdgeIds.has(link.dependentEdgeId))
      delete m.links[lid];
  }

  const createdIds: Id[] = [];
  for (let i = 1; i < pieces.length; i++) {
    const sibId = makeId('region');
    terrain.regions[sibId] = {
      ...region,
      id: sibId,
      outline: pieces[i].outer,
      outlineProfileId: createPolygonProfile(
        m,
        pieces[i].outer,
        `${region.name ?? 'Region'} (${i + 1}) outline`,
      ),
    };
    createdIds.push(sibId);
  }

  // Re-hide any unchanged outline edge that was hidden before the reshape —
  // across the reshaped region and every sibling piece it split into.
  const newEdgeIds: Id[] = [];
  for (const r of [region, ...createdIds.map((id) => terrain.regions[id])]) {
    const p = r?.outlineProfileId ? m.profiles[r.outlineProfileId] : undefined;
    if (p) newEdgeIds.push(...p.edgeIds);
  }
  restoreHiddenEdges(m, hiddenSnapshot, newEdgeIds);
  pruneOrphanEdgeOverrides(m, oldEdgeIds);

  return { ok: true, createdIds };
};
