/**
 * What a stair covers in plan (v128). Seen from above, a flight hides the floor
 * under it: the paving joints of a terrace must not run through the steps that
 * stand on it.
 *
 * The plan cut already does this on screen (its depth occluders resolve every
 * solid against every other). The symbolic plan and every print draw each solid
 * on its own, so nothing hides anything there; this module cuts the lines of
 * what lies wholly under a stair out of the stair's plan shape. A solid counts
 * as under a stair when its top is at or below the stair's foot: the floor it
 * stands on, and anything lower. What reaches higher keeps its lines, and so
 * does plain linework that belongs to no solid.
 *
 * The covering shape is the part of the stair the style draws as seen from
 * above: on its own storey the foot side of the break line (beyond the break
 * the flight is overhead and the floor shows), the whole flight when there is
 * no break; on the storey it arrives at, the far side of the break. A flight
 * that starts at or above the cut covers nothing.
 *
 * Pure module: no three.js, no React. Used by the canvas and planPrint.ts.
 */
import type { Beam, Edge, Id, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MeshData } from '../mesh/extrude';
import type { MaterialHatch } from '../appearance/fillRegions';
import type { RenoContext } from '../renovation';
import { isRenoHidden } from '../renovation';
import { tessellateEdgePoints } from '../geometry/arc';
import { invertTransform, type Transform } from '../geometry/transform';
import { sharedElementMeshes } from '../mesh/sharedElementMeshes';
import { isLayerHidden } from '../model';
import { buildStructuralMesh, type StructuralPlan } from '../structural';
import { resolveStair } from '../stairs/resolve';
import { resolveStairStyle, stairSideLines, stairStoreyRole } from '../stairs/style';
import { stairBreakCutZ } from './stairPlan';
import { OVERHEAD_EPS } from './planCut';

export interface StairCover {
  stairId: Id;
  /** World height of the stair's foot: a solid whose top is at or below it lies under the stair. */
  footZ: number;
  /** The stair's plan rings; the cover is inside any of them. */
  rings: Vec2[][];
  /** The foot side of the break, and whether the cover is that side or the other; absent = the whole flight. */
  side?: { ring: Vec2[]; keep: 'inside' | 'outside' };
  box: [number, number, number, number];
}

/** A top this far over the stair's foot still reads as the floor it stands on (mm). */
const TOP_TOL = 1;

/** The covers of the stairs a plan of `levelId` draws. */
export const stairCovers = (
  m: SceneModel,
  levelId: Id,
  opts: { hidden?: Record<Id, boolean>; reno?: RenoContext | null; cutHeight?: number } = {},
): StairCover[] => {
  const out: StairCover[] = [];
  for (const s of Object.values(m.stairs ?? {})) {
    if (isLayerHidden(s.layerId, opts.hidden ?? {}) || isRenoHidden(s, opts.reno ?? null)) continue;
    const role = stairStoreyRole(m, s, levelId);
    if (!role) continue;
    const resolved = resolveStair(m, s);
    const rings = resolved.plan.outlines.filter((r) => r.length >= 3);
    if (rings.length === 0) continue;
    const footZ = resolved.metrics.baseZ;
    const cutZ = stairBreakCutZ(m, s, role, levelId, opts.cutHeight);
    if (role === 'home' && footZ >= cutZ - OVERHEAD_EPS) continue;
    const sides = stairSideLines(resolveStairStyle(m, s), role);
    const brk = sides.split ? resolved.planBreak(cutZ) : null;
    if (brk && !(role === 'home' ? sides.lower : sides.upper)) continue;
    const box: StairCover['box'] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of rings)
      for (const [x, y] of r) {
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
      }
    out.push({ stairId: s.id, footZ, rings, box, ...(brk ? { side: { ring: brk.lower, keep: role === 'home' ? 'inside' : 'outside' } } : {}) });
  }
  return out;
};

