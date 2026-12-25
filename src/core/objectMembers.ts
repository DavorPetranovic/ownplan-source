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
import type { Group, Id, SceneModel, Variable, MemberPlacement } from './types';
import type { Vec2 } from './geometry/vec2';
import { effectiveVariableValue, variableFor } from './variables';
import { defMemberIds } from './group';
import { revolveEdgeIds } from './model';
import { inPlaceWriter, type Writes } from './modelWriter';
import { PositionQueue, RecordingWrites, UnitMemo, depNow, diffIds, memoIndexOff, memoIndexVerifyOn, type Dep } from './passMemo';
import { isSealedTable } from './deps/depsIndex';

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
  w: Writes,
  memberId: Id,
  target: { x: number; y: number; z: number; rot: number },
  applied: { x: number; y: number; z: number; rot: number },
): void => {
  const m = w.model;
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
      const e = w.edit('edges', eid);
      if (!e) continue;
      e.start = rigid(e.start, cos, sin, tx, ty);
      e.end = rigid(e.end, cos, sin, tx, ty);
    }
  };

  if (m.extrusions[memberId]) {
    const ex = w.edit('extrusions', memberId)!;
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
  if (m.revolves[memberId]) {
    moveEdges(revolveEdgeIds(m, memberId));
    const rev = w.edit('revolves', memberId)!;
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
  repositionMembersW(inPlaceWriter(m));
  return m;
};

/** Member id -> owning group id (a placed object; the last group in table order wins, see decision 2), and every positioned member in the pass's order. */
const positionedMembers = (m: SceneModel): { groupOf: Map<Id, Id>; memberIds: Set<Id> } => {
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
  return { groupOf, memberIds };
};

/**
 * {@link positionedMembers}, reused while the four tables it reads (groups,
 * component defs, member placements, the model's variables) are the same
 * sealed objects: published tables are never written, so the census holds.
 */
let censusCache: { groups: object; defs: object; placements: object | undefined; variables: object | undefined; census: ReturnType<typeof positionedMembers> } | null = null;
const positionedMembersCached = (m: SceneModel): ReturnType<typeof positionedMembers> => {
  const c = censusCache;
  if (c && c.groups === m.groups && c.defs === m.componentDefs && c.placements === m.memberPlacements && c.variables === m.variables) return c.census;
  const sealed = (t: unknown) => t === undefined || isSealedTable(t);
  const keep = (census: ReturnType<typeof positionedMembers>) => {
    if (isSealedTable(m.groups) && isSealedTable(m.componentDefs) && sealed(m.memberPlacements) && sealed(m.variables))
      censusCache = { groups: m.groups, defs: m.componentDefs, placements: m.memberPlacements, variables: m.variables, census };
    return census;
  };
  if (c && censusHolds(c, m)) {
    if (memoIndexVerifyOn()) {
      // The oracle (on under vitest): the census built again is the same, order included.
      const fresh = positionedMembers(m);
      const a = JSON.stringify([[...fresh.groupOf], [...fresh.memberIds]]);
      const b = JSON.stringify([[...c.census.groupOf], [...c.census.memberIds]]);
      if (a !== b) throw new Error('repositionMembers: a reused census differs from a fresh one');
    }
    return keep(c.census);
  }
  return keep(positionedMembers(m));
};

/** The member ids a variable table's offset bindings name, in order (what the census reads of it). */
const offsetMembersOf = (vt: Record<Id, Variable> | undefined): string => {
  if (!vt) return '';
  let s = '';
  for (const v of Object.values(vt)) for (const b of v.bindings) if ((OFFSET_TARGETS as readonly string[]).includes(b.target) && 'memberId' in b) s += `${b.memberId}|`;
  return s;
};

const sameKeyOrder = (a: object, b: object): boolean => {
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return false;
  return true;
};

/**
 * Stage 17: whether the cached census still holds for `m` although its groups
 * or placements table is another object (a wall move re-seats hosted objects,
 * a reposition writes `applied*`): the census reads the groups' order, defs
 * and offset bindings, and the placements' keys, so it holds when those are
 * the same. Otherwise {@link positionedMembers} runs again.
 */
const censusHolds = (c: NonNullable<typeof censusCache>, m: SceneModel): boolean => {
  if (c.defs !== m.componentDefs || c.variables !== m.variables) return false;
  if (c.groups !== m.groups) {
    if (!sameKeyOrder(c.groups, m.groups)) return false;
    const was = c.groups as Record<Id, Group>;
    for (const id of diffIds(was, m.groups)) {
      const a = was[id];
      const b = m.groups[id];
      if (!a || !b || a.defId !== b.defId || offsetMembersOf(a.variables) !== offsetMembersOf(b.variables)) return false;
    }
  }
  if (c.placements !== m.memberPlacements) {
    if (!c.placements || !m.memberPlacements || !sameKeyOrder(c.placements, m.memberPlacements)) return false;
  }
  return true;
};

/** Reconcile one member (the body of the reposition loop). Reads through `w.model`. */
const repositionOne = (w: Writes, memberId: Id, groupOf: Map<Id, Id>): void => {
  const m = w.model;
  if (!m.extrusions[memberId] && !m.revolves[memberId] && !m.filledRegions[memberId]) return;
  const table = tableForMember(m, memberId, groupOf);
  // Lazily create the placement record that holds the `applied*` bookkeeping.
  if (!m.memberPlacements?.[memberId]) w.put('memberPlacements', memberId, { memberId });
  const pl = m.memberPlacements![memberId];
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
    return; // already in place
  }
  applyMemberDelta(w, memberId, target, applied);
  const plw = w.edit('memberPlacements', memberId)!;
  plw.appliedX = target.x;
  plw.appliedY = target.y;
  plw.appliedZ = target.z;
  plw.appliedRotation = target.rot;
};

