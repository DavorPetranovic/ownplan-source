/**
 * Resolve a raw editor selection (edge ids + a picked solid/terrain) to the
 * distinct top-level **entities** it touches: solids (extrusions), open paths
 * (standalone polylines), and terrains. Shared by "group the selection" and the
 * selection-settings panel so both agree on what's selected and which settings
 * the elements have in common. Pure (model in, ids out).
 */
import { isFreeOpening, type SceneModel, type Id, type LevelVisible, type RenovationStatus } from './types';
import { extrusionOfProfile } from './group';
import { stackRefOf, type StackRef } from './view/annoStack';

export interface SelectionInput {
  edgeIds: readonly Id[];
  extrusionId?: Id | null;
  revolveId?: Id | null;
  terrainId?: Id | null;
}

export interface SelectionTargets {
  /** Distinct solids in the selection (picked by face, or owning a selected edge). */
  extrusionIds: Id[];
  /** Distinct revolves (lathe solids) in the selection. */
  revolveIds: Id[];
  /** Distinct open-path profiles owning a selected edge. */
  openPathIds: Id[];
  /** Distinct terrains in the selection. */
  terrainIds: Id[];
}

export const resolveSelectionTargets = (m: SceneModel, input: SelectionInput): SelectionTargets => {
  const extrusions = new Set<Id>();
  const revolves = new Set<Id>();
  const openPaths = new Set<Id>();
  const terrains = new Set<Id>();

  if (input.extrusionId) extrusions.add(input.extrusionId);
  if (input.revolveId) revolves.add(input.revolveId);
  if (input.terrainId) terrains.add(input.terrainId);

  for (const edgeId of input.edgeIds) {
    const edge = m.edges[edgeId];
    if (!edge?.profileId) continue;
    const owner = extrusionOfProfile(m, edge.profileId);
    if (owner) extrusions.add(owner);
    else if (m.profiles[edge.profileId]?.type === 'openPath') openPaths.add(edge.profileId);
  }

  return { extrusionIds: [...extrusions], revolveIds: [...revolves], openPathIds: [...openPaths], terrainIds: [...terrains] };
};

/** The groupable members in a selection: solids (extrusions + revolves) + open paths
 *  (terrains excluded for now). */
export const groupableMemberIds = (m: SceneModel, input: SelectionInput): Id[] => {
  const { extrusionIds, revolveIds, openPathIds } = resolveSelectionTargets(m, input);
  return [...extrusionIds, ...revolveIds, ...openPathIds];
};

/** One member of a marquee multi-selection (kind + id), as the store stores them. */
export interface SelectionRef {
  kind: string;
  id: Id;
}

/** A full editor selection: the single-pick fields **plus** the marquee set. */
export interface FullSelectionInput extends SelectionInput {
  wallId?: Id | null;
  groupId?: Id | null;
  annotationId?: Id | null;
  filledRegionId?: Id | null;
  importedModelId?: Id | null;
  /** A door or window picked as a unit (only a free one carries its own storey, layer and status). */
  openingId?: Id | null;
  multi?: readonly SelectionRef[];
}

/** Every distinct **placeable** element a selection touches, by kind. Unlike
 *  {@link resolveSelectionTargets} this also covers walls + groups and folds in
 *  the marquee multi-selection, so the storey-visibility actions/panels treat a
 *  single pick and a marquee uniformly. */
export interface PlaceableRefs {
  extrusionIds: Id[];
  revolveIds: Id[];
  wallIds: Id[];
  terrainIds: Id[];
  groupIds: Id[];
  openPathIds: Id[];
  /** First-class 2D filled regions (they carry the same storey-visibility shape). */
  filledRegionIds: Id[];
  /** Text notes (the only storey-bearing annotation kind). */
  textIds: Id[];
  /** Imported external 3D models (v61 — same storey-visibility shape). */
  importedModelIds: Id[];
  /**
   * Placed elements with a home storey, a layer and a renovation status but
   * no storey reach (span / all storeys): stairs, beams and columns, rooms,
   * roofs, railings, free forms, plants, planting areas and lamps. Marquee only (a single pick edits them in its own
   * panel). Left out of {@link placeableLevelEls} and {@link hasPlaceable},
   * which name what the storey reach controls write.
   */
  stairIds: Id[];
  structuralIds: Id[];
  roomIds: Id[];
  roofIds: Id[];
  railingIds: Id[];
  /**
   * Free doors and windows (v118): their own storey, layer and status, like
   * the kinds above. A hosted opening takes its wall's and is left out.
   */
  openingIds: Id[];
  freeformIds: Id[];
  plantIds: Id[];
  plantingAreaIds: Id[];
  lampIds: Id[];
}

