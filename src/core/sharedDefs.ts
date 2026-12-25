/**
 * Shared object definitions with per-instance values (incremental scale stage
 * 13, design section 3 degrade ladder step 4, decision 2).
 *
 * Instances of one component definition share its member geometry. When two
 * instances drive that geometry with different variable values (a Width of
 * 600 on one and 900 on the other), the members can only sit one way: up to
 * now the last instance in the groups table silently won
 * (objectMembers.ts `positionedMembers`).
 *
 * - {@link sharedDefConflicts} reports every shared definition whose instances
 *   drive its members with different values (shown as a warning);
 * - {@link uniqueIfDiverged} gives an instance its own definition when an edit
 *   leaves its values different from a sibling's (copy on write of the def),
 *   so each instance keeps its own geometry. Instances with equal values stay
 *   shared (and can be instanced in 3D).
 *
 * React-free.
 */
import type { Group, Id, SceneModel, Variable, VariableTarget } from './types';
import { effectiveVariableValue } from './variables';
import { makeUnique, type UniqueMaps } from './group';
import { cloneData } from './cloneData';
import { isSealedTable } from './deps/depsIndex';

/** Binding targets that drive a definition's member geometry. */
const MEMBER_TARGETS = new Set<VariableTarget['target']>([
  'memberOffsetX',
  'memberOffsetY',
  'memberOffsetZ',
  'memberRotation',
  'memberHeight',
  'memberVariable',
  'memberArrayCount',
  'memberArraySpacing',
  'memberVertex',
  'memberTilt',
  'linkDistance',
  'arcRadius',
  'arcSweep',
  'filletRadius',
]);

const bindingKey = (b: VariableTarget): string => {
  const r = b as Record<string, unknown>;
  return [b.target, r.memberId, r.varId, r.index, r.coord, r.field, r.linkId, r.edgeId, r.filletId].map((x) => (x === undefined ? '' : String(x))).join('|');
};

/** What an instance drives its definition's geometry with: binding key -> value. */
export const instanceSignature = (m: SceneModel, g: Group): Map<string, number> => {
  const out = new Map<string, number>();
  const table = g.variables;
  if (!table) return out;
  for (const v of Object.values(table) as Variable[]) {
    let val: number | undefined;
    for (const b of v.bindings) {
      if (!MEMBER_TARGETS.has(b.target)) continue;
      val ??= effectiveVariableValue(m, table, v.id);
      if (val !== undefined && Number.isFinite(val)) out.set(bindingKey(b), val);
    }
  }
  return out;
};

const sameSignature = (a: Map<string, number>, b: Map<string, number>): boolean => {
  for (const [k, v] of a) if (b.has(k) && !Object.is(b.get(k), v)) return false;
  return true;
};

/** One shared definition whose instances disagree. */
export interface SharedDefConflict {
  defId: Id;
  /** Every instance of the definition, in table order. */
  groupIds: Id[];
}

/**
 * Stage 17: an instance's signature is a function of its record and the
 * parameters table only (effectiveVariableValue reads nothing else), so on
 * sealed tables (published by the store, never written again) it is kept per
 * record and parameters table, and the whole answer per groups and parameters
 * table. A commit that leaves both tables alone (an edge or wall move) reuses
 * the last answer; one that replaces a few groups recomputes their signatures.
 */
const sigCache = new WeakMap<Group, { params: object; sig: Map<string, number> }>();
let lastConflicts: { groups: object; params: object; out: SharedDefConflict[] } | null = null;
const copyConflicts = (c: SharedDefConflict[]): SharedDefConflict[] => c.map((x) => ({ defId: x.defId, groupIds: [...x.groupIds] }));

/** Every shared definition whose instances drive its members with different values. */
export const sharedDefConflicts = (m: SceneModel): SharedDefConflict[] => {
  const sealed = isSealedTable(m.groups) && isSealedTable(m.parameters);
  if (sealed && lastConflicts && lastConflicts.groups === m.groups && lastConflicts.params === m.parameters) return copyConflicts(lastConflicts.out);
  const signature = (g: Group): Map<string, number> => {
    if (!sealed) return instanceSignature(m, g);
    const hit = sigCache.get(g);
    if (hit && hit.params === m.parameters) return hit.sig;
    const sig = instanceSignature(m, g);
    sigCache.set(g, { params: m.parameters, sig });
    return sig;
  };
  const out = sharedDefConflictsWith(m, signature);
  if (sealed) lastConflicts = { groups: m.groups, params: m.parameters, out: copyConflicts(out) };
  return out;
};

/** {@link sharedDefConflicts} without the stage 17 caches (the oracle). */
export const sharedDefConflictsFull = (m: SceneModel): SharedDefConflict[] => sharedDefConflictsWith(m, (g) => instanceSignature(m, g));