/** The memo of the scoped reposition (stage 13): one unit per member and owning group. */
const repositionMemo = new UnitMemo<string>('repositionMembers');

type Census = ReturnType<typeof positionedMembers>;
/** The census of the last scoped walk (stage 17: a census change names its new and re-owned members). */
let lastCensus: Census | null = null;
/** Each census's members in the pass's order, and each member's position. */
const censusOrders = new WeakMap<Census, { ids: Id[]; at: Map<Id, number> }>();
const censusOrder = (c: Census): { ids: Id[]; at: Map<Id, number> } => {
  let o = censusOrders.get(c);
  if (!o) {
    const ids = [...c.memberIds];
    const at = new Map<Id, number>();
    ids.forEach((id, i) => at.set(id, i));
    censusOrders.set(c, (o = { ids, at }));
  }
  return o;
};

/** Run or skip one member of the scoped walk (the stage 13 body); true when it wrote. */
const repositionUnit = (w: Writes, rw: RecordingWrites, memberId: Id, groupOf: Map<Id, Id>): boolean => {
  const memo = repositionMemo;
  const gid = groupOf.get(memberId);
  // The owning group is part of the entry: a member whose owner changed runs again.
  if (memo.isClean(w, memberId, gid)) {
    memo.skipped();
    return false;
  }
  memo.ran();
  rw.reset();
  repositionOne(rw, memberId, groupOf);
  if (rw.writes > 0) {
    memo.forget(memberId);
    return true;
  }
  const now = w.model;
  const deps: Dep[] = [
    ['memberPlacements', memberId, depNow(now, 'memberPlacements', memberId)],
    gid === undefined ? [null, 'variables', now.variables] : ['groups', gid, depNow(now, 'groups', gid)],
    ['extrusions', memberId, depNow(now, 'extrusions', memberId)],
    ['revolves', memberId, depNow(now, 'revolves', memberId)],
    ['filledRegions', memberId, depNow(now, 'filledRegions', memberId)],
  ];
  memo.recordClean(w, memberId, deps, rw.paramReads(), gid);
  return false;
};

