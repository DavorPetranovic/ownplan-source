/**
 * Per-instance **Variables** (v46) — named scalars local to ONE placed solid,
 * the instance-scoped cousin of the model-wide {@link Parameter} table. A
 * variable lives on the revolve/extrusion it drives (`el.variables`) and is
 * applied when the body/footprint is derived, so 3D, plan footprint, and HLR
 * projection all agree; changing a value re-derives on the next mesh pass
 * (the parameter propagation pattern — no solver work).
 */
import { type Id, type Link, type FilletLink, type ReferencePlane, type SceneModel, type Variable, type VariableTarget } from './types';
import { type Vec2 } from './geometry/vec2';
import { parseExpr, evalExpr, exprRefs } from './expr';
import { extrusionOwningProfile, revolveOwningProfile } from './deps/lookups';
import { isSealedTable, isSealedVariableTable } from './deps/depsIndex';

/** Does one binding hit `target` (keyed targets must also match `key`)? */
export const bindingMatches = (
  b: VariableTarget,
  target: VariableTarget['target'],
  key?: number | Id,
): boolean => {
  if (b.target !== target) return false;
  if (b.target === 'sectionRadius' && b.sectionIndex !== key) return false;
  if (b.target === 'regionRadius' && b.regionId !== key) return false;
  if (b.target === 'linkDistance' && b.linkId !== key) return false;
  if (b.target === 'arcRadius' && b.edgeId !== key) return false;
  if (b.target === 'arcSweep' && b.edgeId !== key) return false;
  if (b.target === 'filletRadius' && b.filletId !== key) return false;
  // Object-editor member targets: offsets key by member id, the aliasing target
  // (`memberVariable`) by the member variable it drives.
  if (b.target === 'memberOffsetX' && b.memberId !== key) return false;
  if (b.target === 'memberOffsetY' && b.memberId !== key) return false;
  if (b.target === 'memberOffsetZ' && b.memberId !== key) return false;
  if (b.target === 'memberRotation' && b.memberId !== key) return false;
  if (b.target === 'memberHeight' && b.memberId !== key) return false;
  if (b.target === 'memberArrayCount' && b.memberId !== key) return false;
  if (b.target === 'memberArraySpacing' && b.memberId !== key) return false;
  if (b.target === 'memberVariable' && b.varId !== key) return false;
  if ((b.target === 'memberVertex' || b.target === 'memberTilt') && memberShapeKey(b) !== key) return false;
  if (b.target === 'planeOffset' && b.planeId !== key) return false;
  return true;
};

/** The slot key of a member shape binding (v81): `<member>:<index>:<coord>` for
 *  a profile corner, `<member>:<field>` for a tilt field. */
export const memberShapeKey = (
  b: Extract<VariableTarget, { target: 'memberVertex' | 'memberTilt' }>,
): string => (b.target === 'memberVertex' ? `${b.memberId}:${b.index}:${b.coord}` : `${b.memberId}:${b.field}`);

/**
 * The variable bound to `target` — keyed targets (`sectionRadius` by section
 * index, `regionRadius` by region id, `linkDistance` by link id) must also
 * match `key` — or undefined. A variable may carry several bindings (v48);
 * with several variables bound to one slot the first (insertion order) wins —
 * the panels prevent duplicates, but a hand-edited file can't break us.
 */
export const variableFor = (
  vars: Record<Id, Variable> | undefined,
  target: VariableTarget['target'],
  key?: number | Id,
): Variable | undefined => {
  if (!vars) return undefined;
  // Stage 17: a sealed table answers from an index built once per table object
  // (the member placement pass asked per member and axis, scanning the table:
  // 550 ms self in a 10x load and verify profile). A NaN key never matches
  // (`!==`), which a Map lookup would not reproduce: the scan.
  if ((isSealedVariableTable(vars) || isSealedTable(vars)) && !(typeof key === 'number' && Number.isNaN(key))) {
    const byTarget = variableIndexOf(vars).get(target);
    if (!byTarget) return undefined;
    return KEY_OF[target] ? byTarget.get(key) : byTarget.get(ANY);
  }
  return variableForScan(vars, target, key);
};

/** {@link variableFor} by a scan of the table (no index; the oracle and the path for an unsealed table). */
export const variableForScan = (
  vars: Record<Id, Variable>,
  target: VariableTarget['target'],
  key?: number | Id,
): Variable | undefined => {
  for (const v of Object.values(vars)) {
    if (v.bindings.some((b) => bindingMatches(b, target, key))) return v;
  }
  return undefined;
};

