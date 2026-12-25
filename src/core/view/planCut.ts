/**
 * **Plan cut** (v73): the plan drawn as a real horizontal cut plus a top-down
 * projection, the way Revit draws a floor plan, instead of per-type plan
 * symbols.
 *
 * A storey's plan has a **view range**: everything is cut at `cutZ` (poché +
 * heavy outline) and what lies between `bottomZ` and `cutZ` is projected from
 * above (thin linework, hidden lines removed by the render layer's HLR).
 * Things above the cut are not drawn. **Plan regions** give an area of the plan
 * its own view range; their results are clipped to the region outline.
 *
 * Caching contract (render layer, hlrCache / PlanCut2D): an element's 2D result
 * depends only on its mesh content and the view range, so the key is
 * `hlrKey(mesh) + rangeKey(range)`; pens, colours and plan moves of
 * placed models are applied at draw time and never invalidate it.
 *
 * Pure module: no three.js, no React.
 */
import { polyBool } from '../blocks/polygon-boolean-2d';
import { type Id, type SceneModel, type PlanRegion, type Stair, DEFAULT_PLAN_CUT_HEIGHT, isFreeOpening } from '../types';
import { resolveStair } from '../stairs/resolve';
import { roofHomeLevel } from '../roofs/resolve';
import { railingHomeLevel } from '../railings';
import type { StairPlanBreak } from '../stairs/types';
import { type Vec2 } from '../geometry/vec2';
import { type MeshData } from '../mesh/extrude';
import { meshSectionCut, classifyCutLoops, type CutRegion } from '../geometry/meshSection';
import { levelHeight, isShownOnLevel, buildLevelIndex } from '../model';
import { triangulateFlat } from '../blocks/polygon-triangulation-2d';
import { spanGaps } from '../wall/junctions';

/** Absolute heights (model mm) of one plan view range: `bottomZ <= cutZ`. */
export interface PlanViewRange {
  /** The horizontal cut plane. */
  cutZ: number;
  /** The bottom of the projection; nothing below it is drawn. */
  bottomZ: number;
  /**
   * The top of the view range: solids wholly between the cut and the top draw
   * as a dashed overhead outline; above it, nothing. `topZ <= cutZ` = no
   * overhead.
   */
  topZ: number;
}

/**
 * A stable cache-key fragment for the BELOW part of a view range (cut +
 * bottom). The top is keyed separately ({@link overheadKey}) so a Top edit
 * never invalidates the below projection.
 */
export const rangeKey = (r: PlanViewRange): string => `${r.cutZ}:${r.bottomZ}`;

/** Cache-key fragment for the overhead part of a view range. */
export const overheadKey = (r: PlanViewRange): string => `${r.cutZ}:${r.topZ}`;

/** Clamp a non-finite or negative offset to its default. */
const offset = (v: number | undefined, fallback: number): number => (v != null && Number.isFinite(v) ? v : fallback);

/** The cut height (mm above the storey) a plan of `levelId` uses: the view's own, else the storey's. */
export const planCutHeight = (model: SceneModel, levelId: Id, viewCutHeight?: number): number =>
  offset(viewCutHeight, offset(model.levels[levelId]?.cutHeight, DEFAULT_PLAN_CUT_HEIGHT));

/**
 * The default view range of storey `levelId` (level-0 at 0 when unknown). A
 * plan view's own cut height (`View.cutHeight`) replaces the storey's.
 */
export const levelViewRange = (model: SceneModel, levelId: Id, viewCutHeight?: number): PlanViewRange => {
  const level = model.levels[levelId];
  const elevation = level?.elevation ?? 0;
  const cutZ = elevation + planCutHeight(model, levelId, viewCutHeight);
  return {
    cutZ,
    bottomZ: Math.min(cutZ, elevation - Math.max(0, offset(level?.viewDepth, 0))),
    topZ: elevation + offset(level?.viewTop, level ? levelHeight(model, levelId) : 3000),
  };
};

/** The view range inside a plan region (its level's depth / top when it sets none). */
export const regionViewRange = (model: SceneModel, region: PlanRegion): PlanViewRange => {
  const level = model.levels[region.levelId];
  const base = levelViewRange(model, region.levelId);
  const elevation = level?.elevation ?? 0;
  const cutZ = elevation + offset(region.cutHeight, DEFAULT_PLAN_CUT_HEIGHT);
  return {
    cutZ,
    bottomZ: Math.min(
      cutZ,
      region.viewDepth != null && Number.isFinite(region.viewDepth) ? elevation - Math.max(0, region.viewDepth) : base.bottomZ,
    ),
    topZ: region.viewTop != null && Number.isFinite(region.viewTop) ? elevation + region.viewTop : base.topZ,
  };
};

/** The plan regions of one storey, in collection order (later wins). */
export const planRegionsOf = (model: SceneModel, levelId: Id): PlanRegion[] =>
  Object.values(model.planRegions ?? {}).filter((r) => r.levelId === levelId && r.outline.length >= 3);

/**
 * One area of a storey plan with a single view range: the default area is
 * the whole plan minus every region; each region is its outline minus the
 * regions after it (so overlaps resolve to the later one).
 */
export interface PlanRangeArea {
  /** `'level'` or the plan region's id. */
  id: Id;
  range: PlanViewRange;
  /** Keep only what falls inside this ring (absent = unbounded). */
  inside?: Vec2[];
  /** ...and outside every one of these rings. */
  outside: Vec2[][];
}