const inRing = (x: number, y: number, ring: Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

const covered = (c: StairCover, x: number, y: number): boolean =>
  c.rings.some((r) => inRing(x, y, r)) && (!c.side || inRing(x, y, c.side.ring) === (c.side.keep === 'inside'));

const meets = (c: StairCover, ax: number, ay: number, bx: number, by: number): boolean =>
  Math.max(ax, bx) > c.box[0] && Math.min(ax, bx) < c.box[2] && Math.max(ay, by) > c.box[1] && Math.min(ay, by) < c.box[3];

/** The parts of one segment that no cover hides; null = the whole segment shows. */
const shown = (ax: number, ay: number, bx: number, by: number, covers: StairCover[]): [Vec2, Vec2][] | null => {
  const near = covers.filter((c) => meets(c, ax, ay, bx, by));
  if (near.length === 0) return null;
  const dx = bx - ax;
  const dy = by - ay;
  const ts = [0, 1];
  for (const c of near)
    for (const ring of [...c.rings, ...(c.side ? [c.side.ring] : [])])
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const ex = ring[i][0] - ring[j][0];
        const ey = ring[i][1] - ring[j][1];
        const den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const qx = ring[j][0] - ax;
        const qy = ring[j][1] - ay;
        const t = (qx * ey - qy * ex) / den;
        const u = (qx * dy - qy * dx) / den;
        if (t > 1e-9 && t < 1 - 1e-9 && u >= 0 && u <= 1) ts.push(t);
      }
  ts.sort((p, q) => p - q);
  const out: [Vec2, Vec2][] = [];
  let open: number | null = null;
  let cut = false;
  const at = (t: number): Vec2 => (t === 0 ? [ax, ay] : t === 1 ? [bx, by] : [ax + t * dx, ay + t * dy]);
  for (let k = 0; k + 1 < ts.length; k++) {
    if (ts[k + 1] - ts[k] < 1e-9) continue;
    const tm = (ts[k] + ts[k + 1]) / 2;
    const hide = near.some((c) => covered(c, ax + tm * dx, ay + tm * dy));
    if (hide) cut = true;
    if (!hide && open === null) open = ts[k];
    if (hide && open !== null) {
      out.push([at(open), at(ts[k])]);
      open = null;
    }
  }
  if (!cut) return null;
  if (open !== null) out.push([at(open), [bx, by]]);
  return out;
};

const tops = new WeakMap<MeshData, number>();
/** The highest point of a body's meshes (meshes are never written in place). */
const topOf = (meshes: readonly MeshData[]): number => {
  let top = -Infinity;
  for (const mesh of meshes) {
    let t = tops.get(mesh);
    if (t === undefined) {
      t = -Infinity;
      for (let i = 2; i < mesh.positions.length; i += 3) if (mesh.positions[i] > t) t = mesh.positions[i];
      tops.set(mesh, t);
    }
    top = Math.max(top, t);
  }
  return top;
};

/** The covers that stand over a body (`baseZ` = the world height of its frame's zero), in its plan frame. */
const coversOver = (covers: StairCover[], top: number, t?: Transform): StairCover[] => {
  const over = covers.filter((c) => top <= c.footZ + TOP_TOL);
  if (!t || over.length === 0 || (t.rotation === 0 && t.position[0] === 0 && t.position[1] === 0)) return over;
  const inv = (r: Vec2[]): Vec2[] => r.map((p) => invertTransform(t, p));
  return over.map((c) => {
    const rings = c.rings.map(inv);
    const xs = rings.flatMap((r) => r.map((p) => p[0]));
    const ys = rings.flatMap((r) => r.map((p) => p[1]));
    return {
      ...c,
      rings,
      box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
      ...(c.side ? { side: { ...c.side, ring: inv(c.side.ring) } } : {}),
    };
  });
};

/**
 * A solid's projected plan lines (flat `[x0, y0, x1, y1, ...]`, in the frame its
 * meshes are in) less what a stair covers. The same array when nothing is.
 */
export const projectionUnderStairs = (
  segs: Float32Array,
  meshes: readonly MeshData[],
  covers: StairCover[],
  place?: Transform & { baseZ?: number },
): Float32Array => {
  if (covers.length === 0) return segs;
  const over = coversOver(covers, topOf(meshes) + (place?.baseZ ?? 0), place);
  if (over.length === 0) return segs;
  const out: number[] = [];
  let changed = false;
  for (let i = 0; i + 3 < segs.length; i += 4) {
    const parts = shown(segs[i], segs[i + 1], segs[i + 2], segs[i + 3], over);
    if (!parts) out.push(segs[i], segs[i + 1], segs[i + 2], segs[i + 3]);
    else {
      changed = true;
      for (const [a, b] of parts) out.push(a[0], a[1], b[0], b[1]);
    }
  }
  return changed ? Float32Array.from(out) : segs;
};

/** The extrusion each outline edge belongs to (per model). */
const owners = new WeakMap<SceneModel['extrusions'], { profiles: SceneModel['profiles']; map: Map<Id, Id> }>();
const edgeOwners = (m: SceneModel): Map<Id, Id> => {
  const hit = owners.get(m.extrusions);
  if (hit && hit.profiles === m.profiles) return hit.map;
  const map = new Map<Id, Id>();
  for (const ex of Object.values(m.extrusions))
    for (const pid of [ex.outerProfileId, ...(ex.holeProfileIds ?? [])]) for (const e of m.profiles[pid]?.edgeIds ?? []) map.set(e, ex.id);
  if (Object.isFrozen(m.extrusions)) owners.set(m.extrusions, { profiles: m.profiles, map });
  return map;
};

