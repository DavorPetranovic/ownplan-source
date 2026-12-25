/**
 * Group operations + membership lookups.
 *
 * A `Group` owns a set of extrusions and places them via a local→world
 * `transform`. Member geometry is stored in the group's **local** frame: on
 * create we pick an origin and subtract it from every member edge so the stored
 * coordinates become local; on ungroup we bake the transform back so the
 * geometry returns to world space exactly where it appeared.
 *
 * Because every edge of a group lives in that one frame and links never cross
 * frames, the solver (resolveModel/offset/heal/push-pull/split) operates on
 * local coordinates unchanged — no transform awareness needed below this layer.
 *
 * Mutating helpers follow the same convention as model.ts: they mutate and
 * return the model so they compose inside the store's `commit()` transform.
 */

import { cloneData } from './cloneData';
import { type SceneModel, type Group, type ComponentDef, type Anchor, type Id, LEVEL_0_ID } from './types';
import { type Vec2 } from './geometry/vec2';
import { type Transform, applyTransform } from './geometry/transform';
import { makeId, isShownOnLevel, buildLevelIndex, filledRegionEdgeIds, revolveEdgeIds } from './model';
import { revolveFootprint } from './mesh/revolve';
import { statusOf, withReno } from './renovation';
import { memberArrayOffsets } from './objectMembers';
import { extrusionOwningProfile, filledRegionOwningProfile, firstGroupOfMember, groupsPlacingDef } from './deps/lookups';
import { isSealedTable } from './deps/depsIndex';
import { freezeShared } from './derived/cacheCare';
import { hiddenTextBoxEdgeIds, type TextBoxFocus } from './text/textBox';

// --- Membership lookups --------------------------------------------------

/** Every edge id belonging to an extrusion (its outer + hole profile loops). */
export const extrusionEdgeIds = (m: SceneModel, extrusionId: Id): Id[] => {
  const ex = m.extrusions[extrusionId];
  if (!ex) return [];
  const out: Id[] = [];
  for (const pid of [ex.outerProfileId, ...ex.holeProfileIds]) {
    const profile = m.profiles[pid];
    if (profile) out.push(...profile.edgeIds);
  }
  return out;
};

/** The filled region that owns a profile (as its outer or a hole), if any. */
export const filledRegionOfProfile = (m: SceneModel, profileId: Id): Id | undefined =>
  filledRegionOwningProfile(m, profileId)?.id;

/**
 * Every edge id of one group member. A member is a solid (its extrusion's profile
 * loops), a filled region (its outer + hole loops), or a standalone open path (its
 * own edges) — which is what lets a Group hold *any* edge-bearing geometry.
 */
export const memberEdgeIds = (m: SceneModel, memberId: Id): Id[] => {
  if (m.extrusions[memberId]) return extrusionEdgeIds(m, memberId);
  if (m.filledRegions[memberId]) return filledRegionEdgeIds(m, memberId);
  const p = m.profiles[memberId];
  if (p?.type === 'openPath') return [...p.edgeIds];
  return [];
};

/** A group member's home storey (its solid's / filled-region's / open-path's level; default ground). */
export const memberHomeLevel = (m: SceneModel, memberId: Id): Id =>
  m.extrusions[memberId]?.levelId ??
  m.revolves[memberId]?.levelId ??
  m.filledRegions[memberId]?.levelId ??
  m.profiles[memberId]?.levelId ??
  LEVEL_0_ID;

/** A group's members that are filled regions (2D poché areas). */
export const groupFilledRegionIds = (m: SceneModel, group: Group): Id[] =>
  defMemberIds(m, group).filter((id) => !!m.filledRegions[id]);

/** The component definition an instance places (holds the shared member geometry). */
export const defOfGroup = (m: SceneModel, group: Group): ComponentDef | undefined =>
  m.componentDefs[group.defId];

/** The member ids of a group / instance — read through its shared definition. */
export const defMemberIds = (m: SceneModel, group: Group): Id[] =>
  m.componentDefs[group.defId]?.memberIds ?? [];

/** Every instance (group) that places a given definition. */
export const instancesOfDef = (m: SceneModel, defId: Id): Group[] => groupsPlacingDef(m, defId);

/** Count of instances sharing a group's definition (1 = a plain group). */
export const instanceCount = (m: SceneModel, group: Group): number =>
  instancesOfDef(m, group.defId).length;

/** Add a member to a group's definition (every instance of it gains the geometry). */
export const addMemberToDef = (m: SceneModel, group: Group, memberId: Id): void => {
  const def = m.componentDefs[group.defId];
  if (def && !def.memberIds.includes(memberId)) def.memberIds.push(memberId);
};

/** Remove a member from a group's definition. */
export const removeMemberFromDef = (m: SceneModel, group: Group, memberId: Id): void => {
  const def = m.componentDefs[group.defId];
  if (def) def.memberIds = def.memberIds.filter((id) => id !== memberId);
};

/** Strip a member id from every component definition (used when deleting the member
 *  itself, so no def is left pointing at a dangling id). */
