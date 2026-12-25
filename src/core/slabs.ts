/**
 * Slabs (v89, gap G08): slab types (shared layer build-ups), stairwells and
 * the slab edge offset. A slab is a plain extrusion; these are the extras a
 * slab can carry.
 *
 * - A slab type lists its layers top to bottom. A typed slab is as thick as
 *   its layers' total (`resolveHeight` reads it; `syncSlabHeights` keeps the
 *   stored `height` equal), and a section cut fills each layer on its own.
 * - A stairwell is derived on read: a stair passing through a slab cuts its
 *   plan footprint out of the slab's body and plan fill when the slab
 *   (`Extrusion.stairwells`) or the stair (`Stair.cutsSlabs`) asks for it.
 * - The edge offset moves the stored outline (`offsetSlabOutline`), so plan,
 *   3D, pick and print all read one outline.
 *
 * Pure core: no React, no three.js. 2D booleans go through the block slot.
 */
import type { Extrusion, Id, SceneModel, SlabLayer, SlabType, Stair } from './types';
import { isSealedTable } from './deps/depsIndex';
import { isGroupMemberIndexed } from './deps/lookups';
import type { Vec2 } from './geometry/vec2';
import type { MultiPoly } from './geometry/polyTypes';
import { polyBool } from './blocks/polygon-boolean-2d';
import { baseZOfExtrusion, profileEdges, profileRing } from './model';
import { isArc } from './geometry/arc';
import { offsetPolyline } from './wall/outline';
import { ringCrossesItself } from './geometry/ringCrossing';
import { signedPolygonArea } from './geometry/polygon';
import { stairSite, resolveStair } from './stairs/resolve';
import { defMemberIds } from './group';
import { resolveHeight } from './mesh/height';

/** Layer thickness bounds (mm). */
export const SLAB_LAYER_MIN = 1;
export const SLAB_LAYER_MAX = 5_000;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A stored layer as this build reads it, or null when it has no usable thickness. */
export const normalizeSlabLayer = (raw: unknown): SlabLayer | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!finite(r.thickness) || r.thickness < SLAB_LAYER_MIN || r.thickness > SLAB_LAYER_MAX) return null;
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Layer';
  return {
    name,
    thickness: r.thickness,
    ...(typeof r.materialId === 'string' && r.materialId ? { materialId: r.materialId } : {}),
  };
};

/** A stored slab type as this build reads it: unusable layers dropped; null when none is left. */
export const normalizeSlabType = (raw: unknown, id: Id): SlabType | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const layers = Array.isArray(r.layers) ? r.layers.map(normalizeSlabLayer).filter((l): l is SlabLayer => !!l) : [];
  if (layers.length === 0) return null;
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : 'Slab type';
  return { id, name, layers };
};

/** Every readable slab type of a stored table (load path). */
export const normalizeSlabTypes = (raw: unknown): Record<Id, SlabType> => {
  const out: Record<Id, SlabType> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, t] of Object.entries(raw as Record<string, unknown>)) {
    const n = normalizeSlabType(t, id);
    if (n) out[id] = n;
  }
  return out;
};

/** The build-up's total thickness (mm). */
export const slabTypeThickness = (t: Pick<SlabType, 'layers'>): number => t.layers.reduce((a, l) => a + l.thickness, 0);

/** The slab type of an extrusion, or null (untyped, or a type the model does not have). */
export const slabTypeOf = (m: Pick<SceneModel, 'slabTypes'>, ex: Pick<Extrusion, 'slabTypeId'>): SlabType | null => {
  const t = ex.slabTypeId ? m.slabTypes?.[ex.slabTypeId] : undefined;
  return t && t.layers.length > 0 && slabTypeThickness(t) > 0 ? t : null;
};

/**
 * Keep every typed slab's stored `height` equal to its type's total, and drop
 * a `slabTypeId` the model does not have. Mutates `m`; returns it.
 */
export const syncSlabHeights = (m: SceneModel): SceneModel => {
  for (const ex of Object.values(m.extrusions)) {
    if (!ex.slabTypeId) continue;
    const t = slabTypeOf(m, ex);
    if (!t) {
      delete ex.slabTypeId;
      continue;
    }
    ex.height = slabTypeThickness(t);
  }
  return m;
};

/** One layer placed in Z: `z0` its bottom, `z1` its top (world mm). */
export interface SlabLayerBand {
  layer: SlabLayer;
  index: number;
  z0: number;
  z1: number;
}

