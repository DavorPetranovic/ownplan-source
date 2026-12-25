/**
 * Reverse lookups through the shared deps index (incremental scale, stage 5),
 * each with the table scan it replaces as its fallback.
 *
 * On a sealed table (a model the store holds, or a frozen one) a lookup reads
 * the index and returns, in the same order, exactly what the scan returns: a
 * "first match" is the first in the table's key order, a filtered list keeps
 * table order. On any other table (a draft, a model being edited in place) it
 * scans as before. tests/depsIndex.test.ts checks both paths agree on every
 * key of the stress models.
 *
 * Imports types and the index only, so every core module can use it.
 */
import type {
  ComponentDef,
  Extrusion,
  FilledRegion,
  Group,
  Id,
  Link,
  RevolveSolid,
  SceneModel,
  SolidOp,
  Terrain,
  TerrainRegion,
  TextAnno,
  HostedOpening,
  WallOpening,
} from '../types';
import { isHostedOpening } from '../types';
import { firstInTableOrder, inTableOrder, relationIds } from './depsIndex';
import {
  ANNOTATIONS_BY_BOX_PROFILE,
  DEFS_BY_MEMBER,
  EXTRUSIONS_BY_PROFILE,
  FILLED_REGIONS_BY_PROFILE,
  GROUPS_BY_DEF,
  LINKS_BY_DEPENDENT,
  LINKS_BY_DISTANCE_PARAMETER,
  LINKS_BY_REFERENCE,
  OPENINGS_BY_WALL,
  REVOLVES_BY_SECTION_PROFILE,
  SOLID_OPS_BY_OPERATOR,
  SOLID_OPS_BY_TARGET,
  TERRAINS_BY_OUTLINE,
} from './relations';

type Table<T> = Record<string, T>;

/** The extrusion owning a profile (outer or hole), first in table order; undefined = none. */
export const extrusionOwningProfile = (m: SceneModel, profileId: Id): Extrusion | undefined => {
  const ids = relationIds(m, EXTRUSIONS_BY_PROFILE, profileId);
  if (ids === null)
    return Object.values(m.extrusions).find((ex) => ex.outerProfileId === profileId || ex.holeProfileIds.includes(profileId));
  const id = firstInTableOrder(m.extrusions, ids);
  return id === undefined ? undefined : m.extrusions[id];
};

/** The filled region owning a profile (outer or hole), first in table order; undefined = none. */
export const filledRegionOwningProfile = (m: SceneModel, profileId: Id): FilledRegion | undefined => {
  const ids = relationIds(m, FILLED_REGIONS_BY_PROFILE, profileId);
  if (ids === null)
    return Object.values(m.filledRegions).find((fr) => fr.outerProfileId === profileId || fr.holeProfileIds.includes(profileId));
  const id = firstInTableOrder(m.filledRegions, ids);
  return id === undefined ? undefined : m.filledRegions[id];
};

/** The text note whose box (v112) a profile outlines, first in table order; undefined = none. */
export const textOwningProfile = (m: SceneModel, profileId: Id): TextAnno | undefined => {
  const ids = relationIds(m, ANNOTATIONS_BY_BOX_PROFILE, profileId);
  if (ids === null)
    return Object.values(m.annotations).find((a): a is TextAnno => a.kind === 'text' && a.boxProfileId === profileId);
  const id = firstInTableOrder(m.annotations, ids);
  return id === undefined ? undefined : (m.annotations[id] as TextAnno);
};

const regionOutlining = (terrain: Terrain, profileId: Id): TerrainRegion | undefined => {
  for (const region of Object.values(terrain.regions ?? {})) if (region.outlineProfileId === profileId) return region;
  return undefined;
};

/** The terrain and region whose outline a profile is, first in table order; undefined = none. */
export const terrainRegionOwningProfile = (
  m: SceneModel,
  profileId: Id,
): { terrain: Terrain; region: TerrainRegion } | undefined => {
  const ids = relationIds(m, TERRAINS_BY_OUTLINE, profileId);
  if (ids === null) {
    for (const terrain of Object.values(m.terrains)) {
      const region = regionOutlining(terrain, profileId);
      if (region) return { terrain, region };
    }
    return undefined;
  }
  const id = firstInTableOrder(m.terrains, ids);
  const terrain = id === undefined ? undefined : m.terrains[id];
  const region = terrain && regionOutlining(terrain, profileId);
  return terrain && region ? { terrain, region } : undefined;
};

/** The revolve with a section on a profile, first in table order; undefined = none. */
export const revolveOwningProfile = (m: SceneModel, profileId: Id): RevolveSolid | undefined => {
  const ids = relationIds(m, REVOLVES_BY_SECTION_PROFILE, profileId);
  if (ids === null) return Object.values(m.revolves).find((r) => r.sections.some((s) => s.profileId === profileId));
  const id = firstInTableOrder(m.revolves, ids);
  return id === undefined ? undefined : m.revolves[id];
};