/** The field `bindingMatches` compares with the key, per keyed target (others match any key). */
const KEY_OF: Partial<Record<VariableTarget['target'], (b: VariableTarget) => unknown>> = {
  sectionRadius: (b) => (b as { sectionIndex?: unknown }).sectionIndex,
  regionRadius: (b) => (b as { regionId?: unknown }).regionId,
  linkDistance: (b) => (b as { linkId?: unknown }).linkId,
  arcRadius: (b) => (b as { edgeId?: unknown }).edgeId,
  arcSweep: (b) => (b as { edgeId?: unknown }).edgeId,
  filletRadius: (b) => (b as { filletId?: unknown }).filletId,
  memberOffsetX: (b) => (b as { memberId?: unknown }).memberId,
  memberOffsetY: (b) => (b as { memberId?: unknown }).memberId,
  memberOffsetZ: (b) => (b as { memberId?: unknown }).memberId,
  memberRotation: (b) => (b as { memberId?: unknown }).memberId,
  memberHeight: (b) => (b as { memberId?: unknown }).memberId,
  memberArrayCount: (b) => (b as { memberId?: unknown }).memberId,
  memberArraySpacing: (b) => (b as { memberId?: unknown }).memberId,
  memberVariable: (b) => (b as { varId?: unknown }).varId,
  memberVertex: (b) => memberShapeKey(b as Extract<VariableTarget, { target: 'memberVertex' }>),
  memberTilt: (b) => memberShapeKey(b as Extract<VariableTarget, { target: 'memberTilt' }>),
  planeOffset: (b) => (b as { planeId?: unknown }).planeId,
};
/** The slot of an unkeyed target in the index. */
const ANY = Symbol('any');

/** target -> key (or ANY) -> the first variable (table order) with a binding there. */
type VariableIndex = Map<string, Map<unknown, Variable>>;
const variableIndexes = new WeakMap<object, VariableIndex>();
const variableIndexOf = (vars: Record<Id, Variable>): VariableIndex => {
  let idx = variableIndexes.get(vars);
  if (idx) return idx;
  idx = new Map();
  for (const v of Object.values(vars)) {
    for (const b of v.bindings ?? []) {
      let byKey = idx.get(b.target);
      if (!byKey) idx.set(b.target, (byKey = new Map()));
      const keyOf = KEY_OF[b.target];
      const k = keyOf ? keyOf(b) : ANY;
      // A NaN in a binding never matches a key: leave it out.
      if (typeof k === 'number' && Number.isNaN(k)) continue;
      if (!byKey.has(k)) byKey.set(k, v);
    }
  }
  variableIndexes.set(vars, idx);
  return idx;
};

/** The record (revolve, extrusion, or placed-object group) a {@link LinkVariableRef}
 *  points at — each carries a `variables` table. A group owner (v56) lets an object
 *  variable drive an edge link inside a placed object, resolved live by the solver. */
export const variableOwnerRecord = (m: SceneModel, ownerId: Id) =>
  m.revolves[ownerId] ?? m.extrusions[ownerId] ?? m.groups[ownerId];

/** The variable table a back-ref lives in: a placed solid's, else the model's. */
export const variableTableFor = (
  m: SceneModel,
  ref: { ownerId?: Id },
): Record<Id, Variable> | undefined =>
  ref.ownerId ? variableOwnerRecord(m, ref.ownerId)?.variables : m.variables;

/**
 * Evaluate a variable's effective value inside its own `table` (v53): a
 * **calculated** variable (`expr` set) is its formula evaluated against sibling
 * variables + global parameters; a plain variable is its `value`. Cyclic,
 * dangling or non-finite formulas fall back to the raw `value`, so the model
 * never blanks. `visiting` breaks reference cycles.
 */