/**
 * A typed slab's layers placed top to bottom from the slab's top face, or null
 * when the slab is untyped. A tilted or tapered solid has no layer bands: its
 * faces are not level, so it is filled as one body.
 */
export const slabLayerBands = (m: SceneModel, ex: Extrusion): SlabLayerBand[] | null => {
  const t = slabTypeOf(m, ex);
  if (!t || ex.tilt || (ex.taperAngle ?? 0) !== 0) return null;
  const bottom = baseZOfExtrusion(m, ex.id);
  let top = bottom + slabTypeThickness(t);
  return t.layers.map((layer, index) => {
    const z1 = top;
    top -= layer.thickness;
    return { layer, index, z0: top, z1 };
  });
};

/** Height tolerance (mm) for a slab meeting a stair's foot or top. */
const Z_EPS = 0.5;

interface GroupMemberCache {
  componentDefs: SceneModel['componentDefs'];
  /** Per group, in iteration order: the group, its definition, the member list it read and that list's length. */
  groups: unknown[];
  defs: unknown[];
  lists: unknown[];
  lengths: number[];
  ids: Set<Id>;
}

/** Cache of the group member set, keyed by the model's `groups` record. */
const groupMemberCache = new WeakMap<object, GroupMemberCache>();

const buildGroupMemberCache = (m: SceneModel): GroupMemberCache => {
  const c: GroupMemberCache = {
    componentDefs: m.componentDefs,
    groups: [],
    defs: [],
    lists: [],
    lengths: [],
    ids: new Set<Id>(),
  };
  for (const g of Object.values(m.groups)) {
    const def = m.componentDefs[g.defId];
    c.groups.push(g);
    c.defs.push(def);
    c.lists.push(def?.memberIds);
    c.lengths.push(def?.memberIds.length ?? -1);
    for (const id of defMemberIds(m, g)) c.ids.add(id);
  }
  return c;
};

/**
 * Whether a cached entry still matches the model. It walks the groups in place
 * and allocates nothing, because stairwellRings asks once per extrusion and a
 * hit has to stay far cheaper than a rebuild.
 */
const groupMemberCacheValid = (m: SceneModel, c: GroupMemberCache): boolean => {
  if (c.componentDefs !== m.componentDefs) return false;
  const groups = m.groups;
  const n = c.groups.length;
  let i = 0;
  for (const k in groups) {
    if (i >= n) return false;
    const g = groups[k];
    if (g !== c.groups[i]) return false;
    const def = m.componentDefs[g.defId];
    if (def !== c.defs[i]) return false;
    const list = def?.memberIds;
    if (list !== c.lists[i] || (list?.length ?? -1) !== c.lengths[i]) return false;
    i++;
  }
  return i === n;
};

/**
 * Every id that is a member of some group. stairwellRings asks this for every
 * extrusion, and rebuilding the set each time made one derivation pass
 * quadratic on big models. The set is cached per `groups` record and checked
 * against each group, its definition, its member array and that array's
 * length, so an edit that adds, removes or regroups members, in place on a
 * draft or by replacing records, rebuilds it.
 */
export const groupMemberIds = (m: SceneModel): Set<Id> => {
  const hit = groupMemberCache.get(m.groups);
  if (hit && groupMemberCacheValid(m, hit)) return hit.ids;
  const c = buildGroupMemberCache(m);
  groupMemberCache.set(m.groups, c);
  return c.ids;
};

/** Whether a solid is a member of any group's definition (deps index when sealed, else the cached member set). */
const isGroupMember = (m: SceneModel, id: Id): boolean => isGroupMemberIndexed(m, id) ?? groupMemberIds(m).has(id);

/**
 * What one stair cuts out of the slabs it passes (incremental scale stage 5,
 * the stair cutter query): its foot and top z and its plan footprint rings.
 * null = no positive rise, so it cuts nothing.
 */
interface StairCutter {
  foot: number;
  top: number;
  rings: readonly Vec2[][];
}

const computeCutter = (m: SceneModel, s: Stair): StairCutter | null => {
  const site = stairSite(m, s);
  const resolved = resolveStair(m, s);
  const rise = site.storeyRise ?? resolved.metrics.rise;
  if (!(rise > 0)) return null;
  const foot = site.baseZ;
  return { foot, top: foot + rise, rings: resolved.plan.footprint.filter((r) => r.length >= 3) };
};