export const detachMemberFromDefs = (m: SceneModel, memberId: Id): void => {
  for (const def of Object.values(m.componentDefs)) {
    if (def.memberIds.includes(memberId)) def.memberIds = def.memberIds.filter((id) => id !== memberId);
  }
};

/** Every edge id across all of a group's members (solids + open paths). */
export const groupEdgeIds = (m: SceneModel, groupId: Id): Id[] => {
  const group = m.groups[groupId];
  if (!group) return [];
  return defMemberIds(m, group).flatMap((id) => memberEdgeIds(m, id));
};

/** A group's members that are solids (the ones with faces / 3D bodies). */
export const groupExtrusionIds = (m: SceneModel, group: Group): Id[] =>
  defMemberIds(m, group).filter((id) => !!m.extrusions[id]);

/** A group's members that are revolves (lathe solids). */
export const groupRevolveIds = (m: SceneModel, group: Group): Id[] =>
  defMemberIds(m, group).filter((id) => !!m.revolves[id]);

/**
 * Rebase one revolve member's authoring geometry by `shift` (its section-profile
 * edges **and** its `axisOrigin`, which is not an edge so the generic edge bake
 * misses it). A revolve is unusual as a member: its profile is a radius/height
 * cross-section, not a plan footprint, so its edges are deliberately kept out of
 * `memberEdgeIds` (plan/snap geometry) and shifted here instead. `axisDir` is a
 * direction and unaffected by a translation.
 */
const shiftRevolveMember = (m: SceneModel, revolveId: Id, shift: Vec2): void => {
  const r = m.revolves[revolveId];
  if (!r) return;
  for (const eid of revolveEdgeIds(m, revolveId)) {
    const e = m.edges[eid];
    if (!e) continue;
    e.start = [e.start[0] + shift[0], e.start[1] + shift[1]];
    e.end = [e.end[0] + shift[0], e.end[1] + shift[1]];
  }
  r.axisOrigin = [r.axisOrigin[0] + shift[0], r.axisOrigin[1] + shift[1]];
};

/** Apply a group `transform` to one revolve member (points moved, axisDir rotated). */
const bakeRevolveTransform = (m: SceneModel, revolveId: Id, transform: Transform): void => {
  const r = m.revolves[revolveId];
  if (!r) return;
  for (const eid of revolveEdgeIds(m, revolveId)) {
    const e = m.edges[eid];
    if (!e) continue;
    e.start = applyTransform(transform, e.start);
    e.end = applyTransform(transform, e.end);
  }
  const o = r.axisOrigin;
  const tip = applyTransform(transform, [o[0] + r.axisDir[0], o[1] + r.axisDir[1]]);
  const no = applyTransform(transform, o);
  r.axisOrigin = no;
  r.axisDir = [tip[0] - no[0], tip[1] - no[1]];
};

/**
 * Whether a grouped member is drawn on storey `levelId`. The group's own scope
 * (`home`/`all`/`selective`) drives **all** its members; additionally a
 * multi-storey member (e.g. an `all`/`selective` open path) can surface *itself*
 * on storeys beyond the group's scope, reading the member's scope against the
 * group's home level. This is what lets a group **span** storeys — and there only
 * those members show.
 */
const memberShowsOnLevel = (
  m: SceneModel,
  group: Group,
  memberId: Id,
  levelId: Id,
  levelIndex: Map<Id, number>,
): boolean => {
  if (isShownOnLevel(group, levelId, levelIndex)) return true;
  const p = m.profiles[memberId];
  if (p?.type === 'openPath')
    return isShownOnLevel(
      { levelId: group.levelId, levelSpan: p.levelSpan, allLevels: p.allLevels },
      levelId,
      levelIndex,
    );
  return false;
};

/** Edge ids of a group's members that are visible on storey `levelId`. */
export const groupEdgeIdsOnLevel = (m: SceneModel, groupId: Id, levelId: Id): Id[] => {
  const group = m.groups[groupId];
  if (!group) return [];
  const levelIndex = buildLevelIndex(m);
  const out: Id[] = [];
  for (const id of defMemberIds(m, group)) {
    if (memberShowsOnLevel(m, group, id, levelId, levelIndex)) out.push(...memberEdgeIds(m, id));
  }
  return out;
};

/** Whether a (closed) group appears at all on storey `levelId`. */
export const groupShowsOnLevel = (m: SceneModel, group: Group, levelId: Id): boolean => {
  const levelIndex = buildLevelIndex(m);
  return defMemberIds(m, group).some((id) => memberShowsOnLevel(m, group, id, levelId, levelIndex));
};

/** The group owning a member (a solid or an open path), if any. */
export const groupOfMember = (m: SceneModel, memberId: Id): Group | undefined => firstGroupOfMember(m, memberId);

/** The group owning an extrusion, if any (a member is an extrusion). */
export const groupOfExtrusion = (m: SceneModel, extrusionId: Id): Group | undefined =>
  groupOfMember(m, extrusionId);

/**
 * True when a group sits on a hidden layer. `hiddenLayerIds` is the store's
 * transient view state (layerId → true when off); a group with no layer, or one
 * whose layer is on, is visible. Pure so renderers and picking share one rule.
 */
