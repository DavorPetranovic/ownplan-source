/**
 * Extrusion plan region, the first 2D derived consumer (incremental scale,
 * stage 8): `extrusionRegion(m, ex)` (the outline minus its holes and its
 * stairwells, at the extrusion's own height) per extrusion, cached in a
 * {@link DerivedTable}. Faces2D and the plan fills (collectFillRegions) read
 * it; on an edit only the extrusions the step dirtied are signature-checked.
 *
 * Inputs (checked by the read recorder in tests/derived2d.test.ts):
 * - the extrusion record (outline and hole profile ids, height, level,
 *   stairwell flag, tilt and taper);
 * - its profiles and their edges, in order (profileRing);
 * - its stairwell rings (stairs, levels, group membership), compared by value.
 *
 * What a step dirties: the extrusions it changed; the owners of the profiles
 * it changed and of the profiles listing the edges it changed (deps index);
 * the members of every group whose definition it added, removed or swapped
 * and of every definition it changed (group members get no stairwell); and
 * every extrusion when it touched stairs or levels.
 */
import type { Id, SceneModel } from '../types';
import type { MultiPoly } from '../geometry/polyTypes';
import { relationIds } from '../deps/depsIndex';
import { EXTRUSIONS_BY_PROFILE, PROFILES_BY_EDGE } from '../deps/relations';
import { extrusionRegionWith, stairwellRings } from '../slabs';
import type { ModelStep } from '../deps/modelSteps';
import { changedIn, DerivedTable, touchesAny, type Dirty } from './derivedTable';
import { registerShadow } from './shadow';
import { sameValue } from '../sameValue';

/** The records profileRing reads for one profile: the profile, then each edge in order. */
const pushProfile = (m: SceneModel, profileId: Id, out: unknown[]): void => {
  const p = m.profiles[profileId];
  out.push(profileId, p);
  if (!p) return;
  for (const eid of p.edgeIds) out.push(m.edges[eid]);
};

const signature = (m: SceneModel, id: Id): unknown[] | null => {
  const ex = m.extrusions[id];
  if (!ex) return null;
  const sig: unknown[] = [ex, stairwellRings(m, ex, ex.height)];
  pushProfile(m, ex.outerProfileId, sig);
  const holes = ex.holeProfileIds ?? [];
  sig.push(holes.length);
  for (const h of holes) pushProfile(m, h, sig);
  return sig;
};

const compute = (m: SceneModel, id: Id, sig: unknown[]): MultiPoly => extrusionRegionWith(m, m.extrusions[id], sig[1] as never);

/** Owners of a profile on `m`; null when the index cannot answer (unsealed). */
const ownersOf = (m: SceneModel, profileId: Id, out: Set<Id>): boolean => {
  const ids = relationIds(m, EXTRUSIONS_BY_PROFILE, profileId);
  if (ids === null) return false;
  for (const id of ids) out.add(id);
  return true;
};

const memberIdsOf = (m: SceneModel, defId: Id | undefined, out: Set<Id>): void => {
  const def = defId ? m.componentDefs[defId] : undefined;
  if (def) for (const id of def.memberIds) out.add(id);
};

export const extrusionRegionDirty = ({ prev, next, changes }: ModelStep): Dirty => {
  if (touchesAny(changes, ['stairs', 'levels'])) return 'all';
  const out = new Set<Id>(changedIn(changes, 'extrusions'));
  for (const pid of changedIn(changes, 'profiles')) if (!ownersOf(next, pid, out)) return 'all';
  for (const eid of changedIn(changes, 'edges')) {
    const pids = relationIds(next, PROFILES_BY_EDGE, eid);
    if (pids === null) return 'all';
    for (const pid of pids) if (!ownersOf(next, pid, out)) return 'all';
  }
  // Group membership decides whether a solid gets stairwells.
  for (const gid of changedIn(changes, 'groups')) {
    const a = prev.groups[gid];
    const b = next.groups[gid];
    if (a && b && a.defId === b.defId) continue;
    memberIdsOf(prev, a?.defId, out);
    memberIdsOf(next, b?.defId, out);
  }
  for (const did of changedIn(changes, 'componentDefs')) {
    memberIdsOf(prev, did, out);
    memberIdsOf(next, did, out);
  }
  return out;
};

export const extrusionPlanRegions = new DerivedTable<MultiPoly>({
  name: 'extrusion plan region',
  tables: ['extrusions', 'profiles', 'edges', 'stairs', 'levels', 'groups', 'componentDefs'],
  signature,
  compute,
  dirty: extrusionRegionDirty,
  owner: 'extrusions',
});

/**
 * The extrusion's plan region (same value as `extrusionRegion(m, ex)`),
 * cached per extrusion. The result is shared: never write into it (dev
 * builds and tests freeze it).
 */
export const extrusionPlanRegion = (m: SceneModel, ex: { id: Id }): MultiPoly => extrusionPlanRegions.get(m, ex.id) ?? [];

registerShadow('extrusion plan region', (m) => {
  const bad: string[] = [];
  for (const id of Object.keys(m.extrusions)) {
    const got = extrusionPlanRegions.get(m, id);
    const want = extrusionPlanRegions.fresh(m, id);
    if (!sameValue(got, want)) bad.push(id);
  }
  return bad;
});