const sharedDefConflictsWith = (m: SceneModel, signature: (g: Group) => Map<string, number>): SharedDefConflict[] => {
  const byDef = new Map<Id, Group[]>();
  for (const g of Object.values(m.groups)) {
    const list = byDef.get(g.defId);
    if (list) list.push(g);
    else byDef.set(g.defId, [g]);
  }
  const out: SharedDefConflict[] = [];
  for (const [defId, groups] of byDef) {
    if (groups.length < 2) continue;
    // A conflict is one binding driven with two different values by any two instances that
    // bind it; an instance that leaves it unbound agrees with every value (order-independent).
    const seen = new Map<string, number>();
    let conflict = false;
    for (const g of groups) {
      for (const [k, v] of signature(g)) {
        if (!seen.has(k)) seen.set(k, v);
        else if (!Object.is(seen.get(k), v)) conflict = true;
      }
      if (conflict) break;
    }
    if (conflict) out.push({ defId, groupIds: groups.map((g) => g.id) });
  }
  return out;
};

/** {@link sharedDefConflicts} as the store's warning field holds it: null when there are none. */
export const sharedDefWarningsOf = (m: SceneModel): SharedDefConflict[] | null => {
  const d = sharedDefConflicts(m);
  return d.length ? d : null;
};

/**
 * Copy on write of a shared definition: when `groupId` shares its definition
 * and drives it with values a sibling does not, it gets its own definition
 * (makeUnique) with its bindings, member placements and member arrays carried
 * over to the copies. Returns true when it did. Mutates `m`.
 */
export const uniqueIfDiverged = (m: SceneModel, groupId: Id): boolean => {
  const g = m.groups[groupId];
  if (!g) return false;
  const siblings = Object.values(m.groups).filter((x) => x.defId === g.defId && x.id !== groupId);
  if (!siblings.length) return false;
  const mine = instanceSignature(m, g);
  if (siblings.every((x) => sameSignature(mine, instanceSignature(m, x)))) return false;
  const maps: UniqueMaps = { edges: new Map(), members: new Map(), links: new Map() };
  if (!makeUnique(m, groupId, maps)) return false;
  // The instance's own bindings now point at its own copies.
  for (const v of Object.values(m.groups[groupId].variables ?? {}) as Variable[]) {
    v.bindings = v.bindings.map((b) => {
      const r = b as Record<string, unknown>;
      const next = { ...b } as Record<string, unknown>;
      if (typeof r.memberId === 'string' && maps.members.has(r.memberId)) next.memberId = maps.members.get(r.memberId);
      if (typeof r.edgeId === 'string' && maps.edges.has(r.edgeId)) next.edgeId = maps.edges.get(r.edgeId);
      if (typeof r.linkId === 'string' && maps.links.has(r.linkId)) next.linkId = maps.links.get(r.linkId);
      return next as unknown as VariableTarget;
    });
    // The copied links follow this instance's variable.
    for (const b of v.bindings) if (b.target === 'linkDistance' && m.links[b.linkId] && [...maps.links.values()].includes(b.linkId)) m.links[b.linkId].distanceVariable = { ownerId: groupId, varId: v.id };
  }
  // The originals stay with the siblings. A link or fillet whose back-ref named the departing
  // instance would now resolve to nothing (its bindings name the copies) and fall back to its
  // stored distance: hand the back-ref to the first sibling that binds it, same variable first.
  const repoint = (ref: { ownerId?: Id; varId: Id } | undefined, target: 'linkDistance' | 'filletRadius', id: Id): { ownerId: Id; varId: Id } | undefined => {
    if (!ref || ref.ownerId !== groupId) return undefined;
    const binds = (v: Variable | undefined): boolean => !!v?.bindings.some((b) => b.target === target && (target === 'linkDistance' ? (b as { linkId: Id }).linkId : (b as { filletId: Id }).filletId) === id);
    for (const s of siblings) if (binds(s.variables?.[ref.varId])) return { ownerId: s.id, varId: ref.varId };
    for (const s of siblings) for (const v of Object.values(s.variables ?? {}) as Variable[]) if (binds(v)) return { ownerId: s.id, varId: v.id };
    return undefined;
  };
  for (const orig of maps.links.keys()) {
    const link = m.links[orig];
    const next = link && repoint(link.distanceVariable, 'linkDistance', orig);
    if (next) link.distanceVariable = next;
  }
  for (const f of Object.values(m.filletLinks ?? {})) {
    const next = repoint(f.radiusVariable, 'filletRadius', f.id);
    if (next) f.radiusVariable = next;
  }
  // Member placements and arrays carry over, so the copies keep the offsets already applied to their geometry.
  for (const [from, to] of maps.members) {
    const pl = m.memberPlacements?.[from];
    if (pl) (m.memberPlacements ??= {})[to] = { ...cloneData(pl), memberId: to };
    const arr = m.memberArrays?.[from];
    if (arr) (m.memberArrays ??= {})[to] = cloneData(arr);
  }
  return true;
};