export const isGroupHidden = (group: Group, hiddenLayerIds: Record<Id, boolean>): boolean =>
  group.layerId != null && hiddenLayerIds[group.layerId] === true;

/**
 * True when a solid-operation operand (a target or a cutter: an extrusion, wall,
 * revolve, sweep, loft, beam or column) is on a hidden layer, by its own layer or by the layer
 * of the group it is a member of. The 3D pass for boolean solids asks this, so an
 * operand hides with its layer like every other solid (Dev Note 2026-11-13).
 */
export const isOperandLayerHidden = (m: SceneModel, id: Id, hiddenLayerIds: Record<Id, boolean>): boolean => {
  const el = m.extrusions[id] ?? m.walls[id] ?? m.revolves[id] ?? m.sweeps[id] ?? m.lofts[id] ?? m.structuralMembers?.[id];
  if (el?.layerId != null && hiddenLayerIds[el.layerId] === true) return true;
  const group = groupOfMember(m, id);
  return !!group && isGroupHidden(group, hiddenLayerIds);
};

/** The extrusion that owns a profile (as outer or hole), if any. */
export const extrusionOfProfile = (m: SceneModel, profileId: Id): Id | undefined =>
  extrusionOwningProfile(m, profileId)?.id;

/** The group owning an edge, if any (via its solid, filled region, or open-path profile). */
export const groupOfEdge = (m: SceneModel, edgeId: Id): Group | undefined => {
  const edge = m.edges[edgeId];
  if (!edge?.profileId) return undefined;
  // A solid's edge groups via its extrusion, a filled region's via the region;
  // a standalone open path's edge groups via the profile itself.
  const exId = extrusionOfProfile(m, edge.profileId);
  if (exId) return groupOfMember(m, exId);
  const frId = filledRegionOfProfile(m, edge.profileId);
  if (frId) return groupOfMember(m, frId);
  return groupOfMember(m, edge.profileId);
};

// --- Group create / ungroup / move ---------------------------------------

/** Min corner of a set of edge endpoints plus extra points; [0,0] when all empty. */
const combinedMinCorner = (m: SceneModel, edgeIds: Id[], extra: Vec2[]): Vec2 => {
  let minX = Infinity;
  let minY = Infinity;
  const consider = (p: Vec2) => {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
  };
  for (const id of edgeIds) {
    const e = m.edges[id];
    if (!e) continue;
    consider(e.start);
    consider(e.end);
  }
  for (const p of extra) consider(p);
  if (!Number.isFinite(minX)) return [0, 0];
  return [minX, minY];
};

/** Width/height extent of a set of edges (their stored frame); zero when empty. */
const edgesExtent = (m: SceneModel, edgeIds: Id[]): Vec2 => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const id of edgeIds) {
    const e = m.edges[id];
    if (!e) continue;
    for (const p of [e.start, e.end]) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  if (!Number.isFinite(minX)) return [0, 0];
  return [maxX - minX, maxY - minY];
};

/**
 * Group `memberIds` (any mix of solids + open paths) into a new **component
 * definition** placed by one **instance**. The origin is the bounding-box min
 * corner of all member geometry; every member edge is shifted into the def's local
 * frame (world − origin) so the stored geometry becomes local and the instance's
 * `transform.position` carries the placement. Mutates `m`; returns the instance id.
 */
export const createGroup = (m: SceneModel, memberIds: Id[], name: string, groupId?: Id): Id => {
  const gid = groupId ?? makeId('group');
  const defId = makeId('def');
  const edgeIds = memberIds.flatMap((id) => memberEdgeIds(m, id));
  // Revolve members carry plan geometry only through their derived footprint (their
  // section edges are radius/height cross-sections, kept out of memberEdgeIds), so
  // fold the footprint corners into the origin so the instance lands at the group's
  // true plan min corner.
  const revolveIds = memberIds.filter((id) => m.revolves[id]);
  const footprintPts = revolveIds.flatMap((id) => revolveFootprint(m, m.revolves[id]));
  const origin = combinedMinCorner(m, edgeIds, footprintPts);

  // Bake to local: subtract the origin from every member edge endpoint …
  for (const id of edgeIds) {
    const e = m.edges[id];
    if (!e) continue;
    e.start = [e.start[0] - origin[0], e.start[1] - origin[1]];
    e.end = [e.end[0] - origin[0], e.end[1] - origin[1]];
  }
  // … and from each revolve member's section edges + axisOrigin (not an edge).
  for (const id of revolveIds) shiftRevolveMember(m, id, [-origin[0], -origin[1]]);

  // The instance's home storey is its members' shared level, so grouping preserves
  // where the geometry shows on the plan (a polyline drawn on L1 stays on L1
  // instead of jumping to the ground storey). Mixed-level members have no single
  // home, so they fall back to the ground storey (level-0, left implicit).
  const homes = new Set(memberIds.map((id) => memberHomeLevel(m, id)));
  const levelId = homes.size === 1 ? [...homes][0] : LEVEL_0_ID;

  // Grouping is reorganisation, not creation: when every member shares one
  // renovation status the instance takes it (so grouping demo geometry keeps it
  // filtering as demo); mixed statuses leave the instance 'existing' (implicit).
  const statuses = new Set(
    memberIds.map((id) => statusOf(m.extrusions[id] ?? m.revolves[id] ?? m.filledRegions[id] ?? m.profiles[id])),
  );
  const renovation = statuses.size === 1 ? [...statuses][0] : 'existing';

  m.componentDefs[defId] = { id: defId, name, memberIds: [...memberIds] };
  m.groups[gid] = {
    id: gid,
    name,
    transform: { position: origin, rotation: 0 },
    defId,
    ...(levelId !== LEVEL_0_ID ? { levelId } : {}),
    ...withReno(renovation),
  };
  return gid;
};