const evalVar = (m: SceneModel, table: Record<Id, Variable>, id: Id, visiting: Set<Id>): number => {
  const v = table[id];
  if (!v) return NaN;
  if (visiting.has(id)) return v.value; // cycle → break with the last computed value
  visiting.add(id);
  const ref = (r: Id): number | undefined => (table[r] ? evalVar(m, table, r, visiting) : m.parameters[r]?.value);
  const evalField = (src: string | undefined): number | undefined => {
    if (src === undefined) return undefined;
    const ast = parseExpr(src);
    if (!ast) return undefined;
    const n = evalExpr(ast, ref);
    return Number.isFinite(n) ? n : undefined;
  };
  const raw = v.expr ? evalField(v.expr) ?? v.value : v.value; // calculated (v53) or plain
  const lo = evalField(v.min); // limits (v54)
  const hi = evalField(v.max);
  visiting.delete(id);
  let out = raw;
  if (lo !== undefined) out = Math.max(out, lo);
  if (hi !== undefined) out = Math.min(out, hi);
  return out;
};

/**
 * A variable's effective value: its formula result (calculated var) or its raw
 * `value`. `table` is the Record it lives in (from {@link variableTableFor}).
 * The single place a variable's value is consumed — the solver helpers below
 * and the properties panel both call it, so geometry and UI agree.
 */
export const effectiveVariableValue = (
  m: SceneModel,
  table: Record<Id, Variable> | undefined,
  varId: Id,
): number | undefined => (table?.[varId] ? evalVar(m, table, varId, new Set()) : undefined);

/**
 * A variable's raw (pre-clamp) value vs its effective (clamped) value, and
 * whether a limit changed it (v54) — for the properties panel's clamped flag.
 * Sibling references resolve to their own effective (clamped) values.
 */
export const variableClamp = (
  m: SceneModel,
  table: Record<Id, Variable> | undefined,
  varId: Id,
): { raw: number; effective: number; clamped: boolean } | undefined => {
  const v = table?.[varId];
  if (!v) return undefined;
  const effective = evalVar(m, table!, varId, new Set());
  const ref = (r: Id): number | undefined =>
    table![r] ? effectiveVariableValue(m, table, r) : m.parameters[r]?.value;
  let raw = v.value;
  if (v.expr) {
    const ast = parseExpr(v.expr);
    const n = ast ? evalExpr(ast, ref) : NaN;
    if (Number.isFinite(n)) raw = n;
  }
  return { raw, effective, clamped: Math.abs(raw - effective) > 1e-9 };
};

/**
 * Would setting `varId`'s expression to `src` create a dependency cycle? True
 * when a sibling reference in `src` can reach `varId` again through the table's
 * existing formulas. Author-time guard (mirrors the link solver's cycle check).
 */