export const resolvePlaceableRefs = (m: SceneModel, input: FullSelectionInput): PlaceableRefs => {
  const base = resolveSelectionTargets(m, input);
  const extrusions = new Set(base.extrusionIds);
  const revolves = new Set(base.revolveIds);
  const terrains = new Set(base.terrainIds);
  const openPaths = new Set(base.openPathIds);
  const walls = new Set<Id>();
  const groups = new Set<Id>();
  const filledRegions = new Set<Id>();
  const texts = new Set<Id>();
  // Only text notes are storey-bearing; other annotation kinds anchor to
  // geometry that already carries its own level.
  const addText = (id: Id): void => {
    if (m.annotations[id]?.kind === 'text') texts.add(id);
  };
  const importedModels = new Set<Id>();
  const units = {
    stair: new Set<Id>(),
    structural: new Set<Id>(),
    room: new Set<Id>(),
    roof: new Set<Id>(),
    railing: new Set<Id>(),
    freeform: new Set<Id>(),
    plant: new Set<Id>(),
    plantingArea: new Set<Id>(),
    lamp: new Set<Id>(),
  };
  const openings = new Set<Id>();
  const addOpening = (id: Id): void => {
    const o = m.openings?.[id];
    if (o && isFreeOpening(o)) openings.add(id);
  };
  if (input.openingId) addOpening(input.openingId);
  if (input.wallId) walls.add(input.wallId);
  if (input.groupId) groups.add(input.groupId);
  if (input.filledRegionId) filledRegions.add(input.filledRegionId);
  if (input.importedModelId) importedModels.add(input.importedModelId);
  if (input.annotationId) addText(input.annotationId);
  for (const r of input.multi ?? []) {
    if (r.kind === 'extrusion') extrusions.add(r.id);
    else if (r.kind === 'wall') walls.add(r.id);
    else if (r.kind === 'terrain') terrains.add(r.id);
    else if (r.kind === 'group') groups.add(r.id);
    else if (r.kind === 'filledRegion') filledRegions.add(r.id);
    else if (r.kind === 'annotation') addText(r.id);
    else if (r.kind === 'revolve') revolves.add(r.id);
    else if (r.kind === 'importedModel') importedModels.add(r.id);
    else if (r.kind === 'opening') addOpening(r.id);
    else if (r.kind in units) units[r.kind as keyof typeof units].add(r.id);
  }
  return {
    extrusionIds: [...extrusions],
    revolveIds: [...revolves],
    wallIds: [...walls],
    terrainIds: [...terrains],
    groupIds: [...groups],
    openPathIds: [...openPaths],
    filledRegionIds: [...filledRegions],
    textIds: [...texts],
    importedModelIds: [...importedModels],
    stairIds: [...units.stair],
    structuralIds: [...units.structural],
    roomIds: [...units.room],
    roofIds: [...units.roof],
    railingIds: [...units.railing],
    openingIds: [...openings],
    freeformIds: [...units.freeform],
    plantIds: [...units.plant],
    plantingAreaIds: [...units.plantingArea],
    lampIds: [...units.lamp],
  };
};

/**
 * The display-order elements a selection names (v106): its top-level
 * polylines, filled regions, plan text notes and plan dimensions, single
 * pick and marquee. Group members, construction lines and annotations on a
 * section are left out (they are not in the stack).
 */