/**
 * Dissolve a group instance: bake its transform back into every member edge so the
 * geometry returns to world space exactly where it rendered, then delete the
 * instance — and its definition once no other instance references it (today every
 * def has a single instance, so this always drops the def). Mutates `m`.
 */
export const ungroup = (m: SceneModel, groupId: Id): SceneModel => {
  const group = m.groups[groupId];
  if (!group) return m;
  // Dissolving one instance of a shared def must not bake/free the geometry the
  // *other* instances still render. Detach this instance to a private copy first;
  // it is then the sole owner, so the bake below is safe and the siblings keep the
  // original def untouched.
  if (instanceCount(m, group) > 1) makeUnique(m, groupId);
  for (const id of groupEdgeIds(m, groupId)) {
    const e = m.edges[id];
    if (!e) continue;
    e.start = applyTransform(group.transform, e.start);
    e.end = applyTransform(group.transform, e.end);
  }
  // Revolve members: bake the instance transform back into their section edges +
  // axis (groupEdgeIds/memberEdgeIds intentionally exclude revolve section edges,
  // so they are unbaked here explicitly, mirroring createGroup's local rebase).
  for (const id of groupRevolveIds(m, group)) bakeRevolveTransform(m, id, group.transform);
  const defId = group.defId;
  delete m.groups[groupId];
  if (defId && !Object.values(m.groups).some((g) => g.defId === defId)) delete m.componentDefs[defId];
  return m;
};

/** Default gap (mm) placed between an instance and its linked duplicate. */
const DUPLICATE_GAP = 500;

/**
 * Linked copy of an instance: a new {@link Group} placing the **same**
 * `ComponentDef` under an offset transform — so both instances render the shared
 * members and editing either updates both (a true clone). The default offset sets
 * the copy one geometry-width (+ a gap) to the right of the original so it lands
 * beside it; pass `offset` (world Δ) to place it precisely. Storey/layer/span are
 * inherited from the source. Mutates `m`; returns the new instance id.
 */
export const duplicateAsInstance = (m: SceneModel, groupId: Id, offset?: Vec2): Id => {
  const g = m.groups[groupId];
  if (!g) return groupId;
  const nid = makeId('group');
  const [w] = edgesExtent(m, groupEdgeIds(m, groupId));
  const dx = offset?.[0] ?? w + DUPLICATE_GAP;
  const dy = offset?.[1] ?? 0;
  const [px, py] = g.transform.position;
  m.groups[nid] = {
    ...cloneData(g),
    id: nid,
    transform: { ...g.transform, position: [px + dx, py + dy] },
  };
  return nid;
};

/**
 * Copy an instance onto another storey: a new linked instance placing the **same**
 * `ComponentDef` at the **same plan position**, with `levelId` as its home storey.
 * The relative storey span (Phase 1) travels with the copy, so "a bathroom on
 * level 1, copied to levels 2–5" each shows on its own storey and stays edit-linked
 * to the original. Mutates `m`; returns the new instance id. (Plan placement: the
 * copy is filtered onto the target storey's plan. 3D storey-Z for shared members
 * across instances is a separate concern — members still carry their own level Z.)
 */
export const copyInstanceToLevel = (m: SceneModel, groupId: Id, levelId: Id): Id => {
  const g = m.groups[groupId];
  if (!g) return groupId;
  const nid = makeId('group');
  const ng: Group = { ...cloneData(g), id: nid };
  // Match createGroup's convention: the ground storey is left implicit (no levelId).
  if (levelId === LEVEL_0_ID) delete ng.levelId;
  else ng.levelId = levelId;
  m.groups[nid] = ng;
  return nid;
};

/** The edge id named by a glue anchor, if it anchors to edge geometry. */
const anchorEdgeId = (a: Anchor): Id | undefined =>
  a.kind === 'edge' || a.kind === 'vertex' ? a.edgeId : undefined;

/**
 * Detach an instance from its shared definition so it can diverge ("Make Unique"):
 * deep-copy the def's member geometry — edges, profiles, extrusions, plus the
 * links / glues / solid-ops that live **entirely** inside it — into fresh ids,
 * build a private def from the copies, and point this instance at it. Sibling
 * instances keep the original def untouched, so a later edit here no longer
 * affects them. A single-instance group becomes its own (still sole) def — a
 * harmless no-op in effect. Mutates `m`; returns the new def id.
 */
