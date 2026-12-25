/**
 * FROZEN ORACLE COPY (incremental scale, stage 3 review fix). Do not edit.
 *
 * Verbatim copy of src/core/objectMembers.ts at stream/scale 3c7c6956 (behaviour identical to f1af428d), imports
 * rewritten to the other frozen copies. The reference commit
 * (tests/oracle/referenceCommit.ts) runs only these copies, so the copy-on-write
 * commit (stage 4) and the scoped passes (stage 13) cannot share a bug with it.
 * Its content hash is pinned by tests/oracle/frozenCommit.test.ts.
 */
/**
 * Object-editor member positioning (v56, phase 2).
 *
 * A member of an object (an extrusion, revolve or filled region) can carry a
 * variable-drivable **placement offset** — a rigid transform (plan translate
 * X/Y, a Z base-offset, rotation about the editor origin) laid on top of its
 * authored geometry. The offset per axis is either a fixed value
 * ({@link MemberPlacement}) or driven by an object variable (a `memberOffset*` /
 * `memberRotation` binding, which wins).
 *
 * `repositionMembers` reconciles every member's geometry to its resolved offset.
 * It runs inside the store's `commit()` (after the solver), so a variable-value
 * edit moves the member live with no re-placement and no render-path changes —
 * the members' stored coordinates ARE the offset geometry, which every 2D/3D/HLR
 * path already reads. The reconcile is incremental: it applies the delta between
 * the resolved offset and the last-applied one (`applied*`), so it is a no-op on
 * unrelated commits and never double-counts. Idempotent and pure-ish (mutates
 * the passed model, like the other core mutators).
 */
import type { Id, SceneModel, Variable, MemberPlacement } from '../../../src/core/types';
import type { Vec2 } from '../../../src/core/geometry/vec2';
import { effectiveVariableValue, variableFor } from '../frozenSolver/variables';
import { defMemberIds } from '../../../src/core/group';
import { revolveEdgeIds } from '../../../src/core/model';

/** The variable table that drives a member's placement: its owning group's
 *  (a placed object) or the model's own (an object editor). */
const tableForMember = (
  m: SceneModel,
  memberId: Id,
  groupOf: Map<Id, Id>,
): Record<Id, Variable> | undefined => {
  const gid = groupOf.get(memberId);
  return gid ? m.groups[gid]?.variables : m.variables;
};

/** Resolve one placement axis: the bound variable's effective value, else the
 *  fixed fallback (0 when absent). */
const axisValue = (
  m: SceneModel,
  table: Record<Id, Variable> | undefined,
  memberId: Id,
  target: 'memberOffsetX' | 'memberOffsetY' | 'memberOffsetZ' | 'memberRotation',
  fixed: number | undefined,
): number => {
  const v = variableFor(table, target, memberId);
  if (v) {
    const val = effectiveVariableValue(m, table, v.id);
    if (val !== undefined && Number.isFinite(val)) return val;
  }
  return fixed ?? 0;
};

/**
 * The same plan point, bit for bit (Object.is per coordinate, so -0 and 0
 * differ as they do to the commit's value compare). The equal-value write
 * guards use it: skipping a write is then exactly equivalent to making it.
 */
const samePointExact = (a: readonly number[] | undefined, b: readonly number[]): boolean =>
  !!a && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/** Translate + rotate (about the origin) one point: R·p + t. */
const rigid = (p: Vec2, cos: number, sin: number, tx: number, ty: number): Vec2 => [
  cos * p[0] - sin * p[1] + tx,
  sin * p[0] + cos * p[1] + ty,
];

/**
 * Apply the net rigid transform that carries a member from its last-applied
 * offset to its target offset — `T_target ∘ T_applied⁻¹`, all about the editor
 * origin — to the member's plan geometry (edges + a revolve's axis). Z is a
 * separate additive base-offset delta.
 */