export const planRangeAreas = (model: SceneModel, levelId: Id, viewCutHeight?: number): PlanRangeArea[] => {
  const regions = planRegionsOf(model, levelId);
  const areas: PlanRangeArea[] = [
    { id: 'level', range: levelViewRange(model, levelId, viewCutHeight), outside: regions.map((r) => r.outline) },
  ];
  regions.forEach((r, i) =>
    areas.push({
      id: r.id,
      range: regionViewRange(model, r),
      inside: r.outline,
      outside: regions.slice(i + 1).map((o) => o.outline),
    }),
  );
  return areas;
};

/** Vertical extent of a mesh, or null when empty. */
export const meshZRange = (mesh: MeshData): { min: number; max: number } | null => {
  const p = mesh.positions;
  if (p.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 2; i < p.length; i += 3) {
    if (p[i] < min) min = p[i];
    if (p[i] > max) max = p[i];
  }
  return { min, max };
};

/** Plan bounding box of a mesh, or null when empty. */
export const meshPlanBounds = (mesh: MeshData): { minX: number; minY: number; maxX: number; maxY: number } | null => {
  const p = mesh.positions;
  if (p.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < minX) minX = p[i];
    if (p[i] > maxX) maxX = p[i];
    if (p[i + 1] < minY) minY = p[i + 1];
    if (p[i + 1] > maxY) maxY = p[i + 1];
  }
  return { minX, minY, maxX, maxY };
};

/** The horizontal cut of one solid: poché regions plus open outlines. */
export interface PlanCutResult {
  regions: CutRegion[];
  chains: Vec2[][];
}

const EMPTY_CUT: PlanCutResult = { regions: [], chains: [] };

/**
 * Slice `mesh` (world frame, Z up) with the horizontal plane `z = cutZ`,
 * returning plan outlines (x, y). Reuses the section slicer by swapping Y and
 * Z, so the plane becomes its vertical `w = 0` plane with `h = x`, `v = y`.
 */
export const planCutMesh = (mesh: MeshData, cutZ: number): PlanCutResult => {
  const zr = meshZRange(mesh);
  if (!zr || zr.min > cutZ || zr.max < cutZ) return EMPTY_CUT;
  const src = mesh.positions;
  const positions = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    positions[i] = src[i];
    positions[i + 1] = src[i + 2];
    positions[i + 2] = src[i + 1];
  }
  const cut = meshSectionCut(
    { positions, indices: mesh.indices },
    { origin: [0, cutZ], h: [1, 0], n: [0, 1] },
  );
  return { regions: classifyCutLoops(cut.loops), chains: cut.chains };
};

/**
 * The part of `mesh` inside the view range's vertical slab
 * (`bottomZ <= z <= cutZ`), in the same world frame: the input of the
 * below-cut projection. Returns the mesh itself when it lies wholly inside
 * (so its content key is unchanged) and null when nothing is left.
 */
export const clipMeshToViewRange = (mesh: MeshData, range: Pick<PlanViewRange, 'cutZ' | 'bottomZ'>): MeshData | null =>
  clipMeshToSlab(mesh, range.bottomZ, range.cutZ);

/**
 * The part of `mesh` with `lo <= z <= hi` (world frame). Returns the mesh
 * itself when it lies wholly inside (stable content key) and null when
 * nothing is left.
 */
export const clipMeshToSlab = (mesh: MeshData, lo: number, hi: number): MeshData | null => {
  const range = { bottomZ: lo, cutZ: hi };
  if (!(hi >= lo)) return null;
  const zr = meshZRange(mesh);
  if (!zr || zr.min > range.cutZ || zr.max < range.bottomZ) return null;
  if (zr.max <= range.cutZ && zr.min >= range.bottomZ) return mesh;
  const { positions, indices } = mesh;
  type P = [number, number, number];
  const clipHalf = (poly: P[], keepBelow: boolean, at: number): P[] => {
    const out: P[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const ka = keepBelow ? a[2] <= at : a[2] >= at;
      const kb = keepBelow ? b[2] <= at : b[2] >= at;
      if (ka) out.push(a);
      if (ka !== kb) {
        const t = (at - a[2]) / (b[2] - a[2]);
        out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), at]);
      }
    }
    return out;
  };
  const vert = (i: number): P => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  const outPos: number[] = [];
  const outIdx: number[] = [];
  for (let t = 0; t < indices.length; t += 3) {
    let poly: P[] = [vert(indices[t]), vert(indices[t + 1]), vert(indices[t + 2])];
    const inside = poly.every((p) => p[2] <= range.cutZ && p[2] >= range.bottomZ);
    if (!inside) {
      poly = clipHalf(poly, true, range.cutZ);
      if (poly.length >= 3) poly = clipHalf(poly, false, range.bottomZ);
      if (poly.length < 3) continue;
    }
    const base = outPos.length / 3;
    for (const p of poly) outPos.push(p[0], p[1], p[2]);
    for (let i = 1; i < poly.length - 1; i++) outIdx.push(base, base + i, base + i + 1);
  }
  if (outIdx.length === 0) return null;
  return { positions: Float32Array.from(outPos), indices: Uint32Array.from(outIdx) };
};