/**
 * {@link repositionMembers} through a writer (the commit's pass, incremental
 * scale stage 4). With `scoped` (the store's commits, stage 13) a member is
 * skipped when it was already in place on exactly the placement record,
 * owning record, member record and parameter values it reads now
 * (passMemo.ts). Members are independent (each writes only its own geometry
 * and placement record) and the loop keeps the full pass's order, so a new
 * placement record lands at the same table position.
 *
 * Stage 17: the scoped walk visits only the members the memo's change index
 * names (`UnitMemo.dirtySince`), plus the members a census change added or
 * moved to another owner, in the pass's order; a member whose run wrote a
 * record another member read queues that member when it comes later. Without
 * a snapshot (first walk, a cleared memo, an in-place writer) it walks every
 * member as before.
 */
export const repositionMembersW = (w: Writes, opts: { scoped?: boolean } = {}): void => {
  const m = w.model;
  const census = opts.scoped ? positionedMembersCached(m) : positionedMembers(m);
  const { groupOf, memberIds } = census;
  const memo = repositionMemo;
  // Before the early return: a model with no members must not keep the
  // previous model's records alive (stage 13 review).
  if (opts.scoped && memo.size > 0 && (memberIds.size === 0 || memo.size > 2 * memberIds.size + 64)) memo.clear();
  if (memberIds.size === 0) return;
  if (!opts.scoped) {
    for (const memberId of memberIds) repositionOne(w, memberId, groupOf);
    return;
  }
  memo.fullRun();
  const rw = new RecordingWrites(w);
  const prev = lastCensus;
  lastCensus = census;
  const dirty = memoIndexOff() || !prev ? null : memo.dirtySince(w);
  if (!dirty) {
    memo.beginFullWalk();
    for (const memberId of memberIds) repositionUnit(w, rw, memberId, groupOf);
    memo.snapshot(w);
    return;
  }
  memo.indexed();
  if (prev !== census) {
    for (const id of memberIds) if (!prev!.memberIds.has(id) || prev!.groupOf.get(id) !== groupOf.get(id)) dirty.add(id);
  }
  const order = censusOrder(census);
  if (memoIndexVerifyOn()) {
    for (const id of order.ids) {
      if (!dirty.has(id) && !memo.isClean(w, id, groupOf.get(id)))
        throw new Error(`repositionMembers change index missed member ${id}`);
    }
  }
  const q = new PositionQueue();
  for (const id of dirty) {
    const i = order.at.get(id);
    if (i !== undefined) q.push(i);
  }
  let visited = 0;
  for (let i = q.pop(); i !== undefined; i = q.pop()) {
    visited++;
    const memberId = order.ids[i];
    if (!repositionUnit(w, rw, memberId, groupOf)) continue;
    // A later member that read what this one wrote runs too (the full walk's isClean would see it owned).
    for (const [t, id] of rw.wrote) {
      const readers = memo.unitsReading(t, id);
      if (!readers) continue;
      for (const u of readers) {
        const j = order.at.get(u);
        if (j !== undefined && j > i) q.push(j);
      }
    }
  }
  memo.skipped(order.ids.length - visited);
  memo.snapshot(w);
};

/** Drop the scoped member passes' memos (tests). */
export const resetMemberPassMemos = (): void => {
  repositionMemo.clear();
  lastCensus = null;
  propagateMemo.clear();
};