/**
 * Cutters per stair record. stairSite and resolveStair read the stair and the
 * levels table only, so a cutter is a function of (stair, levels) and is kept
 * while both are the same objects; it is cached only when both are sealed
 * (published by the store or frozen), so a stair edited in place is never
 * served stale. Before, stairwellRings resolved every stair once per solid
 * per pass: stairs x solids resolveStair calls on every draw.
 */
const cutterCache = new WeakMap<object, { levels: object; cutter: StairCutter | null }>();

const stairCutter = (m: SceneModel, s: Stair): StairCutter | null => {
  if (!isSealedTable(m.stairs) || !isSealedTable(m.levels)) return computeCutter(m, s);
  const hit = cutterCache.get(s);
  if (hit && hit.levels === m.levels) return hit.cutter;
  const cutter = computeCutter(m, s);
  cutterCache.set(s, { levels: m.levels, cutter });
  return cutter;
};

/** The stairs in table order, whether any cuts slabs, and each one's cutter (computed on first ask). */
interface StairCutterList {
  stairs: Stair[];
  anyCuts: boolean;
  cutter: (m: SceneModel, i: number) => StairCutter | null;
}

/** Per sealed stairs table and levels table (stage 17: one list for every solid of a pass). */
const cutterListCache = new WeakMap<object, { levels: object; list: StairCutterList }>();

const makeCutterList = (m: SceneModel): StairCutterList => {
  const stairs = Object.values(m.stairs ?? {});
  const cutters: (StairCutter | null | undefined)[] = new Array(stairs.length);
  return {
    stairs,
    anyCuts: stairs.some((s) => s.cutsSlabs),
    cutter: (mm, i) => {
      let c = cutters[i];
      if (c === undefined) c = cutters[i] = stairCutter(mm, stairs[i]);
      return c;
    },
  };
};

/**
 * stairwellRings runs once per solid: on a 10x campus (34k solids) the
 * `Object.values` of the stairs table and a cutter cache lookup per stair per
 * solid took about 450 ms of a schedule. The list is kept per stairs and levels
 * table while both are sealed (a cutter depends on the stair and the levels
 * only); otherwise it is built per call, as before.
 */
const stairCutterList = (m: SceneModel): StairCutterList => {
  const table = m.stairs;
  if (!table || !isSealedTable(table) || !isSealedTable(m.levels)) return makeCutterList(m);
  const hit = cutterListCache.get(table);
  if (hit && hit.levels === m.levels) return hit.list;
  const list = makeCutterList(m);
  cutterListCache.set(table, { levels: m.levels, list });
  return list;
};

/**
 * The stairwell rings cut out of a slab: the plan footprint of every stair
 * passing through it, when the slab or the stair asks for it. A stair passes
 * through a slab when the slab's underside lies above the stair's foot and no
 * higher than its top, so the floor a stair stands on is never cut. A stair
 * that asks (`cutsSlabs`) also needs the solid's top at or above the stair's
 * top, so it opens slabs and leaves furniture inside the rise alone. A tilted or
 * tapered solid and a group member get none.
 */
export const stairwellRings = (m: SceneModel, ex: Extrusion, height: number): Vec2[][] => {
  const list = stairCutterList(m);
  if (list.stairs.length === 0) return [];
  if (!ex.stairwells && !list.anyCuts) return [];
  if (ex.tilt || (ex.taperAngle ?? 0) !== 0) return [];
  const bottom = baseZOfExtrusion(m, ex.id);
  if (!(height > 0)) return [];
  const rings: Vec2[][] = [];
  const { stairs } = list;
  for (let i = 0; i < stairs.length; i++) {
    const s = stairs[i];
    if (!ex.stairwells && !s.cutsSlabs) continue;
    const cutter = list.cutter(m, i);
    if (!cutter) continue;
    const { foot, top } = cutter;
    if (!(bottom > foot + Z_EPS && bottom <= top + Z_EPS)) continue;
    // A stair's own Stairwell opens only solids that span its head (a floor
    // slab): a bench or a cupboard inside the rise stays whole.
    if (!ex.stairwells && bottom + height < top - Z_EPS) continue;
    for (const r of cutter.rings) rings.push(r.map((p) => [p[0], p[1]] as Vec2));
  }
  // A group member gets no stairwell. Checked last: scanning every group's
  // members is the costly test, and only a solid a stair actually cuts needs it
  // (once per solid per draw on a large model, the scan cost seconds).
  if (rings.length > 0 && isGroupMember(m, ex.id)) return [];
  return rings;
};