/** Whether a mesh lies wholly above the cut (drawn nowhere in this range). */
export const isAboveCut = (mesh: MeshData, range: PlanViewRange): boolean => {
  const zr = meshZRange(mesh);
  return !!zr && zr.min > range.cutZ;
};

/** Height tolerance (mm) for the overhead tests: a solid resting on the cut or the top. */
export const OVERHEAD_EPS = 0.5;

/**
 * The overhead part of a solid's meshes: each mesh lying wholly ABOVE the cut
 * (it starts at or above it) and starting below the top, clipped to
 * `[cutZ, topZ]`. A mesh that crosses the cut is left out on purpose: its
 * poché represents it (Revit's default draws no door-head or lintel lines).
 * A solid based at the top (the next storey's floor) is left out by the EPS.
 */
export const overheadMeshes = (meshes: MeshData[], range: PlanViewRange): MeshData[] => {
  if (!(range.topZ > range.cutZ + OVERHEAD_EPS)) return [];
  const out: MeshData[] = [];
  for (const m of meshes) {
    const zr = meshZRange(m);
    if (!zr) continue;
    if (zr.min < range.cutZ - OVERHEAD_EPS || zr.min >= range.topZ - OVERHEAD_EPS) continue;
    const clipped = clipMeshToSlab(m, range.cutZ, range.topZ);
    if (clipped) out.push(clipped);
  }
  return out;
};

/**
 * The meshes that take part in the CUT and the BELOW projection: every mesh
 * that does not start at or above the cut (within {@link OVERHEAD_EPS}). One
 * rule shared with {@link overheadMeshes}, so a shelf whose underside sits on
 * the cut plane is overhead only, never also a below-cut body with an
 * occluder and a sliver poché.
 */
export const cutAndBelowMeshes = (meshes: MeshData[], range: Pick<PlanViewRange, 'cutZ'>): MeshData[] =>
  meshes.filter((m) => {
    const zr = meshZRange(m);
    return !!zr && zr.min < range.cutZ - OVERHEAD_EPS;
  });

/**
 * The part of a solid's meshes above the cut, crossing it or not: every mesh
 * reaching above the cut, clipped to `[cutZ, topZ]`. With
 * {@link wireEdgeSegments} it gives a wireframe of what hangs over the cut.
 * The plan cut draws a stair's upper flight from the from-above projection of
 * the whole flight instead (render/scene2d/PlanCut2D.tsx).
 */
export const overheadWireMeshes = (meshes: MeshData[], range: PlanViewRange): MeshData[] => {
  if (!(range.topZ > range.cutZ + OVERHEAD_EPS)) return [];
  const out: MeshData[] = [];
  for (const m of meshes) {
    const zr = meshZRange(m);
    if (!zr) continue;
    if (zr.max <= range.cutZ + OVERHEAD_EPS || zr.min >= range.topZ - OVERHEAD_EPS) continue;
    const clipped = clipMeshToSlab(m, range.cutZ, range.topZ);
    if (clipped) out.push(clipped);
  }
  return out;
};

/**
 * A stair's meshes as the plan cut projects them: the whole flight between
 * the view range's bottom and top, crossing the cut or not. A plan draws the
 * treads beyond the break line dashed, seen from above like the lower ones (a
 * view from below would show only the soffit). Meshes wholly inside the range
 * come back as they are (stable content key).
 */
export const flightMeshes = (meshes: MeshData[], range: Pick<PlanViewRange, 'bottomZ' | 'topZ'>): MeshData[] =>
  meshes.map((m) => clipMeshToSlab(m, range.bottomZ, range.topZ)).filter((m): m is MeshData => !!m);

/** Where a stair meets the cut (world plan): the break line and the lower part's plan ring. */
export type { StairPlanBreak } from '../stairs/types';

/**
 * The plan break of a stair cut at world height `cutZ`: a diagonal across
 * the flight where the nosing line reaches the cut, drawn heavy. Treads on
 * the lower side draw solid, those beyond it dashed (overhead). Null when the
 * cut misses the stair. A wrapper over `resolveStair` (v78): the stair's
 * builder computes the break.
 */
export const stairPlanBreak = (model: SceneModel, stair: Stair, cutZ: number): StairPlanBreak | null =>
  resolveStair(model, stair).planBreak(cutZ);

/** Cosine of the crease angle (20°) above which a shared edge is a feature edge. */
const CREASE_COS = Math.cos((20 * Math.PI) / 180);

/**
 * Feature edges of `meshes` as plan segments with heights, stride 6
 * `[x,y,h,x,y,h,...]`: open edges and edges where the faces meet at more than
 * 20° (triangulation diagonals of flat faces drop out). Open edges lying on a
 * height in `dropZ` (the clip planes, whose caps are not drawn) are left out,
 * and so are edges that project to a point (vertical edges). Each edge once.
 */
export const wireEdgeSegments = (meshes: MeshData[], dropZ: number[] = []): Float32Array =>
  featureEdgeSegments(meshes, dropZ, (ax, ay, _az, bx, by) => Math.hypot(bx - ax, by - ay) < 1e-3);

/**
 * Feature edges of `meshes` (stride 6 `[x,y,z,x,y,z,...]`), the core of
 * {@link wireEdgeSegments}: `degenerate` drops an edge that projects to a
 * point in the caller's drawing plane (a vertical edge in plan, an edge seen
 * end-on in an elevation).
 */