const applyMemberDelta = (
  m: SceneModel,
  memberId: Id,
  target: { x: number; y: number; z: number; rot: number },
  applied: { x: number; y: number; z: number; rot: number },
): void => {
  const dRot = ((target.rot - applied.rot) * Math.PI) / 180;
  const cos = Math.cos(dRot);
  const sin = Math.sin(dRot);
  // net = T_target ∘ T_applied⁻¹ : p → R_d·(p − t_applied) + t_target
  //     = R_d·p + (t_target − R_d·t_applied)
  const tx = target.x - (cos * applied.x - sin * applied.y);
  const ty = target.y - (sin * applied.x + cos * applied.y);
  const dZ = target.z - applied.z;

  const moveEdges = (edgeIds: Id[]): void => {
    for (const eid of edgeIds) {
      const e = m.edges[eid];
      if (!e) continue;
      e.start = rigid(e.start, cos, sin, tx, ty);
      e.end = rigid(e.end, cos, sin, tx, ty);
    }
  };

  const ex = m.extrusions[memberId];
  if (ex) {
    const pids = [ex.outerProfileId, ...ex.holeProfileIds];
    for (const pid of pids) moveEdges(m.profiles[pid]?.edgeIds ?? []);
    // The tilt line (v81) rides with the member: its plan point and direction
    // turn and move like the edges; its height is above the base, so the Z
    // delta carries it.
    if (ex.tilt) {
      ex.tilt.pivot = rigid(ex.tilt.pivot, cos, sin, tx, ty);
      ex.tilt.axisDir = rigid(ex.tilt.axisDir, cos, sin, 0, 0);
    }
    if (dZ) ex.baseOffset = (ex.baseOffset ?? 0) + dZ;
    return;
  }
  const rev = m.revolves[memberId];
  if (rev) {
    moveEdges(revolveEdgeIds(m, memberId));
    // The axis is not an edge — move + rotate it explicitly (matches group.ts).
    const o = rev.axisOrigin;
    const tip: Vec2 = [o[0] + rev.axisDir[0], o[1] + rev.axisDir[1]];
    const no = rigid(o, cos, sin, tx, ty);
    const nt = rigid(tip, cos, sin, tx, ty);
    rev.axisOrigin = no;
    rev.axisDir = [nt[0] - no[0], nt[1] - no[1]];
    if (dZ) rev.baseOffset = (rev.baseOffset ?? 0) + dZ;
    return;
  }
  const fr = m.filledRegions[memberId];
  if (fr) {
    const pids = [fr.outerProfileId, ...fr.holeProfileIds];
    for (const pid of pids) moveEdges(m.profiles[pid]?.edgeIds ?? []);
    // A filled region is 2D — no Z.
  }
};

const OFFSET_TARGETS = ['memberOffsetX', 'memberOffsetY', 'memberOffsetZ', 'memberRotation'] as const;

/**
 * Reconcile every positioned member to its resolved offset. A member is
 * positioned if it has a placement record OR is targeted by a `memberOffset*` /
 * `memberRotation` binding (in the model's or any group's table). Mutates `m`
 * and returns it; a cheap no-op when nothing is positioned. Lazily creates a
 * placement record to hold the incremental `applied*` bookkeeping.
 */
export const repositionMembers = (m: SceneModel): SceneModel => {
  // member id → owning group id (a placed object), for the driving table.
  const groupOf = new Map<Id, Id>();
  for (const g of Object.values(m.groups)) for (const id of defMemberIds(m, g)) groupOf.set(id, g.id);

  // Every member to reconcile: those with a placement + those a variable drives.
  const memberIds = new Set<Id>(Object.keys(m.memberPlacements ?? {}));
  const scan = (table?: Record<Id, Variable>): void => {
    if (!table) return;
    for (const v of Object.values(table)) {
      for (const b of v.bindings) {
        if ((OFFSET_TARGETS as readonly string[]).includes(b.target) && 'memberId' in b) memberIds.add(b.memberId);
      }
    }
  };
  scan(m.variables);
  for (const g of Object.values(m.groups)) scan(g.variables);
  if (memberIds.size === 0) return m;

  for (const memberId of memberIds) {
    if (!m.extrusions[memberId] && !m.revolves[memberId] && !m.filledRegions[memberId]) continue;
    const table = tableForMember(m, memberId, groupOf);
    const pl = ((m.memberPlacements ??= {})[memberId] ??= { memberId });
    const target = {
      x: axisValue(m, table, memberId, 'memberOffsetX', pl.x),
      y: axisValue(m, table, memberId, 'memberOffsetY', pl.y),
      z: axisValue(m, table, memberId, 'memberOffsetZ', pl.z),
      rot: axisValue(m, table, memberId, 'memberRotation', pl.rotation),
    };
    const applied = {
      x: pl.appliedX ?? 0,
      y: pl.appliedY ?? 0,
      z: pl.appliedZ ?? 0,
      rot: pl.appliedRotation ?? 0,
    };
    if (target.x === applied.x && target.y === applied.y && target.z === applied.z && target.rot === applied.rot) {
      continue; // already in place
    }
    applyMemberDelta(m, memberId, target, applied);
    pl.appliedX = target.x;
    pl.appliedY = target.y;
    pl.appliedZ = target.z;
    pl.appliedRotation = target.rot;
  }
  return m;
};

/** The rigid offset currently baked into a member's coordinates (its `applied*`
 *  bookkeeping). Used to recover base geometry for the definition hash. */