/** Every group placing a definition, in table order. */
export const groupsPlacingDef = (m: SceneModel, defId: Id): Group[] => {
  const ids = relationIds(m, GROUPS_BY_DEF, defId);
  if (ids === null) return Object.values(m.groups).filter((g) => g.defId === defId);
  return inTableOrder(m.groups, ids).map((id) => m.groups[id]);
};

/** Ids of the groups whose definition lists `memberId` (unordered), or null on an unsealed model. */
const groupIdsOfMember = (m: SceneModel, memberId: Id): string[] | null => {
  const defs = relationIds(m, DEFS_BY_MEMBER, memberId);
  if (defs === null) return null;
  const out: string[] = [];
  for (const defId of defs) {
    const gs = relationIds(m, GROUPS_BY_DEF, defId);
    if (gs === null) return null;
    for (const g of gs) out.push(g);
  }
  return out;
};

const memberIdsOf = (m: SceneModel, g: Group): Id[] => (m.componentDefs as Table<ComponentDef>)[g.defId]?.memberIds ?? [];

/** The first group (table order) whose definition lists a member; undefined = none. */
export const firstGroupOfMember = (m: SceneModel, memberId: Id): Group | undefined => {
  const ids = groupIdsOfMember(m, memberId);
  if (ids === null) return Object.values(m.groups).find((g) => memberIdsOf(m, g).includes(memberId));
  const id = firstInTableOrder(m.groups, ids);
  return id === undefined ? undefined : m.groups[id];
};

/**
 * Whether some group's definition lists `id`, through the index; null on an
 * unsealed model (the caller keeps its own check).
 */
export const isGroupMemberIndexed = (m: SceneModel, id: Id): boolean | null => {
  const ids = groupIdsOfMember(m, id);
  return ids === null ? null : ids.length > 0;
};

/** The openings hosted on a wall, in table order (a free opening is on none). */
export const openingsOnWall = (m: SceneModel, wallId: Id): HostedOpening[] => {
  const ids = relationIds(m, OPENINGS_BY_WALL, wallId);
  const isOn = (o: WallOpening): o is HostedOpening => isHostedOpening(o) && o.wallId === wallId;
  if (ids === null) return Object.values(m.openings ?? {}).filter(isOn);
  const table = m.openings ?? {};
  return inTableOrder(table, ids).map((id) => table[id]).filter(isOn);
};

/** The solid ops targeting a solid, in table order. */
export const solidOpsTargeting = (m: SceneModel, solidId: Id): SolidOp[] => {
  const ids = relationIds(m, SOLID_OPS_BY_TARGET, solidId);
  if (ids === null) return Object.values(m.solidOps).filter((op) => op.targetId === solidId);
  return inTableOrder(m.solidOps, ids).map((id) => m.solidOps[id]);
};

/** Whether a solid is the target of any solid op. */
export const isSolidOpTarget = (m: SceneModel, solidId: Id): boolean => {
  const ids = relationIds(m, SOLID_OPS_BY_TARGET, solidId);
  return ids === null ? Object.values(m.solidOps).some((op) => op.targetId === solidId) : ids.length > 0;
};

/** Whether a solid is an operator of any solid op. */
export const isSolidOpOperator = (m: SceneModel, solidId: Id): boolean => {
  const ids = relationIds(m, SOLID_OPS_BY_OPERATOR, solidId);
  return ids === null ? Object.values(m.solidOps).some((op) => op.operatorIds.includes(solidId)) : ids.length > 0;
};

/** The links whose reference edge is `edgeId`, in table order. */
export const linksWithReference = (m: SceneModel, edgeId: Id): Link[] => {
  const ids = relationIds(m, LINKS_BY_REFERENCE, edgeId);
  if (ids === null) return Object.values(m.links).filter((l) => l.referenceEdgeId === edgeId);
  return inTableOrder(m.links, ids).map((id) => m.links[id]);
};

/** The links using a parameter for their distance, in table order. */
export const linksWithDistanceParameter = (m: SceneModel, parameterId: Id): Link[] => {
  const ids = relationIds(m, LINKS_BY_DISTANCE_PARAMETER, parameterId);
  if (ids === null) return Object.values(m.links).filter((l) => l.distanceParameterId === parameterId);
  return inTableOrder(m.links, ids).map((id) => m.links[id]);
};

/** Whether an edge is the dependent of a link other than a vertex link. */
export const isEdgeLinkDependent = (m: SceneModel, edgeId: Id): boolean => {
  const ids = relationIds(m, LINKS_BY_DEPENDENT, edgeId);
  if (ids === null) return Object.values(m.links).some((l) => l.type !== 'vertexOffset' && l.dependentEdgeId === edgeId);
  return ids.some((id) => m.links[id].type !== 'vertexOffset');
};