export const featureEdgeSegments = (
  meshes: MeshData[],
  dropZ: number[],
  degenerate: (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => boolean,
): Float32Array => {
  const out: number[] = [];
  const q = (v: number): number => Math.round(v * 100);
  for (const mesh of meshes) {
    const { positions: p, indices: ix } = mesh;
    const key = (i: number): string => `${q(p[i * 3])},${q(p[i * 3 + 1])},${q(p[i * 3 + 2])}`;
    const edges = new Map<string, { a: number; b: number; normals: [number, number, number][] }>();
    for (let t = 0; t < ix.length; t += 3) {
      const [i0, i1, i2] = [ix[t], ix[t + 1], ix[t + 2]];
      const ux = p[i1 * 3] - p[i0 * 3], uy = p[i1 * 3 + 1] - p[i0 * 3 + 1], uz = p[i1 * 3 + 2] - p[i0 * 3 + 2];
      const vx = p[i2 * 3] - p[i0 * 3], vy = p[i2 * 3 + 1] - p[i0 * 3 + 1], vz = p[i2 * 3 + 2] - p[i0 * 3 + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9) continue;
      nx /= len; ny /= len; nz /= len;
      for (const [a, b] of [[i0, i1], [i1, i2], [i2, i0]]) {
        const ka = key(a), kb = key(b);
        if (ka === kb) continue;
        const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        const e = edges.get(k);
        if (e) e.normals.push([nx, ny, nz]);
        else edges.set(k, { a, b, normals: [[nx, ny, nz]] });
      }
    }
    for (const e of edges.values()) {
      const n = e.normals;
      let feature = n.length !== 2;
      // Faces meet at an angle; |dot| also drops a coplanar pair wound oppositely.
      if (!feature) feature = Math.abs(n[0][0] * n[1][0] + n[0][1] * n[1][1] + n[0][2] * n[1][2]) < CREASE_COS;
      if (!feature) continue;
      const ax = p[e.a * 3], ay = p[e.a * 3 + 1], az = p[e.a * 3 + 2];
      const bx = p[e.b * 3], by = p[e.b * 3 + 1], bz = p[e.b * 3 + 2];
      if (degenerate(ax, ay, az, bx, by, bz)) continue;
      if (n.length === 1 && dropZ.some((z) => Math.abs(az - z) < 1e-3 && Math.abs(bz - z) < 1e-3)) continue;
      out.push(ax, ay, az, bx, by, bz);
    }
  }
  return Float32Array.from(out);
};

/** Distance (mm) within which two plan segments lie on one line, near the origin. */
const SAME_LINE_TOL = 0.05;
/**
 * How far a projected vertex may sit off its true place, as a share of its
 * distance from the origin: four steps of the Float32 grid the meshes and the
 * projection are stored on (a step is 2^-23 of the coordinate).
 */
const F32_NOISE = 4 * 2 ** -23;
/** Pieces shorter than this (mm) are dropped by {@link mergePlanSegments}. */
const MIN_PIECE = 1e-3;

/**
 * Height segments (stride 6 `[x,y,h,x,y,h,...]`) with every stretch of plan
 * line drawn once: where segments overlap in plan, the highest one is kept.
 * The from-above projection reports the top and the bottom edge of a vertical
 * face, and the edges of abutting solids, as separate segments on one plan
 * line; drawn dashed, those overlaps would fill each other's gaps. Segments
 * that only touch end to end stay separate.
 *
 * Far from the origin the Float32 grid is coarser than the near-origin
 * tolerance (0.03 mm at 500 m), and a line's direction, taken from two such
 * points, carries that error out along the line. The same-line test widens by
 * that much, so a turned flight on survey coordinates merges like one at the
 * origin.
 */
export const mergePlanSegments = (segs: Float32Array): Float32Array => {
  interface Seg { ax: number; ay: number; ah: number; bx: number; by: number; bh: number; len: number }
  const all: Seg[] = [];
  let reach = 0;
  for (let i = 0; i + 5 < segs.length; i += 6) {
    const len = Math.hypot(segs[i + 3] - segs[i], segs[i + 4] - segs[i + 1]);
    if (len < MIN_PIECE) continue; // a vertical edge: nothing to draw in plan
    reach = Math.max(reach, Math.abs(segs[i]), Math.abs(segs[i + 1]), Math.abs(segs[i + 3]), Math.abs(segs[i + 4]));
    all.push({ ax: segs[i], ay: segs[i + 1], ah: segs[i + 2], bx: segs[i + 3], by: segs[i + 4], bh: segs[i + 5], len });
  }
  // Longest first: a line is carried by its longest segment, whose direction
  // is the best conditioned.
  all.sort((p, q) => q.len - p.len);
  interface Span { t0: number; t1: number; h0: number; h1: number }
  interface PlanLine { ox: number; oy: number; ux: number; uy: number; len: number; spans: Span[] }
  const lines: PlanLine[] = [];
  // A point's own error plus the line's: its origin's, and its direction's
  // (two such points `len` apart) carried `t` along the line.
  const noise = F32_NOISE * reach;
  const onLine = (l: PlanLine, x: number, y: number): boolean => {
    const off = (x - l.ox) * l.uy - (y - l.oy) * l.ux;
    const t = (x - l.ox) * l.ux + (y - l.oy) * l.uy;
    return Math.abs(off) <= Math.max(SAME_LINE_TOL, noise * (2 + (2 * Math.abs(t)) / l.len));
  };
  for (const s of all) {
    let line: PlanLine | undefined;
    for (const l of lines) {
      if (onLine(l, s.ax, s.ay) && onLine(l, s.bx, s.by)) {
        line = l;
        break;
      }
    }
    if (!line) {
      line = { ox: s.ax, oy: s.ay, ux: (s.bx - s.ax) / s.len, uy: (s.by - s.ay) / s.len, len: s.len, spans: [] };
      lines.push(line);
    }
    const ta = (s.ax - line.ox) * line.ux + (s.ay - line.oy) * line.uy;
    const tb = (s.bx - line.ox) * line.ux + (s.by - line.oy) * line.uy;
    line.spans.push(ta <= tb ? { t0: ta, t1: tb, h0: s.ah, h1: s.bh } : { t0: tb, t1: ta, h0: s.bh, h1: s.ah });
  }
  const out: number[] = [];
  for (const l of lines) {
    const heightAt = (sp: Span, t: number): number => sp.h0 + ((sp.h1 - sp.h0) * (t - sp.t0)) / (sp.t1 - sp.t0);
    const stops = [...new Set(l.spans.flatMap((sp) => [sp.t0, sp.t1]))].sort((p, q) => p - q);
    // One piece per stretch between stops, taken from the highest span over it;
    // consecutive pieces of one span are joined again.
    let run: { span: Span; t0: number; t1: number } | null = null;
    const flush = (): void => {
      if (!run || run.t1 - run.t0 < MIN_PIECE) return;
      out.push(
        l.ox + l.ux * run.t0, l.oy + l.uy * run.t0, heightAt(run.span, run.t0),
        l.ox + l.ux * run.t1, l.oy + l.uy * run.t1, heightAt(run.span, run.t1),
      );
    };
    for (let k = 0; k + 1 < stops.length; k++) {
      const t0 = stops[k];
      const t1 = stops[k + 1];
      const mid = (t0 + t1) / 2;
      let best: Span | null = null;
      for (const sp of l.spans) {
        if (sp.t0 > mid || sp.t1 < mid) continue;
        if (!best || heightAt(sp, mid) > heightAt(best, mid)) best = sp;
      }
      if (best && run && run.span === best && Math.abs(run.t1 - t0) < MIN_PIECE) {
        run.t1 = t1;
        continue;
      }
      flush();
      run = best ? { span: best, t0, t1 } : null;
    }
    flush();
  }
  return Float32Array.from(out);
};

/**
 * Whether the selectable element `id` (a solid, wall, stair, roof, structural
 * member, group, imported model or free opening) is shown on storey `levelId`: the storey scope of the overhead range,
 * so the next storey's slab and walls never dash. Unknown ids are not.
 */
export const isElementOnStorey = (model: SceneModel, id: Id, levelId: Id, index = buildLevelIndex(model)): boolean => {
  const el =
    model.extrusions[id] ??
    model.revolves[id] ??
    model.sweeps[id] ??
    model.lofts[id] ??
    model.walls[id] ??
    model.groups[id] ??
    model.importedModels[id] ??
    // A free form (v119) belongs to its home storey only.
    model.freeforms?.[id] ??
    model.plants?.[id] ??
    model.plantingAreas?.[id] ??
    model.lamps?.[id] ??
    model.stairs?.[id] ??
    // A beam or column belongs to its home storey only (no level span): a
    // column running up through the next storey still shows its cut poché
    // there, since the cut draws for every job, but never dashes as overhead.
    model.structuralMembers?.[id];
  const roof = el ? undefined : model.roofs?.[id];
  // A roof stands on its home storey as resolveRoof places it (a missing storey = the ground level).
  if (roof) return roofHomeLevel(model, roof)?.id === levelId;
  // A railing (v95) belongs to its home storey only.
  const railing = el ? undefined : model.railings?.[id];
  if (railing) return railingHomeLevel(model, railing)?.id === levelId;
  // A free door or window (v118) belongs to its own storey; a hosted one goes with its wall.
  const opening = el ? undefined : model.openings?.[id];
  if (opening) return isFreeOpening(opening) && opening.levelId === levelId;
  if (!el) return false;
  return isShownOnLevel(el as Parameters<typeof isShownOnLevel>[0], levelId, index);
};

// ---------------------------------------------------------------------------
// Screen depth of the plan-cut band (render layer). The plan camera looks down
// from z = 100 with far = 1000; the symbolic layers live in z = [-1, 1]. The
// cut band sits wholly behind them, ordered by true height, so the GPU depth
// test resolves occlusion between solids (a table top hides the chair legs
// under it, the cut poché hides everything below it) with no CPU work.

/** Screen z of the highest cut plane. */
export const PLAN_DEPTH_TOP = -2;
/** Screen z per mm of height (1 mm is about 16 depth-buffer steps). */
export const PLAN_DEPTH_K = 1e-3;
/** Deepest screen z used (inside the camera's far plane). */
export const PLAN_DEPTH_FLOOR = -800;

/**
 * Screen z for height `h` (model mm) when the highest cut of the plan is
 * `refCutZ`. Monotone: higher = nearer the viewer.
 */
export const planDepthZ = (h: number, refCutZ: number): number =>
  Math.max(PLAN_DEPTH_FLOOR, Math.min(PLAN_DEPTH_TOP, PLAN_DEPTH_TOP - (refCutZ - h) * PLAN_DEPTH_K));

/**
 * The faces of `mesh` that can hide something from above (not vertical),
 * optionally clipped in plan to an area: the occluder of the GPU pass. A
 * vertical face projects to a line and hides nothing. When `area` needs
 * clipping, each face is cut to the area in 2D and re-triangulated, with
 * heights from the face's plane, so a solid straddling a plan-region edge
 * hides only inside its own area.
 */
interface BoundedRing {
  ring: Vec2[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** An area's rings with their plan bounds, computed once per occluder build. */
const ringsWithBounds = (area: PlanRangeArea): BoundedRing[] =>
  [...(area.inside ? [area.inside] : []), ...area.outside].map((ring) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const q of ring) {
      if (q[0] < minX) minX = q[0];
      if (q[0] > maxX) maxX = q[0];
      if (q[1] < minY) minY = q[1];
      if (q[1] > maxY) maxY = q[1];
    }
    return { ring, minX, minY, maxX, maxY };
  });

/** Whether segments a→b and c→d cross or touch (plan). */
const segsTouch = (
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean => {
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = o(cx, cy, dx, dy, ax, ay);
  const d2 = o(cx, cy, dx, dy, bx, by);
  const d3 = o(ax, ay, bx, by, cx, cy);
  const d4 = o(ax, ay, bx, by, dx, dy);
  return d1 * d2 <= 0 && d3 * d4 <= 0;
};

/**
 * Whether a plan triangle meets any ring's boundary: an edge crossing (or
 * touching) one of its edges, or a ring vertex inside the triangle. When it
 * does not, the triangle is wholly inside or wholly outside every ring.
 */
const triangleTouchesRings = (
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number,
  rings: BoundedRing[],
): boolean => {
  const minX = Math.min(ax, bx, cx);
  const maxX = Math.max(ax, bx, cx);
  const minY = Math.min(ay, by, cy);
  const maxY = Math.max(ay, by, cy);
  const sign = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  for (const r of rings) {
    if (maxX < r.minX || minX > r.maxX || maxY < r.minY || minY > r.maxY) continue;
    const ring = r.ring;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [px, py] = ring[j];
      const [qx, qy] = ring[i];
      if (Math.max(px, qx) < minX || Math.min(px, qx) > maxX || Math.max(py, qy) < minY || Math.min(py, qy) > maxY) continue;
      if (
        segsTouch(ax, ay, bx, by, px, py, qx, qy) ||
        segsTouch(bx, by, cx, cy, px, py, qx, qy) ||
        segsTouch(cx, cy, ax, ay, px, py, qx, qy)
      )
        return true;
      // A ring vertex strictly inside the triangle (a region corner over a big face).
      const s1 = sign(ax, ay, bx, by, qx, qy);
      const s2 = sign(bx, by, cx, cy, qx, qy);
      const s3 = sign(cx, cy, ax, ay, qx, qy);
      if ((s1 > 0 && s2 > 0 && s3 > 0) || (s1 < 0 && s2 < 0 && s3 < 0)) return true;
    }
  }
  return false;
};

export const occluderMesh = (mesh: MeshData, area?: PlanRangeArea): MeshData | null => {
  const { positions: p, indices } = mesh;
  const outPos: number[] = [];
  const outIdx: number[] = [];
  const clip = !!area && (!!area.inside || area.outside.length > 0);
  const areaRings = clip ? ringsWithBounds(area!) : null;
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t] * 3;
    const ib = indices[t + 1] * 3;
    const ic = indices[t + 2] * 3;
    const ax = p[ia], ay = p[ia + 1], az = p[ia + 2];
    const bx = p[ib], by = p[ib + 1], bz = p[ib + 2];
    const cx = p[ic], cy = p[ic + 1], cz = p[ic + 2];
    const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area2) < 1e-6) continue; // vertical (or degenerate) in plan
    if (!clip) {
      const base = outPos.length / 3;
      outPos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      outIdx.push(base, base + 1, base + 2);
      continue;
    }
    // Height on the face's plane at plan (x, y): barycentric in plan.
    const zAt = (x: number, y: number): number => {
      const w1 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area2;
      const w2 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area2;
      return w1 * az + w2 * bz + (1 - w1 - w2) * cz;
    };
    const tri: Vec2[] = [[ax, ay], [bx, by], [cx, cy]];
    // Exact test before the boolean: a triangle no ring edge crosses and that
    // holds no ring vertex lies wholly inside or wholly outside the area, so
    // its centroid decides. Only the triangles a region edge actually cuts
    // pay for the 2D boolean (a whole furnished room inside a region is
    // all fast-path).
    if (!triangleTouchesRings(ax, ay, bx, by, cx, cy, areaRings!)) {
      if (!inArea((ax + bx + cx) / 3, (ay + by + cy) / 3, area!)) continue;
      const base = outPos.length / 3;
      outPos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      outIdx.push(base, base + 1, base + 2);
      continue;
    }
    for (const piece of clipCutRegionsToArea([{ outer: tri, holes: [] }], area!)) {
      const flat: number[] = [];
      const holeStarts: number[] = [];
      for (const q of piece.outer) flat.push(q[0], q[1]);
      for (const h of piece.holes) {
        holeStarts.push(flat.length / 2);
        for (const q of h) flat.push(q[0], q[1]);
      }
      const tris = triangulateFlat(flat, holeStarts);
      const base = outPos.length / 3;
      for (let i = 0; i < flat.length; i += 2) outPos.push(flat[i], flat[i + 1], zAt(flat[i], flat[i + 1]));
      for (let k = 0; k < tris.length; k++) outIdx.push(base + tris[k]);
    }
  }
  if (outIdx.length === 0) return null;
  return { positions: Float32Array.from(outPos), indices: Uint32Array.from(outIdx) };
};