/**
 * An extrusion's plan region: its outline minus its stored holes and its
 * stairwells (derived), as disjoint pieces. Without stairwells this is the
 * stored outline and holes as they are (one piece). A failed boolean falls
 * back to the stored region, so a slab never disappears.
 */
export const extrusionRegion = (m: SceneModel, ex: Extrusion, height: number = ex.height): MultiPoly => {
  const outer = profileRing(m, ex.outerProfileId);
  if (outer.length < 3) return [];
  return regionMinusWells(m, ex, outer, stairwellRings(m, ex, height));
};

/** {@link extrusionRegion} with the stairwell rings already resolved (stage 7: the 3D derive keys on them). */
export const extrusionRegionWith = (m: SceneModel, ex: Extrusion, wells: Vec2[][]): MultiPoly => {
  const outer = profileRing(m, ex.outerProfileId);
  if (outer.length < 3) return [];
  return regionMinusWells(m, ex, outer, wells);
};

const regionMinusWells = (m: SceneModel, ex: Extrusion, outer: Vec2[], wells: Vec2[][]): MultiPoly => {
  const holes = (ex.holeProfileIds ?? []).map((id) => profileRing(m, id)).filter((h) => h.length >= 3);
  const stored: MultiPoly = [{ outer, holes }];
  if (wells.length === 0) return stored;
  const r = polyBool('difference', stored, wells.map((w) => ({ outer: w, holes: [] })));
  return r.ok ? r.value : stored;
};

/** Whether an extrusion has stairwells cut out of it right now. */
export const hasStairwells = (m: SceneModel, ex: Extrusion): boolean =>
  stairwellRings(m, ex, resolveHeight(m, ex)).length > 0;

/**
 * A closed ring moved `value` mm outward (negative = inward) with mitered
 * corners, or null when the result is no longer the same shape grown or
 * shrunk: an edge turned round, the outline crossing itself or collapsing.
 */
const offsetRing = (ring: Vec2[], value: number): Vec2[] | null => {
  if (ring.length < 3) return null;
  if (value === 0) return ring.map((p) => [p[0], p[1]] as Vec2);
  const area = signedPolygonArea(ring);
  if (Math.abs(area) < 1e-6) return null;
  // offsetPolyline moves to the left normal: inward for a CCW ring, so outward is -value there.
  const moved = offsetPolyline([...ring, ring[0]], area > 0 ? -value : value).slice(0, ring.length);
  const nextArea = signedPolygonArea(moved);
  if (Math.sign(nextArea) !== Math.sign(area) || Math.abs(nextArea) < 1e-6) return null;
  // Every edge keeps its direction: an inward offset past an edge's length turns it round.
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    const dx0 = ring[j][0] - ring[i][0];
    const dy0 = ring[j][1] - ring[i][1];
    const dx1 = moved[j][0] - moved[i][0];
    const dy1 = moved[j][1] - moved[i][1];
    if (dx0 * dx1 + dy0 * dy1 <= 0) return null;
  }
  return ringCrossesItself(moved) ? null : moved;
};

/**
 * Move a slab's outline so it sits `value` mm outside the line it was drawn on
 * (negative = inside), by offsetting the stored outline by the change from the
 * current `edgeOffset`. Straight edges only. Refused (false, `m` untouched) for
 * an arc edge, or when the offset outline would cross itself or turn over.
 * Edge and extrusion objects are replaced, never mutated, so a caller may try
 * it on a shallow copy of a live model.
 */
export const offsetSlabOutline = (m: SceneModel, exId: Id, value: number): boolean => {
  const ex = m.extrusions[exId];
  if (!ex || !finite(value)) return false;
  const delta = value - (ex.edgeOffset ?? 0);
  if (Math.abs(delta) < 1e-9) return true;
  const edges = profileEdges(m, ex.outerProfileId);
  if (edges.length < 3 || edges.some((e) => isArc(e.sweep))) return false;
  const moved = offsetRing(edges.map((e) => e.start), delta);
  if (!moved) return false;
  edges.forEach((e, i) => {
    const q = moved[(i + 1) % moved.length];
    m.edges[e.id] = { ...m.edges[e.id], start: [moved[i][0], moved[i][1]], end: [q[0], q[1]] };
  });
  const next = { ...ex };
  if (value === 0) delete next.edgeOffset;
  else next.edgeOffset = value;
  m.extrusions[exId] = next;
  return true;
};

/** Offset a drawn outline `value` mm outward (negative = inward), or null when it cannot be. */
export const offsetDrawnOutline = (points: Vec2[], value: number): Vec2[] | null => offsetRing(points, value);