/** The old-to-new id maps of a {@link makeUnique} (stage 13: the shared-def copy on write rebinds through them). */
export interface UniqueMaps {
  edges: Map<Id, Id>;
  /** Member ids: extrusions, revolves, filled regions and profile members. */
  members: Map<Id, Id>;
  links: Map<Id, Id>;
}

export const makeUnique = (m: SceneModel, groupId: Id, maps?: UniqueMaps): Id | undefined => {
  const g = m.groups[groupId];
  if (!g) return undefined;
  const oldDef = m.componentDefs[g.defId];
  if (!oldDef) return undefined;

  // Closed set of geometry the def owns (members + their profiles + edges).
  const edgeIds = new Set<Id>();
  const profileIds = new Set<Id>();
  const extrusionIds = new Set<Id>();
  const filledRegionIds = new Set<Id>();
  const revolveIds = new Set<Id>();
  const addProfiles = (pids: Id[]): void => {
    for (const pid of pids) {
      profileIds.add(pid);
      for (const eid of m.profiles[pid]?.edgeIds ?? []) edgeIds.add(eid);
    }
  };
  for (const mid of oldDef.memberIds) {
    const ex = m.extrusions[mid];
    const fr = m.filledRegions[mid];
    const rev = m.revolves[mid];
    if (ex) {
      extrusionIds.add(mid);
      addProfiles([ex.outerProfileId, ...ex.holeProfileIds]);
    } else if (rev) {
      revolveIds.add(mid);
      addProfiles(rev.sections.map((s) => s.profileId));
    } else if (fr) {
      filledRegionIds.add(mid);
      addProfiles([fr.outerProfileId, ...fr.holeProfileIds]);
    } else if (m.profiles[mid]) {
      profileIds.add(mid);
      for (const eid of m.profiles[mid].edgeIds) edgeIds.add(eid);
    }
  }

  const edgeMap = new Map<Id, Id>();
  const profileMap = new Map<Id, Id>();
  const extrusionMap = new Map<Id, Id>();
  const filledRegionMap = new Map<Id, Id>();
  const revolveMap = new Map<Id, Id>();
  for (const id of edgeIds) edgeMap.set(id, makeId('edge'));
  for (const id of profileIds) profileMap.set(id, makeId('profile'));
  for (const id of extrusionIds) extrusionMap.set(id, makeId('extrusion'));
  for (const id of filledRegionIds) filledRegionMap.set(id, makeId('fillregion'));
  for (const id of revolveIds) revolveMap.set(id, makeId('revolve'));

  for (const oldId of edgeIds) {
    const e = m.edges[oldId];
    if (!e) continue;
    const ne = cloneData(e);
    ne.id = edgeMap.get(oldId)!;
    if (ne.profileId) ne.profileId = profileMap.get(ne.profileId) ?? ne.profileId;
    m.edges[ne.id] = ne;
  }
  for (const oldId of profileIds) {
    const p = m.profiles[oldId];
    if (!p) continue;
    const np = cloneData(p);
    np.id = profileMap.get(oldId)!;
    np.edgeIds = np.edgeIds.map((id) => edgeMap.get(id) ?? id);
    m.profiles[np.id] = np;
  }
  for (const oldId of extrusionIds) {
    const ex = m.extrusions[oldId];
    if (!ex) continue;
    const nx = cloneData(ex);
    nx.id = extrusionMap.get(oldId)!;
    nx.outerProfileId = profileMap.get(nx.outerProfileId) ?? nx.outerProfileId;
    nx.holeProfileIds = nx.holeProfileIds.map((id) => profileMap.get(id) ?? id);
    m.extrusions[nx.id] = nx;
  }
  for (const oldId of filledRegionIds) {
    const fr = m.filledRegions[oldId];
    if (!fr) continue;
    const nfr = cloneData(fr);
    nfr.id = filledRegionMap.get(oldId)!;
    nfr.outerProfileId = profileMap.get(nfr.outerProfileId) ?? nfr.outerProfileId;
    nfr.holeProfileIds = nfr.holeProfileIds.map((id) => profileMap.get(id) ?? id);
    m.filledRegions[nfr.id] = nfr;
  }
  for (const oldId of revolveIds) {
    const r = m.revolves[oldId];
    if (!r) continue;
    const nr = cloneData(r); // axisOrigin/axisDir are plain Vec2 — copied as-is
    nr.id = revolveMap.get(oldId)!;
    nr.sections = nr.sections.map((s) => ({ ...s, profileId: profileMap.get(s.profileId) ?? s.profileId }));
    m.revolves[nr.id] = nr;
  }
  // Internal links: both endpoint edges inside the def.
  for (const link of Object.values(m.links)) {
    if (!edgeMap.has(link.referenceEdgeId) || !edgeMap.has(link.dependentEdgeId)) continue;
    const nl = cloneData(link);
    nl.id = makeId('link');
    maps?.links.set(link.id, nl.id);
    nl.referenceEdgeId = edgeMap.get(link.referenceEdgeId)!;
    nl.dependentEdgeId = edgeMap.get(link.dependentEdgeId)!;
    m.links[nl.id] = nl;
  }
  // Internal glues: both edge-anchors inside the def (wall-anchored glues can't
  // occur in a def, which holds only solids + open paths).
  for (const glue of Object.values(m.glues)) {
    const ea = anchorEdgeId(glue.a);
    const eb = anchorEdgeId(glue.b);
    if (!ea || !eb || !edgeMap.has(ea) || !edgeMap.has(eb)) continue;
    const ng = cloneData(glue);
    ng.id = makeId('glue');
    if (ng.a.kind === 'edge' || ng.a.kind === 'vertex') ng.a.edgeId = edgeMap.get(ng.a.edgeId)!;
    if (ng.b.kind === 'edge' || ng.b.kind === 'vertex') ng.b.edgeId = edgeMap.get(ng.b.edgeId)!;
    m.glues[ng.id] = ng;
  }
  // Internal solid-ops: target + every operator are member extrusions.
  for (const op of Object.values(m.solidOps)) {
    if (!extrusionMap.has(op.targetId) || !op.operatorIds.every((id) => extrusionMap.has(id))) continue;
    const no = cloneData(op);
    no.id = makeId('solidop');
    no.targetId = extrusionMap.get(op.targetId)!;
    no.operatorIds = op.operatorIds.map((id) => extrusionMap.get(id)!);
    m.solidOps[no.id] = no;
  }

  const newDefId = makeId('def');
  m.componentDefs[newDefId] = {
    id: newDefId,
    name: oldDef.name,
    memberIds: oldDef.memberIds.map(
      (id) => extrusionMap.get(id) ?? revolveMap.get(id) ?? filledRegionMap.get(id) ?? profileMap.get(id) ?? id,
    ),
  };
  g.defId = newDefId;
  if (maps) {
    for (const [a, b] of edgeMap) maps.edges.set(a, b);
    for (const id of oldDef.memberIds) {
      const to = extrusionMap.get(id) ?? revolveMap.get(id) ?? filledRegionMap.get(id) ?? profileMap.get(id);
      if (to) maps.members.set(id, to);
    }
  }
  return newDefId;
};

