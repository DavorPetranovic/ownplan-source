/**
 * 2D boolean commands on regions (G34): Union, Subtract and Intersect of two
 * or more fills (filled regions) or two or more slabs (extrusions), through
 * the `polygon-boolean-2d` slot (`polyBool`).
 *
 * The first region is the one kept: the result is written onto it (its id,
 * fill, pen, layer, level, height and material stay; the largest result piece
 * reshapes it and any further pieces become siblings cloning it), and the
 * other operands are removed. The caller wraps the call in one `commit`, so
 * the whole command is one undo step. A refused command leaves the model as it
 * was. Arc edges are tessellated through the clipper (as the Add / Subtract
 * area tools do), so the result outline is a polygon.
 */
import { type SceneModel, type Id, type Link } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { profileRing, pruneSolidOps } from '../model';
import { regionArea, type MultiPoly, type BooleanFailure } from '../geometry/regionBoolean';
import { regionCrossesItself } from '../geometry/ringCrossing';
import { ARC_TOL_MM } from '../geometry/arc';
import { polyBool, type BoolOp } from '../blocks/polygon-boolean-2d';
import { writeFilledRegionPieces } from './filledRegionBoolean';
import { writeExtrusionPieces } from './extrusionBoolean';

export type RegionCombineOp = 'union' | 'subtract' | 'intersect';
export type RegionCombineKind = 'filledRegion' | 'extrusion';

export type RegionCombineResult =
  | { ok: true; createdIds: Id[] }
  | { ok: false; reason: BooleanFailure | 'kind' | 'level' };

const PORT_OP: Record<RegionCombineOp, BoolOp> = { union: 'union', subtract: 'difference', intersect: 'intersection' };

/** Outer + holes of a profile-backed region, as one boolean piece. */
const regionOf = (m: SceneModel, outerId: Id, holeIds: Id[]): MultiPoly => {
  const ring = (pid: Id) => profileRing(m, pid).map((p) => [p[0], p[1]] as Vec2);
  const outer = ring(outerId);
  if (outer.length < 3) return [];
  return [{ outer, holes: holeIds.map(ring).filter((h) => h.length >= 3) }];
};

const operand = (m: SceneModel, kind: RegionCombineKind, id: Id): MultiPoly | null => {
  if (kind === 'filledRegion') {
    const fr = m.filledRegions[id];
    return fr ? regionOf(m, fr.outerProfileId, fr.holeProfileIds) : null;
  }
  const ex = m.extrusions[id];
  // A tilted solid's plan outline is not its profile (v59): not an operand.
  return ex && !ex.tilt ? regionOf(m, ex.outerProfileId, ex.holeProfileIds) : null;
};

/**
 * Whether `id` sits where `firstId` does: the same storey, and for slabs the
 * same base offset and height. A combine never moves geometry between storeys.
 */
const sameStorey = (m: SceneModel, kind: RegionCombineKind, firstId: Id, id: Id): boolean => {
  if (kind === 'filledRegion') return (m.filledRegions[firstId]?.levelId ?? null) === (m.filledRegions[id]?.levelId ?? null);
  const a = m.extrusions[firstId];
  const b = m.extrusions[id];
  if (!a || !b) return false;
  return (a.levelId ?? null) === (b.levelId ?? null) && (a.baseOffset ?? 0) === (b.baseOffset ?? 0) && a.height === b.height;
};

const sameArea = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b), 1) * 1e-6;

/**
 * The pure geometry of a combine: `first op others[0] op others[1] ...`.
 * Refuses a union of regions that do not touch (`disjoint`), a subtract that
 * removes nothing (`noop`) or everything (`empty`), an intersect with no
 * overlap (`empty`), and crossing outlines (`degenerate`).
 */