// ---------------------------------------------------------------------------
// Clipping 2D results to a plan range area.

/**
 * Clip poché regions to an area (intersect `inside`, subtract `outside`),
 * through the polygon-boolean-2d slot. The outside areas go in as one clip
 * MultiPoly whose pieces may overlap (caps.acceptsOverlappingPieces).
 */
export const clipCutRegionsToArea = (regions: CutRegion[], area: PlanRangeArea): CutRegion[] => {
  if (regions.length === 0 || (!area.inside && area.outside.length === 0)) return regions;
  // Degenerate input the boolean rejects: keep whole regions that start in
  // the area rather than lose the plan.
  const fallback = (): CutRegion[] => regions.filter((r) => inArea(r.outer[0][0], r.outer[0][1], area));
  let mp: CutRegion[] = regions;
  if (area.inside) {
    const r = polyBool('intersection', mp, [{ outer: area.inside, holes: [] }]);
    if (!r.ok) return fallback();
    mp = r.value;
  }
  if (area.outside.length > 0 && mp.length > 0) {
    const r = polyBool('difference', mp, area.outside.map((o) => ({ outer: o, holes: [] })));
    if (!r.ok) return fallback();
    mp = r.value;
  }
  return mp;
};

/** Point-in-ring (ray cast). */
const inRing = (x: number, y: number, ring: Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

const inArea = (x: number, y: number, area: PlanRangeArea): boolean =>
  (!area.inside || inRing(x, y, area.inside)) && !area.outside.some((o) => inRing(x, y, o));

/** Parameters (0..1) where segment a→b crosses the ring's edges. */
const crossings = (ax: number, ay: number, bx: number, by: number, ring: Vec2[], out: number[]): void => {
  const dx = bx - ax;
  const dy = by - ay;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [px, py] = ring[j];
    const ex = ring[i][0] - px;
    const ey = ring[i][1] - py;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const t = ((px - ax) * ey - (py - ay) * ex) / den;
    const u = ((px - ax) * dy - (py - ay) * dx) / den;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) out.push(t);
  }
};