/** The covers over extrusion `id` (its drawn body's top), in its group's frame when placed. */
const coversOverExtrusion = (m: SceneModel, id: Id, covers: StairCover[], t?: Transform): StairCover[] => {
  const mesh = sharedElementMeshes.extrusionMesh(m, id);
  return mesh ? coversOver(covers, topOf([mesh]), t) : [];
};

/**
 * Plan edges less what a stair covers: the outline edges of solids that lie
 * under one are cut at the stair's shape. A cut edge comes back as straight
 * pieces carrying the edge's own id, so pens and line types resolve as before;
 * they are for drawing only. The same array when nothing is covered.
 */
export const edgesUnderStairs = (
  m: SceneModel,
  edges: Edge[],
  covers: StairCover[],
  t?: Transform,
  /** The extrusion of each outline edge, when the caller has the map at hand. */
  owner?: ReadonlyMap<Id, Id>,
): Edge[] => {
  if (covers.length === 0) return edges;
  const own = owner ?? edgeOwners(m);
  const all = coversOver(covers, -Infinity, t); // every cover, in the edges' frame
  const byOwner = new Map<Id, StairCover[]>();
  const out: Edge[] = [];
  let changed = false;
  for (const e of edges) {
    const id = own.get(e.id);
    const pts = id ? tessellateEdgePoints(e) : [];
    const near = id && pts.some((p, i) => i > 0 && all.some((c) => meets(c, pts[i - 1][0], pts[i - 1][1], p[0], p[1])));
    let over: StairCover[] = [];
    if (id && near) {
      over = byOwner.get(id) ?? coversOverExtrusion(m, id, covers, t);
      byOwner.set(id, over);
    }
    const pieces = over.length ? pts.slice(1).map((p, i) => ({ a: pts[i], b: p, parts: shown(pts[i][0], pts[i][1], p[0], p[1], over) })) : [];
    if (!pieces.some((p) => p.parts)) {
      out.push(e);
      continue;
    }
    changed = true;
    const { sweep: _sweep, ...flat } = e;
    for (const { a, b, parts } of pieces) for (const [start, end] of parts ?? [[a, b]]) out.push({ ...flat, start, end });
  }
  return changed ? out : edges;
};

/** What is left of the plan symbol of a beam that lies under a stair. */
export interface CutBeamPlan {
  outline: [Vec2, Vec2][];
  axis: [Vec2, Vec2][];
}

/** A beam's outline and axis less what a stair covers; null = the symbol draws whole. */
export const beamUnderStairs = (m: Pick<SceneModel, 'levels' | 'sectionProfiles'>, x: Beam, plan: StructuralPlan, covers: StairCover[]): CutBeamPlan | null => {
  const ring = plan.rings[0] ?? [];
  const outline = ring.map((p, i): [Vec2, Vec2] => [p, ring[(i + 1) % ring.length]]);
  if (!covers.some((c) => outline.some(([a, b]) => meets(c, a[0], a[1], b[0], b[1])))) return null;
  const mesh = buildStructuralMesh(m, x);
  const over = mesh ? coversOver(covers, topOf([mesh])) : [];
  if (over.length === 0) return null;
  let cut = false;
  const rest = (segs: [Vec2, Vec2][]): [Vec2, Vec2][] =>
    segs.flatMap(([a, b]) => {
      const parts = shown(a[0], a[1], b[0], b[1], over);
      if (parts) cut = true;
      return parts ?? [[a, b] as [Vec2, Vec2]];
    });
  const out = { outline: rest(outline), axis: rest([plan.axis]) };
  return cut ? out : null;
};

/** Material hatches of solids less what a stair covers. */
export const hatchesUnderStairs = (m: SceneModel, hatches: MaterialHatch[], covers: StairCover[], t?: Transform): MaterialHatch[] => {
  if (covers.length === 0) return hatches;
  return hatches.map((h) => {
    const over = coversOverExtrusion(m, h.id, covers, t);
    if (over.length === 0) return h;
    return { ...h, segments: h.segments.flatMap(([a, b]) => shown(a[0], a[1], b[0], b[1], over) ?? [[a, b] as [Vec2, Vec2]]) };
  });
};