/**
 * Translate a whole group by (dx, dy) in world space — a single transform edit,
 * leaving member edge geometry (and its internal links) untouched. Mutates `m`.
 */
export const translateGroup = (m: SceneModel, groupId: Id, dx: number, dy: number): SceneModel => {
  const group = m.groups[groupId];
  if (!group) return m;
  const p = group.transform.position;
  group.transform = { ...group.transform, position: [p[0] + dx, p[1] + dy] };
  return m;
};

/**
 * Rotate a whole group rigidly about a world `pivot` by `deg` (CCW) — a single
 * transform edit, leaving member edge geometry untouched. Both the group's
 * placement origin and its orientation change, so it orbits the pivot while
 * spinning, matching `applyTransform`'s CCW (+Z) convention. Mutates `m`.
 */
export const rotateGroup = (m: SceneModel, groupId: Id, pivot: Vec2, deg: number): SceneModel => {
  const group = m.groups[groupId];
  if (!group) return m;
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const [px, py] = group.transform.position;
  const dx = px - pivot[0];
  const dy = py - pivot[1];
  group.transform = {
    position: [pivot[0] + c * dx - s * dy, pivot[1] + s * dx + c * dy],
    rotation: group.transform.rotation + rad,
  };
  return m;
};

/** The world→local transform for a group, or identity when `groupId` is null. */
export const groupTransform = (m: SceneModel, groupId: Id | null): Transform =>
  (groupId && m.groups[groupId]?.transform) || { position: [0, 0], rotation: 0 };

/**
 * Edge ids belonging to the active editing context: a group's own edges when one
 * is open, otherwise every top-level (ungrouped) edge. Used to scope snapping
 * and selection so one frame never interacts with another frame's local
 * coordinates.
 */
export const contextEdgeIds = (m: SceneModel, activeGroupId: Id | null): readonly Id[] => {
  if (activeGroupId) return groupEdgeIds(m, activeGroupId);
  // Stage 17: kept while the edges table and the grouped set are the same
  // objects (the plan's vertices, link markers, snapping and the annotation
  // slice each asked on every commit). Shared: readonly, and frozen in dev
  // builds and tests (freezeShared), so a caller writing into it throws.
  const grouped = groupedEdgeIdSet(m);
  if (!isSealedTable(m.edges)) return contextEdgeIdsFull(m, grouped);
  const hit = topLevelEdgeCache.get(m.edges);
  if (hit && hit.grouped === grouped) return hit.ids;
  const ids = freezeShared(Object.keys(m.edges).filter((id) => !grouped.has(id)));
  topLevelEdgeCache.set(m.edges, { grouped, ids });
  return ids;
};
const topLevelEdgeCache = new WeakMap<object, { grouped: ReadonlySet<Id>; ids: readonly Id[] }>();

/**
 * {@link contextEdgeIds} at top level, from the tables (no cache; the oracle).
 * `grouped` lets contextEdgeIds pass the set it already holds.
 */