export const wouldVariableCycle = (table: Record<Id, Variable>, varId: Id, src: string): boolean => {
  // A variable depends on every sibling referenced by its expr, min or max.
  const depsOf = (v: Variable): Id[] =>
    [v.expr, v.min, v.max].flatMap((s) => (s ? exprRefs(s) : [])).filter((id) => table[id]);
  const seen = new Set<Id>();
  const stack = exprRefs(src).filter((id) => table[id]);
  while (stack.length) {
    const id = stack.pop()!;
    if (id === varId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const other = table[id];
    if (other) stack.push(...depsOf(other));
  }
  return false;
};

/**
 * The variable a {@link LinkVariableRef} points at: a placed solid's when
 * `ownerId` is set, else the model's own table (a revolve editor, v48).
 * Undefined when the reference dangles.
 */
export const linkVariableRecord = (
  m: SceneModel,
  ref: { ownerId?: Id; varId: Id },
): Variable | undefined =>
  (ref.ownerId ? variableOwnerRecord(m, ref.ownerId)?.variables : m.variables)?.[ref.varId];

/**
 * The variable ACTUALLY driving a link's distance: the ref's record, but only
 * when its bindings really include this link — a stale ref (e.g. a pre-fix
 * paste) resolves to undefined, matching {@link linkVariableValue}'s fallback,
 * so a label never shows a variable name over a fixed/parameter number.
 */
export const linkVariableDriver = (m: SceneModel, link: Link): Variable | undefined => {
  const ref = link.distanceVariable;
  if (!ref) return undefined;
  const v = variableTableFor(m, ref)?.[ref.varId];
  return v && v.bindings.some((b) => bindingMatches(b, 'linkDistance', link.id)) ? v : undefined;
};

/**
 * The value of the variable driving a link's distance (v47), or undefined
 * when the link has none / the reference dangles (deleted owner or variable —
 * the link then falls back to parameter/fixed, never blanks).
 */
export const linkVariableValue = (m: SceneModel, link: Link): number | undefined => {
  const ref = link.distanceVariable;
  if (!ref) return undefined;
  const table = variableTableFor(m, ref);
  const v = table?.[ref.varId];
  return v && v.bindings.some((b) => bindingMatches(b, 'linkDistance', link.id))
    ? effectiveVariableValue(m, table, ref.varId)
    : undefined;
};

/**
 * The value of the variable driving a fillet link's radius (v52), or undefined
 * when the fillet has none / the reference dangles — the fillet then falls back
 * to parameter/fixed. Mirrors {@link linkVariableValue}.
 */
export const filletVariableValue = (m: SceneModel, link: FilletLink): number | undefined => {
  const ref = link.radiusVariable;
  if (!ref) return undefined;
  const table = variableTableFor(m, ref);
  const v = table?.[ref.varId];
  return v && v.bindings.some((b) => bindingMatches(b, 'filletRadius', link.id))
    ? effectiveVariableValue(m, table, ref.varId)
    : undefined;
};

/**
 * The value of the variable driving a reference plane's offset (v57), or
 * undefined when the plane has none / the reference dangles — the plane then
 * falls back to parameter/fixed. Mirrors {@link linkVariableValue}.
 */
export const planeVariableValue = (m: SceneModel, plane: ReferencePlane): number | undefined => {
  const ref = plane.offsetVariable;
  if (!ref) return undefined;
  const table = variableTableFor(m, ref);
  const v = table?.[ref.varId];
  return v && v.bindings.some((b) => bindingMatches(b, 'planeOffset', plane.id))
    ? effectiveVariableValue(m, table, ref.varId)
    : undefined;
};

/**
 * A reference plane's resolved offset along its normal (mm): the bound object
 * variable wins, else a global parameter, else the fixed `offset`. The single
 * place a datum's position is read — display, projection, and any member pinned
 * to it all call it, so they agree.
 */
export const resolvedPlaneOffset = (m: SceneModel, plane: ReferencePlane): number => {
  const driven = planeVariableValue(m, plane);
  if (driven !== undefined && Number.isFinite(driven)) return driven;
  if (plane.offsetParameterId) {
    const p = m.parameters[plane.offsetParameterId];
    if (p && Number.isFinite(p.value)) return p.value;
  }
  return plane.offset;
};

/**
 * The solid owning the profile that contains `edgeId` — a revolve section's
 * profile or an extrusion's outer/hole profile. Null for loose edges (bind a
 * parameter instead; there is no instance to scope to).
 */
const ownerOfProfile = (
  m: SceneModel,
  pid: Id,
): { kind: 'revolve' | 'extrusion'; id: Id } | null => {
  const r = revolveOwningProfile(m, pid);
  if (r) return { kind: 'revolve', id: r.id };
  const ex = extrusionOwningProfile(m, pid);
  if (ex) return { kind: 'extrusion', id: ex.id };
  return null;
};

/**
 * The solid a fresh link-distance variable should live on: the owner of the
 * link's DEPENDENT edge (the one the solver moves). Null for loose edges.
 */
export const linkVariableOwner = (
  m: SceneModel,
  link: Link,
): { kind: 'revolve' | 'extrusion'; id: Id } | null => {
  const pid = m.edges[link.dependentEdgeId]?.profileId;
  return pid ? ownerOfProfile(m, pid) : null;
};

/**
 * The solid a fresh arc-radius/sweep variable should live on: the owner of the
 * profile that contains the arc edge. Null for loose edges.
 */
export const arcVariableOwner = (
  m: SceneModel,
  edgeId: Id,
): { kind: 'revolve' | 'extrusion'; id: Id } | null => {
  const pid = m.edges[edgeId]?.profileId;
  return pid ? ownerOfProfile(m, pid) : null;
};

/**
 * The solid a fresh fillet-radius variable should live on: the owner of the
 * profile that contains the fillet's arc edge. Null for loose edges.
 */
export const filletVariableOwner = (
  m: SceneModel,
  link: FilletLink,
): { kind: 'revolve' | 'extrusion'; id: Id } | null => {
  const pid = m.edges[link.arcEdgeId]?.profileId;
  return pid ? ownerOfProfile(m, pid) : null;
};

/**
 * The value of the variable driving an arc edge's radius or sweep, or undefined
 * when no variable binds to it (the edge then falls back to parameter/fixed).
 * Searches model-scoped + per-solid variable tables, mirroring the solver's
 * `applyArcParameters` lookup. `target` is `'arcRadius'` or `'arcSweep'`.
 */
export const arcVariableValue = (
  m: SceneModel,
  edgeId: Id,
  target: 'arcRadius' | 'arcSweep',
): number | undefined => {
  const tables: (Record<Id, Variable> | undefined)[] = [
    m.variables,
    ...Object.values(m.revolves).map((r) => r.variables),
    ...Object.values(m.extrusions).map((ex) => ex.variables),
  ];
  for (const table of tables) {
    if (!table) continue;
    for (const v of Object.values(table)) {
      if (v.bindings.some((b) => bindingMatches(b, target, edgeId)))
        return effectiveVariableValue(m, table, v.id);
    }
  }
  return undefined;
};

/** Where an arc edge's driving variable lives: its table and id. */
export interface ArcVariableBinding {
  table: Record<Id, Variable>;
  varId: Id;
}

/**
 * Every arc binding in the model, keyed by `${target}|${edgeId}`, built in one
 * pass. It walks the tables in the same order as `arcVariableValue` (model,
 * then revolves, then extrusions) and keeps the first variable per key, so a
 * lookup returns the same variable a scan would. The solver builds it once per
 * resolve instead of rescanning every table for every edge. Values are not
 * cached: read them with `effectiveVariableValue(m, table, varId)`.
 */
export const arcVariableIndex = (m: SceneModel): Map<string, ArcVariableBinding> => {
  const index = new Map<string, ArcVariableBinding>();
  const tables: (Record<Id, Variable> | undefined)[] = [
    m.variables,
    ...Object.values(m.revolves).map((r) => r.variables),
    ...Object.values(m.extrusions).map((ex) => ex.variables),
  ];
  for (const table of tables) {
    if (!table) continue;
    for (const v of Object.values(table)) {
      for (const b of v.bindings) {
        if (b.target !== 'arcRadius' && b.target !== 'arcSweep') continue;
        const key = `${b.target}|${b.edgeId}`;
        if (!index.has(key)) index.set(key, { table, varId: v.id });
      }
    }
  }
  return index;
};

/**
 * A ring's widest reach from the revolve axis (max |perpendicular component|),
 * in mm — what a fresh `sectionRadius` variable seeds with so adding one
 * doesn't move the geometry.
 */
export const ringMaxRadius = (ring: Vec2[], axisOrigin: Vec2, axisDir: Vec2): number => {
  const len = Math.hypot(axisDir[0], axisDir[1]);
  if (len === 0) return 0;
  const nx = axisDir[1] / len;
  const ny = -axisDir[0] / len;
  let maxR = 0;
  for (const p of ring) {
    maxR = Math.max(maxR, Math.abs((p[0] - axisOrigin[0]) * nx + (p[1] - axisOrigin[1]) * ny));
  }
  return maxR;
};

/**
 * Scale a profile ring **radially about the revolve axis** so its widest point
 * sits at `radius` mm: each vertex's perpendicular-to-axis component is scaled
 * by `radius / max|r|`, its along-axis component kept — heights don't move,
 * only how far the section reaches from the axis. Returns the ring unchanged
 * when it's degenerate (all on the axis) or `radius` isn't a positive size.
 */
export const ringAtRadius = (
  ring: Vec2[],
  axisOrigin: Vec2,
  axisDir: Vec2,
  radius: number,
): Vec2[] => {
  if (!Number.isFinite(radius) || radius <= 0) return ring;
  const len = Math.hypot(axisDir[0], axisDir[1]);
  if (len === 0) return ring;
  const ax = axisDir[0] / len;
  const ay = axisDir[1] / len;
  // Right-hand normal of the axis — the radial direction (matches revolveUprightOutline).
  const nx = ay;
  const ny = -ax;
  let maxR = 0;
  for (const p of ring) {
    const dx = p[0] - axisOrigin[0];
    const dy = p[1] - axisOrigin[1];
    maxR = Math.max(maxR, Math.abs(dx * nx + dy * ny));
  }
  if (maxR < 1e-9) return ring;
  const f = radius / maxR;
  return ring.map(([x, y]): Vec2 => {
    const dx = x - axisOrigin[0];
    const dy = y - axisOrigin[1];
    const r = dx * nx + dy * ny;
    const h = dx * ax + dy * ay;
    return [axisOrigin[0] + nx * r * f + ax * h, axisOrigin[1] + ny * r * f + ay * h];
  });
};