export const appliedOffsetOf = (
  m: SceneModel,
  memberId: Id,
): { x: number; y: number; z: number; rot: number } => {
  const pl = m.memberPlacements?.[memberId];
  return { x: pl?.appliedX ?? 0, y: pl?.appliedY ?? 0, z: pl?.appliedZ ?? 0, rot: pl?.appliedRotation ?? 0 };
};

/** Inverse of an applied rigid offset: recover a point's base (un-offset) plan
 *  coordinate — `R⁻¹·(p − t)`. */
export const unapplyPoint = (off: { x: number; y: number; rot: number }, p: Vec2): Vec2 => {
  const rad = -(off.rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p[0] - off.x;
  const dy = p[1] - off.y;
  return [cos * dx - sin * dy, sin * dx + cos * dy];
};

/** An applied rigid offset on a base point: `R·p + t` (the inverse of
 *  {@link unapplyPoint}). */
export const applyPoint = (off: { x: number; y: number; rot: number }, p: Vec2): Vec2 => {
  const rad = (off.rot * Math.PI) / 180;
  return rigid(p, Math.cos(rad), Math.sin(rad), off.x, off.y);
};

/**
 * Member shapes (v81): write the `memberVertex` and `memberTilt` bindings of
 * one variable table onto its extrusion members. Values are in the member's
 * base frame; they are written through the offset applied so far, so the
 * reposition that follows carries them with the member exactly like its
 * edges. A corner is written into both edges that meet there; a tilt angle is
 * stored in radians on `Extrusion.tilt`.
 */
const applyMemberShapes = (m: SceneModel, table: Record<Id, Variable>): void => {
  type Shape = { corners: Map<number, [number | undefined, number | undefined]>; tilt: Partial<Record<'angle' | 'pivotX' | 'pivotY' | 'pivotZ', number>> };
  const shapes = new Map<Id, Shape>();
  const shapeOf = (id: Id): Shape => {
    let s = shapes.get(id);
    if (!s) shapes.set(id, (s = { corners: new Map(), tilt: {} }));
    return s;
  };
  for (const v of Object.values(table)) {
    for (const b of v.bindings) {
      if (b.target !== 'memberVertex' && b.target !== 'memberTilt') continue;
      if (!m.extrusions[b.memberId]) continue;
      const val = effectiveVariableValue(m, table, v.id);
      if (val === undefined || !Number.isFinite(val)) continue;
      const s = shapeOf(b.memberId);
      if (b.target === 'memberVertex') {
        const c = s.corners.get(b.index) ?? [undefined, undefined];
        c[b.coord] = val;
        s.corners.set(b.index, c);
      } else s.tilt[b.field] = val;
    }
  }
  for (const [memberId, s] of shapes) {
    const ex = m.extrusions[memberId];
    const off = appliedOffsetOf(m, memberId);
    const edgeIds = m.profiles[ex.outerProfileId]?.edgeIds ?? [];
    const n = edgeIds.length;
    for (const [index, [u, v]] of s.corners) {
      const e = m.edges[edgeIds[index]];
      const prev = m.edges[edgeIds[(index - 1 + n) % n]];
      if (!e || n < 3) continue;
      const base = unapplyPoint(off, e.start);
      const p = applyPoint(off, [u ?? base[0], v ?? base[1]]);
      // Write only if different (identity spine): a settled corner is left alone.
      if (!samePointExact(e.start, p)) e.start = [p[0], p[1]];
      if (prev && !samePointExact(prev.end, p)) prev.end = [p[0], p[1]];
    }
    if (ex.tilt) {
      const t = s.tilt;
      if (t.pivotX !== undefined || t.pivotY !== undefined) {
        const base = unapplyPoint(off, ex.tilt.pivot);
        const pivot = applyPoint(off, [t.pivotX ?? base[0], t.pivotY ?? base[1]]);
        if (!samePointExact(ex.tilt.pivot, pivot)) ex.tilt.pivot = pivot;
      }
      if (t.pivotZ !== undefined && !Object.is(ex.tilt.pivotZ, t.pivotZ)) ex.tilt.pivotZ = t.pivotZ;
      if (t.angle !== undefined) {
        const angle = (t.angle * Math.PI) / 180;
        if (!Object.is(ex.tilt.angle, angle)) ex.tilt.angle = angle;
      }
    }
  }
};

/**
 * Propagate object variables onto member state (v56), BEFORE the solver in
 * commit() so a driven value affects geometry the same pass:
 *  - `memberVariable {memberId, varId}` (aliasing, phase 3) copies the object
 *    variable's value into the member's OWN variable (one `Width` → four legs'
 *    `Radius`); skips calculated member variables (their formula owns the value);
 *  - `memberHeight {memberId}` writes the object variable's value onto an
 *    extrusion member's `height` (so an object `Depth` drives the top's height).
 * Mutates `m`.
 */
export const propagateMemberVariables = (m: SceneModel): SceneModel => {
  const apply = (table?: Record<Id, Variable>): void => {
    if (!table) return;
    for (const v of Object.values(table)) {
      for (const b of v.bindings) {
        if (b.target === 'memberVariable') {
          const rec = m.extrusions[b.memberId] ?? m.revolves[b.memberId];
          const mv = rec?.variables?.[b.varId];
          if (!mv || mv.expr) continue;
          const val = effectiveVariableValue(m, table, v.id);
          if (val !== undefined && Number.isFinite(val) && !Object.is(mv.value, val)) mv.value = val;
        } else if (b.target === 'memberHeight') {
          const ex = m.extrusions[b.memberId];
          if (!ex) continue;
          const val = effectiveVariableValue(m, table, v.id);
          if (val !== undefined && Number.isFinite(val) && !Object.is(ex.height, val)) ex.height = val;
        }
      }
    }
    applyMemberShapes(m, table);
  };
  apply(m.variables);
  for (const g of Object.values(m.groups)) apply(g.variables);
  return m;
};

/** The current effective offset a member sits at (for the placement UI's
 *  read-out — mirrors what `repositionMembers` resolves). */
export const memberOffsetValues = (
  m: SceneModel,
  memberId: Id,
): { x: number; y: number; z: number; rotation: number } => {
  const groupOf = new Map<Id, Id>();
  for (const g of Object.values(m.groups)) for (const id of defMemberIds(m, g)) groupOf.set(id, g.id);
  const table = tableForMember(m, memberId, groupOf);
  const pl = m.memberPlacements?.[memberId];
  return {
    x: axisValue(m, table, memberId, 'memberOffsetX', pl?.x),
    y: axisValue(m, table, memberId, 'memberOffsetY', pl?.y),
    z: axisValue(m, table, memberId, 'memberOffsetZ', pl?.z),
    rotation: axisValue(m, table, memberId, 'memberRotation', pl?.rotation),
  };
};

/** Upper bound on a member array's copies (a runaway formula stays drawable). */
export const MAX_MEMBER_ARRAY_COUNT = 500;

/**
 * A member array's resolved count, spacing and axis (v81): a bound
 * `memberArrayCount` / `memberArraySpacing` variable wins over the fixed
 * value; the count is `max(0, round(value))`, capped. Null when the member has
 * no array. `table` is the variable table that drives the member (its group's
 * for a placed object, the model's own in an editor).
 */
export const memberArrayValues = (
  m: SceneModel,
  memberId: Id,
  table: Record<Id, Variable> | undefined,
): { axis: 'x' | 'y' | 'z'; count: number; spacing: number } | null => {
  const arr = m.memberArrays?.[memberId];
  if (!arr) return null;
  const driven = (target: 'memberArrayCount' | 'memberArraySpacing', fixed: number): number => {
    const v = variableFor(table, target, memberId);
    if (v) {
      const val = effectiveVariableValue(m, table, v.id);
      if (val !== undefined && Number.isFinite(val)) return val;
    }
    return Number.isFinite(fixed) ? fixed : 0;
  };
  const count = Math.min(MAX_MEMBER_ARRAY_COUNT, Math.max(0, Math.round(driven('memberArrayCount', arr.count))));
  return { axis: arr.axis, count, spacing: driven('memberArraySpacing', arr.spacing) };
};

/**
 * The offsets of a member's array copies (v81), one `[dx, dy, dz]` per drawn
 * copy, copy 0 (the member itself) first at the origin. A member without an
 * array gives `[[0, 0, 0]]`; a count of 0 gives `[]` (nothing drawn). The X
 * and Y axes turn with the member's applied rotation, so a rotated member keeps
 * its copies in line with it; Z is always up. Offsets are in the member's
 * stored frame (def-local for a placed object): callers add them before the
 * instance transform.
 */
export const memberArrayOffsets = (
  m: SceneModel,
  memberId: Id,
  table: Record<Id, Variable> | undefined,
): [number, number, number][] => {
  const a = memberArrayValues(m, memberId, table);
  if (!a) return [[0, 0, 0]];
  const rad = (appliedOffsetOf(m, memberId).rot * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dir: [number, number, number] = a.axis === 'x' ? [c, s, 0] : a.axis === 'y' ? [-s, c, 0] : [0, 0, 1];
  const out: [number, number, number][] = [];
  for (let i = 0; i < a.count; i++) {
    const d = i * a.spacing;
    out.push([dir[0] * d, dir[1] * d, dir[2] * d]);
  }
  return out;
};

export type { MemberPlacement };