/**
 * Clip flat plan segments `[x0,y0,x1,y1, ...]` to an area: each segment is
 * split where it crosses a ring and the pieces whose midpoint lies in the
 * area are kept.
 */
export const clipSegmentsToArea = (segs: Float32Array, area: PlanRangeArea, stride: 4 | 6 = 4): Float32Array => {
  if (!area.inside && area.outside.length === 0) return segs;
  const rings = [...(area.inside ? [area.inside] : []), ...area.outside];
  const out: number[] = [];
  const ts: number[] = [];
  // stride 4: [x0,y0,x1,y1]; stride 6: [x0,y0,h0,x1,y1,h1] (heights lerped).
  const b = stride === 6 ? 3 : 2;
  for (let i = 0; i < segs.length; i += stride) {
    const ax = segs[i];
    const ay = segs[i + 1];
    const bx = segs[i + b];
    const by = segs[i + b + 1];
    const ah = stride === 6 ? segs[i + 2] : 0;
    const bh = stride === 6 ? segs[i + 5] : 0;
    ts.length = 0;
    ts.push(0, 1);
    for (const r of rings) crossings(ax, ay, bx, by, r, ts);
    ts.sort((p, q) => p - q);
    for (let k = 0; k < ts.length - 1; k++) {
      const t0 = ts[k];
      const t1 = ts[k + 1];
      if (t1 - t0 < 1e-9) continue;
      const tm = (t0 + t1) / 2;
      if (!inArea(ax + tm * (bx - ax), ay + tm * (by - ay), area)) continue;
      if (stride === 6)
        out.push(
          ax + t0 * (bx - ax), ay + t0 * (by - ay), ah + t0 * (bh - ah),
          ax + t1 * (bx - ax), ay + t1 * (by - ay), ah + t1 * (bh - ah),
        );
      else out.push(ax + t0 * (bx - ax), ay + t0 * (by - ay), ax + t1 * (bx - ax), ay + t1 * (by - ay));
    }
  }
  return Float32Array.from(out);
};