export const contextEdgeIdsFull = (m: SceneModel, grouped: ReadonlySet<Id> = groupedEdgeIdSetFull(m)): Id[] =>
  Object.keys(m.edges).filter((id) => !grouped.has(id));

/**
 * Every edge id some group's members name (`groupEdgeIds` over every group),
 * as a set. Stage 17: kept while the five tables it reads (groups, defs,
 * extrusions, filled regions, profiles; never the edges) are the same sealed
 * objects, so an edge move keeps it. Shared: callers only read it.
 */
export const groupedEdgeIdSet = (m: SceneModel): ReadonlySet<Id> => {
  const tables = [m.groups, m.componentDefs, m.extrusions, m.filledRegions, m.profiles] as const;
  if (!tables.every((t) => isSealedTable(t))) return groupedEdgeIdSetFull(m);
  const hit = groupedEdgeCache.get(m.groups);
  if (hit && hit.tables.every((t, i) => t === tables[i])) return hit.set;
  const set = groupedEdgeIdSetFull(m);
  groupedEdgeCache.set(m.groups, { tables, set });
  return set;
};
const groupedEdgeCache = new WeakMap<object, { tables: readonly object[]; set: ReadonlySet<Id> }>();

/** {@link groupedEdgeIdSet} from the tables (no cache; the oracle). */
export const groupedEdgeIdSetFull = (m: SceneModel): Set<Id> => new Set(Object.keys(m.groups).flatMap((gid) => groupEdgeIds(m, gid)));

/** A model edge expressed in world coordinates (its group frame baked out). */
export interface WorldEdge {
  id: Id;
  start: Vec2;
  end: Vec2;
  /** Signed arc sweep (radians); present marks a curved edge (arc snapping). */
  sweep?: number;
}

/**
 * Every edge in the model expressed in **world** coordinates: top-level edges as
 * stored, grouped edges baked through their owning group's transform. Pass
 * `excludeGroupIds` to drop whole groups (e.g. the group being dragged, which
 * must not snap onto itself). Used for cross-frame snapping: a whole-group move
 * runs in world space, so its world vertices can land on geometry that lives in
 * any other frame — including edges stored local inside other groups.
 */
export const worldEdges = (m: SceneModel, excludeGroupIds: Id[] = []): WorldEdge[] => {
  const excluded = new Set(excludeGroupIds);
  const out: WorldEdge[] = [];
  const grouped = new Set<Id>(); // every edge owned by some group (incl. excluded)

  for (const g of Object.values(m.groups)) {
    const baked = !excluded.has(g.id);
    for (const id of groupEdgeIds(m, g.id)) {
      grouped.add(id); // mark so the top-level pass skips it either way
      if (!baked) continue;
      const e = m.edges[id];
      if (!e) continue;
      out.push({
        id,
        start: applyTransform(g.transform, e.start),
        end: applyTransform(g.transform, e.end),
        ...(e.sweep !== undefined ? { sweep: e.sweep } : {}),
      });
    }
  }

  // Top-level (ungrouped) edges are already world coordinates.
  for (const [id, e] of Object.entries(m.edges)) {
    if (grouped.has(id)) continue;
    out.push({ id, start: e.start, end: e.end, ...(e.sweep !== undefined ? { sweep: e.sweep } : {}) });
  }
  return out;
};

/**
 * Every **visible** edge of a model in world coordinates: like {@link worldEdges},
 * but groups on a hidden layer are dropped (their edges are neither baked nor
 * surfaced as top-level). `hiddenLayerIds` is the store's transient visibility map.
 * Used to render/snap a Space as a trace reference so its hidden layers stay
 * hidden, consistent with `isGroupHidden`. An unframed text box outline (v112)
 * is left out unless it is in `textBoxFocus` ({@link hiddenTextBoxEdgeIds}):
 * a traced drawing never shows it, the live plan only while it is in hand.
 */
export const visibleWorldEdges = (
  m: SceneModel,
  hiddenLayerIds: Record<Id, boolean>,
  textBoxFocus: TextBoxFocus | null = null,
): WorldEdge[] => {
  const hiddenGroupIds = Object.values(m.groups)
    .filter((g) => isGroupHidden(g, hiddenLayerIds))
    .map((g) => g.id);
  const all = worldEdges(m, hiddenGroupIds);
  const offBoxes = hiddenTextBoxEdgeIds(m, textBoxFocus);
  return offBoxes.size ? all.filter((e) => !offBoxes.has(e.id)) : all;
};

/**
 * Where to draw one solid in the 3D scene. The extrusion mesh is built once in its
 * own (def-local for a member, world for a top-level solid) frame with the
 * **member's** level baked into Z; this placement carries the rest:
 *  - `position` — the instance's plan XY, plus a **Z shift** that moves the solid
 *    from its member level to the **instance's** storey (0 for a top-level solid or
 *    a member whose level already matches its instance's home).
 *  - `rotation` — the instance's plan rotation about +Z (0 at top level).
 * `groupId` is the owning instance, or `null` for an ungrouped solid.
 */
