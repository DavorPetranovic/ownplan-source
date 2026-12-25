/**
 * Extrusion net floor area per extrusion (incremental scale, stage 15; design
 * section 6, "Schedules by delta"): `extrusionAreaMm2(m, id)` cached in a
 * {@link DerivedTable}, so the area schedule re-sums cached contributions and
 * recomputes only the extrusions a step dirtied.
 *
 * Inputs (checked by the read recorder in tests/stage15.test.ts):
 * - the extrusion record (profile ids, height, variables, slab type id);
 * - its effective height (`resolveHeight`: slab type, height variable,
 *   height parameter) and its stairwell rings at that height (stairs, levels,
 *   group membership), both by value;
 * - each profile and its edges in order (profileSignedArea, profileRing).
 *
 * What a step dirties: what dirties the plan region (planRegion.ts, which
 * also reads profiles, edges, stairs, levels and groups), plus, when
 * parameters changed, every extrusion whose height can read one (a height
 * parameter or a height variable), and, when slab types changed, every typed
 * slab.
 */
import type { Id, SceneModel } from '../types';
import { extrusionAreaMm2 } from '../annotation/measure';
import { resolveHeight } from '../mesh/height';
import { stairwellRings } from '../slabs';
import { variableFor } from '../variables';
import type { ModelStep } from '../deps/modelSteps';
import { changedIn, DerivedTable, touchesAny, type Dirty } from './derivedTable';
import { extrusionRegionDirty } from './planRegion';
import { registerShadow } from './shadow';

const pushProfile = (m: SceneModel, profileId: Id, out: unknown[]): void => {
  const p = m.profiles[profileId];
  out.push(profileId, p);
  if (!p) return;
  for (const eid of p.edgeIds) out.push(m.edges[eid]);
};

const signature = (m: SceneModel, id: Id): unknown[] | null => {
  const ex = m.extrusions[id];
  if (!ex) return null;
  const h = resolveHeight(m, ex);
  const sig: unknown[] = [ex, h, stairwellRings(m, ex, h)];
  pushProfile(m, ex.outerProfileId, sig);
  const holes = ex.holeProfileIds ?? [];
  sig.push(holes.length);
  for (const hp of holes) pushProfile(m, hp, sig);
  return sig;
};

const compute = (m: SceneModel, id: Id): number => extrusionAreaMm2(m, id);

const heightReadsParameters = (ex: SceneModel['extrusions'][string]): boolean =>
  ex.heightParameterId !== undefined || !!variableFor(ex.variables, 'height');

export const extrusionAreaDirty = (step: ModelStep): Dirty => {
  const base = extrusionRegionDirty(step);
  if (base === 'all') return 'all';
  const { next, changes } = step;
  const params = touchesAny(changes, ['parameters']);
  const types = touchesAny(changes, ['slabTypes']);
  if (!params && !types) return base;
  const out = new Set<Id>(base);
  const changedTypes = changedIn(changes, 'slabTypes');
  const allTypes = types && changedTypes.size === 0;
  for (const ex of Object.values(next.extrusions)) {
    if (params && heightReadsParameters(ex)) out.add(ex.id);
    if (types && ex.slabTypeId !== undefined && (allTypes || changedTypes.has(ex.slabTypeId))) out.add(ex.id);
  }
  return out;
};

export const extrusionAreas = new DerivedTable<number>({
  name: 'extrusion area',
  tables: ['extrusions', 'profiles', 'edges', 'stairs', 'levels', 'groups', 'componentDefs', 'parameters', 'slabTypes'],
  signature,
  compute,
  dirty: extrusionAreaDirty,
  owner: 'extrusions',
});

/** `extrusionAreaMm2(m, id)`, cached per extrusion (0 when there is no such extrusion). */
export const extrusionAreaCached = (m: SceneModel, id: Id): number => extrusionAreas.get(m, id) ?? 0;

registerShadow('extrusion area', (m) => {
  const bad: string[] = [];
  for (const id of Object.keys(m.extrusions)) if (extrusionAreas.get(m, id) !== extrusionAreaMm2(m, id)) bad.push(id);
  return bad;
});