export const selectionStackRefs = (m: SceneModel, input: FullSelectionInput): StackRef[] => {
  const refs = resolvePlaceableRefs(m, input);
  const out: StackRef[] = [];
  const seen = new Set<string>();
  const add = (r: StackRef | null): void => {
    if (!r || seen.has(`${r.kind}:${r.id}`)) return;
    seen.add(`${r.kind}:${r.id}`);
    out.push(r);
  };
  for (const id of refs.openPathIds) add(stackRefOf(m, 'polyline', id));
  for (const id of refs.filledRegionIds) add(stackRefOf(m, 'region', id));
  if (input.annotationId) add(stackRefOf(m, 'annotation', input.annotationId));
  for (const r of input.multi ?? []) if (r.kind === 'annotation') add(stackRefOf(m, 'annotation', r.id));
  return out;
};

/** What layer, renovation and storey assignment write on a placed element. */
export interface AssignableEl {
  levelId?: Id;
  layerId?: Id;
  renovation?: RenovationStatus;
}

/** The stairs, beams and columns, rooms, roofs, railings, free openings, free forms, plants, planting areas and lamps named by `refs` (live records of `m`). */
export const placedUnitEls = (m: SceneModel, refs: PlaceableRefs): AssignableEl[] => {
  const els: AssignableEl[] = [];
  for (const id of refs.stairIds) if (m.stairs?.[id]) els.push(m.stairs[id]);
  for (const id of refs.structuralIds) if (m.structuralMembers?.[id]) els.push(m.structuralMembers[id]);
  for (const id of refs.roomIds) if (m.rooms?.[id]) els.push(m.rooms[id]);
  for (const id of refs.roofIds) if (m.roofs?.[id]) els.push(m.roofs[id]);
  for (const id of refs.railingIds) if (m.railings?.[id]) els.push(m.railings[id]);
  for (const id of refs.openingIds) {
    const o = m.openings?.[id];
    if (o && isFreeOpening(o)) els.push(o);
  }
  for (const id of refs.freeformIds) if (m.freeforms?.[id]) els.push(m.freeforms[id]);
  for (const id of refs.plantIds) if (m.plants?.[id]) els.push(m.plants[id]);
  for (const id of refs.plantingAreaIds) if (m.plantingAreas?.[id]) els.push(m.plantingAreas[id]);
  for (const id of refs.lampIds) if (m.lamps?.[id]) els.push(m.lamps[id]);
  return els;
};

/** The placeable records (which all carry the {@link LevelVisible} shape) named by
 *  a {@link PlaceableRefs}. Open paths are `Profile`s; the rest are their own kind. */
export const placeableLevelEls = (m: SceneModel, refs: PlaceableRefs): LevelVisible[] => {
  const els: LevelVisible[] = [];
  for (const id of refs.extrusionIds) if (m.extrusions[id]) els.push(m.extrusions[id]);
  for (const id of refs.revolveIds) if (m.revolves[id]) els.push(m.revolves[id]);
  for (const id of refs.wallIds) if (m.walls[id]) els.push(m.walls[id]);
  for (const id of refs.terrainIds) if (m.terrains[id]) els.push(m.terrains[id]);
  for (const id of refs.groupIds) if (m.groups[id]) els.push(m.groups[id]);
  for (const id of refs.openPathIds) if (m.profiles[id]) els.push(m.profiles[id]);
  for (const id of refs.filledRegionIds) if (m.filledRegions[id]) els.push(m.filledRegions[id]);
  for (const id of refs.textIds) {
    const a = m.annotations[id];
    if (a?.kind === 'text') els.push(a);
  }
  for (const id of refs.importedModelIds) if (m.importedModels[id]) els.push(m.importedModels[id]);
  return els;
};

/** True when a selection contains at least one placeable (storey-bearing) element. */
export const hasPlaceable = (refs: PlaceableRefs): boolean =>
  refs.extrusionIds.length > 0 ||
  refs.revolveIds.length > 0 ||
  refs.wallIds.length > 0 ||
  refs.terrainIds.length > 0 ||
  refs.groupIds.length > 0 ||
  refs.openPathIds.length > 0 ||
  refs.filledRegionIds.length > 0 ||
  refs.textIds.length > 0 ||
  refs.importedModelIds.length > 0;