export const combineRegionGeometry = (first: MultiPoly, others: MultiPoly[], op: RegionCombineOp): { ok: true; pieces: MultiPoly } | { ok: false; reason: BooleanFailure } => {
  if (first.length === 0 || others.length === 0 || others.some((o) => o.length === 0)) return { ok: false, reason: 'degenerate' };
  if ([first, ...others].some((r) => regionCrossesItself(r, ARC_TOL_MM))) return { ok: false, reason: 'degenerate' };
  let acc = first;
  for (const o of others) {
    const before = regionArea(acc);
    const r = polyBool(PORT_OP[op], acc, o);
    if (!r.ok) return { ok: false, reason: 'degenerate' };
    const next = r.value;
    if (next.length === 0) return { ok: false, reason: 'empty' };
    if (op === 'union' && next.length > acc.length) return { ok: false, reason: 'disjoint' };
    if (op === 'subtract' && sameArea(regionArea(next), before)) return { ok: false, reason: 'noop' };
    acc = next;
  }
  return { ok: true, pieces: acc };
};

/** Delete a region's outline edges and profiles, and links anchored to them. */
const dropProfiles = (m: SceneModel, profileIds: Id[]): void => {
  const edges = new Set<Id>();
  for (const pid of profileIds) {
    for (const eid of m.profiles[pid]?.edgeIds ?? []) {
      edges.add(eid);
      delete m.edges[eid];
    }
    delete m.profiles[pid];
  }
  for (const [lid, link] of Object.entries(m.links) as [Id, Link][]) {
    if (edges.has(link.referenceEdgeId) || edges.has(link.dependentEdgeId)) delete m.links[lid];
  }
};

const removeOperand = (m: SceneModel, kind: RegionCombineKind, id: Id): void => {
  if (kind === 'filledRegion') {
    const fr = m.filledRegions[id];
    if (!fr) return;
    dropProfiles(m, [fr.outerProfileId, ...fr.holeProfileIds]);
    delete m.filledRegions[id];
  } else {
    const ex = m.extrusions[id];
    if (!ex) return;
    dropProfiles(m, [ex.outerProfileId, ...ex.holeProfileIds]);
    delete m.extrusions[id];
    pruneSolidOps(m);
  }
  for (const d of Object.values(m.componentDefs)) d.memberIds = d.memberIds.filter((x) => x !== id);
};

/**
 * Combine `firstId` with `otherIds` (all of `kind`) in place. On success the
 * first region holds the result and the others are gone.
 */
export const combineRegions = (
  m: SceneModel,
  kind: RegionCombineKind,
  op: RegionCombineOp,
  firstId: Id,
  otherIds: Id[],
): RegionCombineResult => {
  const others = otherIds.filter((id) => id !== firstId);
  const first = operand(m, kind, firstId);
  const rest = others.map((id) => operand(m, kind, id));
  if (!first || others.length === 0 || rest.some((r) => r === null)) return { ok: false, reason: 'kind' };
  if (others.some((id) => !sameStorey(m, kind, firstId, id))) return { ok: false, reason: 'level' };
  const res = combineRegionGeometry(first, rest as MultiPoly[], op);
  if (!res.ok) return res;
  for (const id of others) removeOperand(m, kind, id);
  const createdIds = kind === 'filledRegion' ? writeFilledRegionPieces(m, firstId, res.pieces) : writeExtrusionPieces(m, firstId, res.pieces);
  return { ok: true, createdIds };
};

/** One short line for a refused combine (the notice the command shows). */
export const combineRefusal = (reason: BooleanFailure | 'kind' | 'level', op: RegionCombineOp): string => {
  switch (reason) {
    case 'disjoint':
      return 'Union needs regions that overlap or touch.';
    case 'noop':
      return 'Nothing to subtract: the regions do not overlap.';
    case 'empty':
      return op === 'intersect' ? 'The regions do not overlap.' : 'Subtract would remove the whole region.';
    case 'kind':
      return 'Pick another region of the same kind.';
    case 'level':
      return 'The regions sit on different storeys or heights.';
    default:
      return 'The outlines cross themselves; fix them first.';
  }
};