/** The scoped member passes' memo sizes (tests). */
export const memberPassMemoSizes = (): { reposition: number; propagate: number } => ({
  reposition: repositionMemo.size,
  propagate: propagateMemo.size,
});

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
const applyMemberShapes = (w: Writes, table: Record<Id, Variable>): void => {
  const m = w.model;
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
      if (!samePointExact(e.start, p)) w.edit('edges', e.id)!.start = [p[0], p[1]];
      if (prev && !samePointExact(prev.end, p)) w.edit('edges', prev.id)!.end = [p[0], p[1]];
    }
    if (ex.tilt) {
      const t = s.tilt;
      const tilt = () => w.edit('extrusions', memberId)!.tilt!;
      if (t.pivotX !== undefined || t.pivotY !== undefined) {
        const cur = m.extrusions[memberId].tilt!;
        const base = unapplyPoint(off, cur.pivot);
        const pivot = applyPoint(off, [t.pivotX ?? base[0], t.pivotY ?? base[1]]);
        if (!samePointExact(cur.pivot, pivot)) tilt().pivot = pivot;
      }
      if (t.pivotZ !== undefined && !Object.is(m.extrusions[memberId].tilt!.pivotZ, t.pivotZ)) tilt().pivotZ = t.pivotZ;
      if (t.angle !== undefined) {
        const angle = (t.angle * Math.PI) / 180;
        if (!Object.is(m.extrusions[memberId].tilt!.angle, angle)) tilt().angle = angle;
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
  propagateMemberVariablesW(inPlaceWriter(m));
  return m;
};

/** Propagate one variable table onto its members (the body of the propagation pass). */
const propagateTable = (w: Writes, table: Record<Id, Variable> | undefined): void => {
  if (!table) return;
  const m = w.model;
  for (const v of Object.values(table)) {
    for (const b of v.bindings) {
      if (b.target === 'memberVariable') {
        const kind = m.extrusions[b.memberId] ? 'extrusions' : 'revolves';
        const rec = m.extrusions[b.memberId] ?? m.revolves[b.memberId];
        const mv = rec?.variables?.[b.varId];
        if (!mv || mv.expr) continue;
        const val = effectiveVariableValue(m, table, v.id);
        if (val !== undefined && Number.isFinite(val) && !Object.is(mv.value, val)) w.edit(kind, b.memberId)!.variables![b.varId].value = val;
      } else if (b.target === 'memberHeight') {
        const ex = m.extrusions[b.memberId];
        if (!ex) continue;
        const val = effectiveVariableValue(m, table, v.id);
        if (val !== undefined && Number.isFinite(val) && !Object.is(ex.height, val)) w.edit('extrusions', b.memberId)!.height = val;
      }
    }
  }
  applyMemberShapes(w, table);
};

/**
 * What propagating one table reads besides the table and the parameters: the
 * member records its bindings name, and for a member shape the member's
 * placement, outer profile and that profile's edges.
 */
const propagateDeps = (m: SceneModel, table: Record<Id, Variable>, out: Dep[]): void => {
  for (const v of Object.values(table)) {
    for (const b of v.bindings) {
      if (b.target === 'memberVariable') {
        out.push(['extrusions', b.memberId, depNow(m, 'extrusions', b.memberId)], ['revolves', b.memberId, depNow(m, 'revolves', b.memberId)]);
      } else if (b.target === 'memberHeight') {
        out.push(['extrusions', b.memberId, depNow(m, 'extrusions', b.memberId)]);
      } else if (b.target === 'memberVertex' || b.target === 'memberTilt') {
        const ex = m.extrusions[b.memberId];
        out.push(['extrusions', b.memberId, ex], ['memberPlacements', b.memberId, depNow(m, 'memberPlacements', b.memberId)]);
        if (!ex) continue;
        const pr = m.profiles[ex.outerProfileId];
        out.push(['profiles', ex.outerProfileId, pr]);
        for (const eid of pr?.edgeIds ?? []) out.push(['edges', eid, depNow(m, 'edges', eid)]);
      }
    }
  }
};

/** The memo of the scoped propagation (stage 13): one unit per variable table ('' = the model's own, else the group id). */
const propagateMemo = new UnitMemo<string>('memberVariables', ['groups']);

/** Each groups table's unit order ('' first, then the group ids), and each unit's position. */
const groupOrders = new WeakMap<object, { ids: string[]; at: Map<string, number> }>();
const groupOrder = (groups: Record<Id, unknown>): { ids: string[]; at: Map<string, number> } => {
  let o = groupOrders.get(groups);
  if (!o) {
    const ids = ['', ...Object.keys(groups)];
    const at = new Map<string, number>();
    ids.forEach((id, i) => at.set(id, i));
    o = { ids, at };
    if (isSealedTable(groups)) groupOrders.set(groups, o);
  }
  return o;
};

/**
 * {@link propagateMemberVariables} through a writer (the commit's pass,
 * incremental scale stage 4). With `scoped` (the store's commits, stage 13) a
 * table is skipped when its last run wrote nothing on exactly the owner
 * record, member records and parameter values it reads now (passMemo.ts).
 * Tables run in the full pass's order, and a table that a skipped table's
 * dependencies saw written earlier in this pass is no longer the same object,
 * so it runs: the result is the full pass's.
 *
 * Stage 17: the scoped walk visits only the tables the memo's change index
 * names (a new group's table by its own id), in the pass's order; a table
 * whose run wrote a record a later table read queues that table. Without a
 * snapshot it walks every table as before.
 */
export const propagateMemberVariablesW = (w: Writes, opts: { scoped?: boolean } = {}): void => {
  const m = w.model;
  if (!opts.scoped) {
    propagateTable(w, m.variables);
    for (const g of Object.values(m.groups)) propagateTable(w, g.variables);
    return;
  }
  const memo = propagateMemo;
  memo.fullRun();
  const ids = Object.keys(m.groups);
  if (memo.size > 2 * ids.length + 64) memo.clear();
  const rw = new RecordingWrites(w);
  // Run or skip one table; true when it wrote.
  const unit = (key: string, ownerDep: Dep, table: Record<Id, Variable> | undefined): boolean => {
    if (!table) return false;
    if (memo.isClean(w, key)) {
      memo.skipped();
      return false;
    }
    memo.ran();
    rw.reset();
    propagateTable(rw, table);
    if (rw.writes > 0) {
      memo.forget(key);
      return true;
    }
    const deps: Dep[] = [ownerDep];
    propagateDeps(w.model, table, deps);
    memo.recordClean(w, key, deps, rw.paramReads());
    return false;
  };
  // The loop walks the groups as they were when the pass started (as the full pass does).
  const groups = m.groups;
  const run = (key: string): boolean =>
    key === '' ? unit('', [null, 'variables', m.variables], m.variables) : unit(key, ['groups', key, w.model.groups[key]], groups[key]?.variables);
  const dirty = memoIndexOff() ? null : memo.dirtySince(w, (table, id) => (table === 'groups' ? id : undefined), ['groups']);
  if (!dirty) {
    memo.beginFullWalk();
    run('');
    for (const id of ids) run(id);
    memo.snapshot(w);
    return;
  }
  memo.indexed();
  // The model's own table is one unit; it may have come into being since the last walk (no entry reads it yet).
  dirty.add('');
  const order = groupOrder(groups);
  if (memoIndexVerifyOn()) {
    for (const key of order.ids) {
      const table = key === '' ? m.variables : groups[key]?.variables;
      if (table && !dirty.has(key) && !memo.isClean(w, key)) throw new Error(`memberVariables change index missed table "${key}"`);
    }
  }
  const q = new PositionQueue();
  for (const key of dirty) {
    const i = order.at.get(key);
    if (i !== undefined) q.push(i);
  }
  let visited = 0;
  for (let i = q.pop(); i !== undefined; i = q.pop()) {
    visited++;
    if (!run(order.ids[i])) continue;
    for (const [t, id] of rw.wrote) {
      const readers = memo.unitsReading(t, id);
      if (!readers) continue;
      for (const u of readers) {
        const j = order.at.get(u);
        if (j !== undefined && j > i) q.push(j);
      }
    }
  }
  memo.skipped(order.ids.length - visited);
  memo.snapshot(w);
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
