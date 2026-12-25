/**
 * Freeze and Bake links (incremental scale stage 13; design section 3,
 * degrade ladder step 6; decision 3).
 *
 * - **Freeze** keeps a link (or fillet) but stops solving it: it joins no
 *   solver cell (partition.ts), its dependent stays where it is, and its
 *   violation is not reported (linkError). {@link frozenLinkErrors} measures
 *   frozen links on demand. Unfreeze clears the flag; the next commit solves
 *   the link again.
 * - **Bake** deletes the links and fillets in scope and keeps the geometry as
 *   it stands, and drops the variable bindings that drove them
 *   (`linkDistance`, `filletRadius`), so no variable points at a link that is
 *   gone.
 *
 * A scope is the whole Space (every link of the model), an object
 * definition (the links whose dependent edge belongs to the def's members, so
 * every instance of a shared def is covered), or a set of edges (a
 * selection's edges and the edges of its solids and objects). All functions
 * mutate the model they are given (a commit's draft). React-free.
 */
import type { Id, SceneModel, Variable } from './types';
import { revolveEdgeIds, textBoxEdgeIds } from './model';
import { measureLinkError } from './solver/resolve';

export type LinkScope = { kind: 'space' } | { kind: 'def'; defId: Id } | { kind: 'edges'; edgeIds: readonly Id[] };

/** Every edge of a component definition's members (extrusion, filled region and revolve profiles, member profiles). */
export const defEdgeIds = (m: SceneModel, defId: Id): Id[] => {
  const def = m.componentDefs[defId];
  if (!def) return [];
  const out: Id[] = [];
  const profile = (pid: Id) => {
    for (const e of m.profiles[pid]?.edgeIds ?? []) out.push(e);
  };
  for (const id of def.memberIds) {
    const ex = m.extrusions[id];
    const fr = m.filledRegions[id];
    if (ex) [ex.outerProfileId, ...ex.holeProfileIds].forEach(profile);
    else if (fr) [fr.outerProfileId, ...fr.holeProfileIds].forEach(profile);
    else if (m.revolves[id]) out.push(...revolveEdgeIds(m, id));
    else if (m.profiles[id]) profile(id);
  }
  return out;
};

/** The edges of a selection: its edges, and the edges of its extrusions, filled regions, revolves and placed objects. */
export const selectionEdgeIds = (
  m: SceneModel,
  sel: { edgeIds?: readonly Id[]; extrusionIds?: readonly Id[]; filledRegionIds?: readonly Id[]; revolveIds?: readonly Id[]; groupIds?: readonly Id[]; annotationIds?: readonly Id[] },
): Id[] => {
  const out = [...(sel.edgeIds ?? [])];
  for (const id of sel.extrusionIds ?? []) {
    const ex = m.extrusions[id];
    if (ex) for (const pid of [ex.outerProfileId, ...ex.holeProfileIds]) out.push(...(m.profiles[pid]?.edgeIds ?? []));
  }
  for (const id of sel.filledRegionIds ?? []) {
    const fr = m.filledRegions[id];
    if (fr) for (const pid of [fr.outerProfileId, ...fr.holeProfileIds]) out.push(...(m.profiles[pid]?.edgeIds ?? []));
  }
  for (const id of sel.revolveIds ?? []) out.push(...revolveEdgeIds(m, id));
  for (const id of sel.annotationIds ?? []) out.push(...textBoxEdgeIds(m, id)); // a text box's outline (v112)
  for (const id of sel.groupIds ?? []) {
    const g = m.groups[id];
    if (g) out.push(...defEdgeIds(m, g.defId));
  }
  return out;
};

/** The links and fillets a scope covers: a link by its dependent edge, a fillet by its arc edge. */
export const linksInScope = (m: SceneModel, scope: LinkScope): { links: Id[]; fillets: Id[] } => {
  if (scope.kind === 'space') return { links: Object.keys(m.links), fillets: Object.keys(m.filletLinks ?? {}) };
  const edges = new Set(scope.kind === 'def' ? defEdgeIds(m, scope.defId) : scope.edgeIds);
  return {
    links: Object.values(m.links).filter((l) => edges.has(l.dependentEdgeId)).map((l) => l.id),
    fillets: Object.values(m.filletLinks ?? {}).filter((f) => edges.has(f.arcEdgeId)).map((f) => f.id),
  };
};

/** Freeze (or unfreeze) every link and fillet in scope. Returns how many changed. */
export const setLinksFrozen = (m: SceneModel, scope: LinkScope, frozen: boolean): number => {
  const { links, fillets } = linksInScope(m, scope);
  let n = 0;
  for (const id of links) {
    const l = m.links[id];
    if (!!l.frozen === frozen) continue;
    if (frozen) l.frozen = true;
    else delete l.frozen;
    n++;
  }
  for (const id of fillets) {
    const f = m.filletLinks![id];
    if (!!f.frozen === frozen) continue;
    if (frozen) f.frozen = true;
    else delete f.frozen;
    n++;
  }
  return n;
};

/** Every variable table of the model (the model's own, groups', extrusions', revolves'). */
const variableTables = (m: SceneModel): Record<Id, Variable>[] => {
  const out: Record<Id, Variable>[] = [];
  if (m.variables) out.push(m.variables);
  for (const t of [m.groups, m.extrusions, m.revolves] as Record<Id, { variables?: Record<Id, Variable> }>[]) {
    for (const r of Object.values(t)) if (r.variables) out.push(r.variables);
  }
  return out;
};

/** Delete every link and fillet in scope, keeping the geometry, and drop the bindings that drove them. Returns how many were deleted. */
export const bakeLinks = (m: SceneModel, scope: LinkScope): number => {
  const { links, fillets } = linksInScope(m, scope);
  if (!links.length && !fillets.length) return 0;
  const goneLinks = new Set(links);
  const goneFillets = new Set(fillets);
  for (const id of links) delete m.links[id];
  for (const id of fillets) delete m.filletLinks![id];
  for (const table of variableTables(m)) {
    for (const v of Object.values(table)) {
      if (!v.bindings.some((b) => (b.target === 'linkDistance' && goneLinks.has(b.linkId)) || (b.target === 'filletRadius' && goneFillets.has(b.filletId)))) continue;
      v.bindings = v.bindings.filter((b) => !((b.target === 'linkDistance' && goneLinks.has(b.linkId)) || (b.target === 'filletRadius' && goneFillets.has(b.filletId))));
    }
  }
  return links.length + fillets.length;
};

/** How many links and fillets are frozen. */
export const frozenLinkCount = (m: SceneModel): number =>
  Object.values(m.links).filter((l) => l.frozen).length + Object.values(m.filletLinks ?? {}).filter((f) => f.frozen).length;

/** The lazy measure of frozen links: how far each is off (mm), above `tol`. */
export const frozenLinkErrors = (m: SceneModel, tol = 0.5): { linkId: Id; error: number }[] => {
  const out: { linkId: Id; error: number }[] = [];
  for (const l of Object.values(m.links)) {
    if (!l.frozen) continue;
    const e = measureLinkError(m, l);
    if (e !== null && e > tol) out.push({ linkId: l.id, error: e });
  }
  return out;
};