/** Open polylines as flat segments `[x0,y0,x1,y1, ...]`. */
export const chainsToSegments = (chains: Vec2[][]): Float32Array => {
  const out: number[] = [];
  for (const c of chains) for (let i = 0; i < c.length - 1; i++) out.push(c[i][0], c[i][1], c[i + 1][0], c[i + 1][1]);
  return Float32Array.from(out);
};

/** Whether a plan bbox touches any ring of the area's boundary (needs clipping). */
export const bboxNeedsClip = (
  b: { minX: number; minY: number; maxX: number; maxY: number },
  area: PlanRangeArea,
): boolean => {
  const touches = (ring: Vec2[]): boolean => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of ring) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    return !(b.maxX < minX || b.minX > maxX || b.maxY < minY || b.minY > maxY);
  };
  return (area.inside ? touches(area.inside) : false) || area.outside.some(touches);
};

/** Whether an area can contribute anything inside a plan bbox. */
export const areaReachesBbox = (
  b: { minX: number; minY: number; maxX: number; maxY: number },
  area: PlanRangeArea,
): boolean => {
  if (!area.inside) return true;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of area.inside) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  return !(b.maxX < minX || b.minX > maxX || b.maxY < minY || b.minY > maxY);
};

/**
 * The plan edges that outline a SOLID (each extrusion's outer and hole
 * profiles): the symbolic linework the plan cut replaces. Open paths, filled
 * regions, construction lines and 2D-only closed profiles are not in it.
 */