export interface SolidPlacement {
  extrusionId: Id;
  groupId: Id | null;
  position: [number, number, number];
  rotation: number;
  /** A member array copy (v81): its index, 1 and up; absent on the member itself. */
  copy?: number;
}

/**
 * One placement per drawn array copy of a solid (v81, see `memberArrayOffsets`):
 * each copy's offset is laid in the solid's stored frame, then carried by the
 * instance's plan rotation. A solid without an array yields its one placement
 * unchanged; a count of 0 yields none.
 */
const arrayCopies = <P extends { position: [number, number, number]; rotation: number; copy?: number }>(
  m: SceneModel,
  memberId: Id,
  table: Group['variables'] | SceneModel['variables'],
  base: P,
): P[] => {
  if (!m.memberArrays?.[memberId]) return [base];
  const c = Math.cos(base.rotation); // the instance rotation is in radians
  const s = Math.sin(base.rotation);
  return memberArrayOffsets(m, memberId, table).map(([dx, dy, dz], i) => ({
    ...base,
    position: [base.position[0] + c * dx - s * dy, base.position[1] + s * dx + c * dy, base.position[2] + dz],
    ...(i > 0 ? { copy: i } : {}),
  }));
};

/**
 * How far an instance raises a member solid (mm): from the storey the member
 * was drawn on, baked into its mesh, to the storey the instance stands on.
 * Every view that places a member's body reads it: 3D, sections, the plan cut.
 */
export const instanceLift = (m: SceneModel, g: Pick<Group, 'levelId'>, member: { levelId?: Id }): number => {
  const elev = (levelId?: Id): number => m.levels[levelId ?? LEVEL_0_ID]?.elevation ?? 0;
  return elev(g.levelId) - elev(member.levelId);
};

/**
 * One {@link SolidPlacement} per drawn solid: every ungrouped extrusion once at
 * identity, plus every solid **member once per instance** that places it — so a
 * component dropped on three storeys yields three placements of each member, each
 * under its instance's transform and at its instance's storey height. This is the
 * pure core of `Extrusions3D`'s render loop (the mesh + material + hidden-layer
 * filter stay in the component). Boolean targets/operators are included here and
 * filtered by the caller (they're drawn by `BooleanSolids3D`).
 */
export const solidPlacements = (m: SceneModel): SolidPlacement[] => {
  const grouped = new Set<Id>();
  for (const g of Object.values(m.groups)) for (const id of defMemberIds(m, g)) grouped.add(id);

  const out: SolidPlacement[] = [];
  // Top-level (ungrouped) solids: drawn in world at their own baked level Z.
  for (const id of Object.keys(m.extrusions)) {
    if (!grouped.has(id))
      out.push(...arrayCopies(m, id, m.variables, { extrusionId: id, groupId: null, position: [0, 0, 0], rotation: 0 }));
  }
  // Each instance places its def's solid members under its transform + storey Z.
  for (const g of Object.values(m.groups)) {
    for (const id of defMemberIds(m, g)) {
      const member = m.extrusions[id];
      if (!member) continue; // open-path members carry no solid body
      const zShift = instanceLift(m, g, member);
      out.push(
        ...arrayCopies(m, id, g.variables, {
          extrusionId: id,
          groupId: g.id,
          position: [g.transform.position[0], g.transform.position[1], zShift],
          rotation: g.transform.rotation,
        }),
      );
    }
  }
  return out;
};

/** Where to draw one revolve in the 3D scene — the {@link SolidPlacement} analogue
 *  for lathe bodies (see {@link revolvePlacements}). */
export interface RevolvePlacement {
  revolveId: Id;
  groupId: Id | null;
  position: [number, number, number];
  rotation: number;
  /** A member array copy (v81): its index, 1 and up; absent on the member itself. */
  copy?: number;
}

/**
 * One {@link RevolvePlacement} per drawn revolve: every ungrouped revolve once at
 * identity, plus every revolve **member once per instance** that places it — under
 * that instance's plan transform and storey Z. The revolve's per-section meshes are
 * built in the stored (def-local for a member) frame, so this placement carries the
 * instance transform, exactly like {@link solidPlacements} does for extrusions.
 */
export const revolvePlacements = (m: SceneModel): RevolvePlacement[] => {
  const grouped = new Set<Id>();
  for (const g of Object.values(m.groups)) for (const id of defMemberIds(m, g)) grouped.add(id);

  const out: RevolvePlacement[] = [];
  for (const id of Object.keys(m.revolves)) {
    if (!grouped.has(id))
      out.push(...arrayCopies(m, id, m.variables, { revolveId: id, groupId: null, position: [0, 0, 0], rotation: 0 }));
  }
  for (const g of Object.values(m.groups)) {
    for (const id of defMemberIds(m, g)) {
      const member = m.revolves[id];
      if (!member) continue;
      const zShift = instanceLift(m, g, member);
      out.push(
        ...arrayCopies(m, id, g.variables, {
          revolveId: id,
          groupId: g.id,
          position: [g.transform.position[0], g.transform.position[1], zShift],
          rotation: g.transform.rotation,
        }),
      );
    }
  }
  return out;
};