export const solidProfileEdgeIds = (
  model: SceneModel,
  /** Solids that keep their symbolic outline anyway (e.g. a renovation override). */
  keep?: (ex: SceneModel['extrusions'][Id]) => boolean,
): Set<Id> => {
  const ids = new Set<Id>();
  for (const ex of Object.values(model.extrusions)) {
    if (keep?.(ex)) continue;
    for (const pid of [ex.outerProfileId, ...(ex.holeProfileIds ?? [])])
      for (const e of model.profiles[pid]?.edgeIds ?? []) ids.add(e);
  }
  return ids;
};

/**
 * A cut's region rings as flat `[x,y, x,y, ...]` segments, minus `hidden`
 * (a wall's undrawn band spans, `ResolvedBand.hidden`): each wall is sliced on
 * its own, so its cut outline would otherwise draw the miter line at every
 * corner it shares with a wall of the same material and pen.
 */
export const cutOutlineMinusSpans = (regions: readonly CutRegion[], hidden: readonly (readonly [Vec2, Vec2])[]): Float32Array => {
  const out: number[] = [];
  for (const r of regions) {
    for (const ring of [r.outer, ...r.holes]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        for (const [t0, t1] of spanGaps(a, b, hidden)) {
          out.push(a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0);
          out.push(a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1);
        }
      }
    }
  }
  return Float32Array.from(out);
};

/** Stride-6 height segments `[x,y,h, x,y,h]` minus the wall's hidden spans (heights interpolated). */
export const heightSegsMinusSpans = (segs: Float32Array, hidden: readonly (readonly [Vec2, Vec2])[]): Float32Array => {
  const out: number[] = [];
  for (let i = 0; i < segs.length; i += 6) {
    const a: Vec2 = [segs[i], segs[i + 1]];
    const b: Vec2 = [segs[i + 3], segs[i + 4]];
    const ha = segs[i + 2];
    const hb = segs[i + 5];
    for (const [t0, t1] of spanGaps(a, b, hidden)) {
      for (const t of [t0, t1]) out.push(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, ha + (hb - ha) * t);
    }
  }
  return Float32Array.from(out);
};

/**
 * One hidden band span of a wall (`ResolvedBand.hidden`) with the height range
 * of the neighbour that hides it (`ResolvedBand.hiddenBy`, its mesh z range).
 * The junction resolver is height-blind; these let a cut height decide.
 */
export interface SeamSpan {
  span: [Vec2, Vec2];
  zMin: number;
  zMax: number;
}

/** Height tolerance (mm) for "the neighbour is cut" / "the tops are flush". */
const SEAM_Z_TOL = 0.5;

/**
 * The spans to leave off a wall's CUT outline at `cutZ`: only where the
 * neighbour is cut there too (its poché continues across the span). A
 * neighbour lower than the cut, or starting above it, leaves the wall's own
 * edge as the real outline it is.
 */
export const seamSpansAtCut = (spans: readonly SeamSpan[], cutZ: number): [Vec2, Vec2][] =>
  spans.filter((s) => s.zMin < cutZ - SEAM_Z_TOL && s.zMax > cutZ + SEAM_Z_TOL).map((s) => s.span);

/**
 * The spans to leave off a wall's BELOW-CUT projection: only where the
 * neighbour's visible top (clipped at the cut) is flush with the wall's own,
 * so no step shows at the junction.
 */
export const seamSpansBelowCut = (spans: readonly SeamSpan[], ownTop: number, cutZ: number): [Vec2, Vec2][] => {
  const own = Math.min(ownTop, cutZ);
  return spans.filter((s) => Math.abs(Math.min(s.zMax, cutZ) - own) <= SEAM_Z_TOL).map((s) => s.span);
};

/** A wall's hidden band spans paired with each neighbour's height range (`zOf`: a wall's mesh z extent). */
export const wallSeamSpans = (
  band: { hidden: readonly [Vec2, Vec2][]; hiddenBy: readonly string[] } | undefined,
  zOf: (wallId: string) => { min: number; max: number } | undefined,
): SeamSpan[] => {
  if (!band) return [];
  const out: SeamSpan[] = [];
  band.hidden.forEach((span, i) => {
    const z = zOf(band.hiddenBy[i]);
    if (z) out.push({ span, zMin: z.min, zMax: z.max });
  });
  return out;
};
