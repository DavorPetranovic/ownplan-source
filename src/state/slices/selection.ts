/**
 * Selection slice: the click / marquee / Shift-toggle selection machinery
 * (edges live in `selectedEdgeIds`; every other whole-unit kind in
 * `multiSelection` — see `AppState`'s "selection / palette" comment block),
 * `currentSelectionRefs` (folds it all into one {@link SelectionRefs} bundle
 * for Move/Rotate/Mirror), and the deletion actions (`deleteEdge`,
 * `deleteExtrusion`, `deleteSelection`) that share the private
 * `remove*FromModel` helpers below.
 *
 * `selectAnnotation` lives here too (not in `annotations.ts`): like
 * `selectWall`/`selectGroup` in their own domain slices, it's a plain
 * "select this as a unit" setter, but annotations.ts is an existing slice file
 * out of scope for this refactor, so it stays
 * alongside the rest of the generic selection setters.
 */
import {
  type SceneModel,
  type Id,
  type RectSelection,
  type SelectionRefs,
  extrusionEdgeIds,
  groupEdgeIds,
  defMemberIds,
  detachMemberFromDefs,
  filledRegionEdgeIds,
  instancesOfDef,
  pruneImportedModelDefs,
  pruneSolidOps,
  releaseWallsFromRoof,
  removeTextBox,
} from '@core/index';
import type { AppState, SelectedKind, SelectedRef } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { SELECTION_TABLE, selectedUnits, shiftCarriedRefs, unitSlotPatch, type UnitField } from '../selectionTable';
import { pruneOpeningTypes } from './openingTypes';


type SelectionSlice = Pick<
  AppState,
  | 'selection'
  | 'select'
  | UnitField
  | 'selectedEdgeIds'
  | 'selectedVertex'
  | 'multiSelection'
  | 'wallNodePickId'
  | 'selectEdge'
  | 'selectEdges'
  | 'selectEntities'
  | 'toggleInSelection'
  | 'clearSelection'
  | 'selectLink'
  | 'currentSelectionRefs'
  | 'selectAnnotation'
  | 'deleteEdge'
  | 'deleteExtrusion'
  | 'setFilledRegionFill'
  | 'setFilledRegionLevel'
  | 'renameFilledRegion'
  | 'deleteSelection'
>;

/**
 * Removes one or more edges from a model in place: drops the edges, prunes them
 * from every profile's `edgeIds`, and deletes any link that references them.
 * Shared by `deleteEdge` (single) and `deleteSelection` (multi) so both stay in
 * one undo step.
 */
const removeEdgesFromModel = (m: SceneModel, edgeIds: Id[]): SceneModel => {
  const remove = new Set(edgeIds);
  for (const id of remove) delete m.edges[id];
  const droppedProfiles: Id[] = [];
  for (const [pid, profile] of Object.entries(m.profiles)) {
    profile.edgeIds = profile.edgeIds.filter((id) => !remove.has(id));
    // A standalone open path with all its edges gone is cruft (no extrusion owns
    // it to be cleaned up with). Closed profiles are left for the extrusion path.
    if (profile.type === 'openPath' && profile.edgeIds.length === 0) {
      delete m.profiles[pid];
      droppedProfiles.push(pid);
    }
  }
  // A dropped open path may have been a component member — keep the defs valid.
  if (droppedProfiles.length > 0) {
    const dropped = new Set(droppedProfiles);
    for (const d of Object.values(m.componentDefs)) {
      d.memberIds = d.memberIds.filter((id) => !dropped.has(id));
    }
  }
  for (const [lid, link] of Object.entries(m.links)) {
    if (remove.has(link.referenceEdgeId) || remove.has(link.dependentEdgeId)) {
      delete m.links[lid];
    }
  }
  return m;
};

/**
 * Remove a single extrusion in place: its edges (with any links), its outer +
 * hole profiles, the extrusion record, and its membership in any group. Used to
 * delete a solid selected by its face.
 */
const removeExtrusionFromModel = (m: SceneModel, extrusionId: Id): SceneModel => {
  const ex = m.extrusions[extrusionId];
  if (!ex) return m;
  removeEdgesFromModel(m, extrusionEdgeIds(m, extrusionId));
  for (const pid of [ex.outerProfileId, ...ex.holeProfileIds]) delete m.profiles[pid];
  delete m.extrusions[extrusionId];
  for (const d of Object.values(m.componentDefs)) {
    d.memberIds = d.memberIds.filter((id) => id !== extrusionId);
  }
  // Drop / repair any solid op that referenced this solid as a target or operator.
  pruneSolidOps(m);
  return m;
};

/**
 * Remove a filled region in place: its outline edges (with any links), its outer +
 * hole profiles, and the record. Mirrors `removeExtrusionFromModel` (a filled
 * region is an extrusion's 2D profile twin).
 */
const removeFilledRegionFromModel = (m: SceneModel, id: Id): SceneModel => {
  const fr = m.filledRegions[id];
  if (!fr) return m;
  removeEdgesFromModel(m, filledRegionEdgeIds(m, id));
  for (const pid of [fr.outerProfileId, ...fr.holeProfileIds]) delete m.profiles[pid];
  delete m.filledRegions[id];
  return m;
};

/**
 * Remove a whole group from a model in place: drops every member (with its
 * edges, profiles, and links) then deletes the group itself. A solid member
 * drops its profiles + extrusion record; an open-path member drops its profile.
 * Used by `deleteSelection` when a group is selected as a unit.
 */
export const removeGroupFromModel = (m: SceneModel, groupId: Id): SceneModel => {
  const group = m.groups[groupId];
  if (!group) return m;
  // Deleting one instance of a shared def must not free the geometry the other
  // instances still render: drop just this instance, leaving the def + members.
  if (instancesOfDef(m, group.defId).length > 1) {
    delete m.groups[groupId];
    return m;
  }
  const members = defMemberIds(m, group);
  const defId = group.defId;
  removeEdgesFromModel(m, groupEdgeIds(m, groupId));
  for (const id of members) {
    const ex = m.extrusions[id];
    if (ex) {
      for (const pid of [ex.outerProfileId, ...ex.holeProfileIds]) delete m.profiles[pid];
      delete m.extrusions[id];
    } else {
      delete m.profiles[id]; // open-path member: drop its (now edge-less) profile
    }
  }
  delete m.groups[groupId];
  // Drop the definition once no other instance references it (single-instance today).
  if (defId && !Object.values(m.groups).some((g) => g.defId === defId)) delete m.componentDefs[defId];
  // A deleted member solid may have been an op target/operator — clean up.
  pruneSolidOps(m);
  return m;
};

/**
 * Remove the multi-selected doors and windows, stairs (with the railings on
 * them), beams and columns, rooms, roofs (their walls get their own tops back)
 * railings, free forms, plants, planting areas and lamps, in place, as the kinds' own delete actions do.
 */
const removeUnitsFromModel = (m: SceneModel, refs: SelectedRef[]): void => {
  const ids = (kind: SelectedKind) => refs.filter((r) => r.kind === kind).map((r) => r.id);
  for (const id of ids('opening')) delete m.openings?.[id];
  const stairs = new Set(ids('stair'));
  for (const id of stairs) delete m.stairs?.[id];
  for (const r of Object.values(m.railings ?? {}))
    if (r.host?.kind === 'stair' && stairs.has(r.host.stairId)) delete m.railings![r.id];
  for (const id of ids('railing')) delete m.railings?.[id];
  for (const id of ids('freeform')) delete m.freeforms?.[id];
  for (const id of ids('plant')) delete m.plants?.[id];
  for (const id of ids('plantingArea')) delete m.plantingAreas?.[id];
  for (const id of ids('lamp')) delete m.lamps?.[id];
  for (const id of ids('structural')) delete m.structuralMembers?.[id];
  for (const id of ids('room')) delete m.rooms?.[id];
  const roofs = ids('roof');
  for (const id of roofs) {
    delete m.roofs?.[id];
    releaseWallsFromRoof(m, id);
  }
  if (roofs.length || refs.some((r) => r.kind === 'opening')) pruneOpeningTypes(m);
};

/**
 * The mirror fields the shared model sweep in `deleteSelection` deletes, one per
 * selection-table row with `deleteBy: 'sweep'` (tests/selectionTable.test.ts
 * pins the match). A new kind deletes through its own `remove` instead.
 */
export const SWEEP_DELETE_FIELDS: readonly UnitField[] = [
  'selectedLinkId',
  'selectedGroupId',
  'selectedExtrusionId',
  'selectedRevolveId',
  'selectedImportedModelId',
  'selectedTerrainId',
  'selectedWallId',
  'selectedAnnotationId',
  'selectedFilledRegionId',
];

/**
 * Where each multi-selection kind sits in a box result (`RectSelection`) and in
 * the Move / Rotate / Mirror / Copy refs (`SelectionRefs`): the same key in both.
 */
export const SELECTED_KIND_KEY = {
  group: 'groupIds',
  wall: 'wallIds',
  extrusion: 'extrusionIds',
  terrain: 'terrainIds',
  annotation: 'annotationIds',
  filledRegion: 'filledRegionIds',
  revolve: 'revolveIds',
  importedModel: 'importedModelIds',
  opening: 'openingIds',
  stair: 'stairIds',
  structural: 'structuralIds',
  room: 'roomIds',
  roof: 'roofIds',
  railing: 'railingIds',
  freeform: 'freeformIds',
  plant: 'plantIds',
  plantingArea: 'plantingAreaIds',
  lamp: 'lampIds',
} as const satisfies Record<SelectedKind, keyof RectSelection & keyof SelectionRefs>;

const SELECTED_KINDS = Object.keys(SELECTED_KIND_KEY) as SelectedKind[];

export const createSelectionSlice: StoreSlice<SelectionSlice> = (set, get, commit) => ({
  ...clearedSelection(),

  select: (kind, id) => set(id ? { ...clearedSelection(), ...unitSlotPatch(kind, id) } : { ...clearedSelection() }),

  selectEdge: (edgeId, additive) => {
    const { selectedEdgeIds } = get();
    if (!additive) {
      set({ ...clearedSelection(), selectedEdgeIds: [edgeId] });
      return;
    }
    const next = selectedEdgeIds.includes(edgeId)
      ? selectedEdgeIds.filter((id) => id !== edgeId)
      : [...selectedEdgeIds, edgeId];
    set({ ...clearedSelection(), selectedEdgeIds: next });
  },

  selectEdges: (edgeIds, additive) => {
    const { selectedEdgeIds } = get();
    const next = additive ? [...new Set([...selectedEdgeIds, ...edgeIds])] : edgeIds;
    set({ ...clearedSelection(), selectedEdgeIds: next });
  },

  selectEntities: (sel: RectSelection, additive) => {
    // Flatten the new box result into object refs (edges are kept separate).
    const refs: SelectedRef[] = SELECTED_KINDS.flatMap((kind) =>
      (sel[SELECTED_KIND_KEY[kind]] ?? []).map((id): SelectedRef => ({ kind, id })),
    );
    const s = get();
    // Shift extends: fold any current selection (multi + single-id slots) in first.
    const carriedObjects: SelectedRef[] = [];
    const carriedEdges: Id[] = [];
    if (additive) {
      carriedObjects.push(...s.multiSelection, ...shiftCarriedRefs(s));
      carriedEdges.push(...s.selectedEdgeIds);
    }
    // De-dupe objects by kind+id; edges by id.
    const seen = new Set<string>();
    const objects: SelectedRef[] = [];
    for (const r of [...carriedObjects, ...refs]) {
      const key = `${r.kind}:${r.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      objects.push(r);
    }
    const edgeIds = [...new Set([...carriedEdges, ...sel.edgeIds])];
    set({ ...clearedSelection(), selectedEdgeIds: edgeIds, multiSelection: objects, palette: null });
  },

  toggleInSelection: (ref, at) => {
    const s = get();
    // Fold the current selection (single-id slots + any multi-selection) into a
    // unified set so Shift+click on a second kind extends rather than replaces.
    const edges = new Set(s.selectedEdgeIds);
    const objects: SelectedRef[] = [...s.multiSelection];
    const has = (kind: SelectedKind, id: Id) => objects.some((r) => r.kind === kind && r.id === id);
    const carry = (kind: SelectedKind, id: Id | null) => {
      if (id && !has(kind, id)) objects.push({ kind, id });
    };
    for (const r of shiftCarriedRefs(s)) carry(r.kind, r.id);
    // Toggle the clicked element in/out.
    if (ref.kind === 'edge') {
      if (edges.has(ref.id)) edges.delete(ref.id);
      else edges.add(ref.id);
    } else {
      const i = objects.findIndex((r) => r.kind === ref.kind && r.id === ref.id);
      if (i >= 0) objects.splice(i, 1);
      else objects.push({ kind: ref.kind, id: ref.id });
    }
    // Keep the action palette alive while Shift-building a selection (it used to
    // vanish on the 2nd click — dev note): reopen the selection palette at the
    // click, exactly like a marquee box-select does. Toggling the last element
    // out leaves nothing to act on, so the palette closes.
    const nonEmpty = edges.size > 0 || objects.length > 0;
    set({
      ...clearedSelection(),
      selectedEdgeIds: [...edges],
      multiSelection: objects,
      palette: at && nonEmpty ? { target: { kind: 'selection' }, x: at.x, y: at.y } : null,
    });
  },

  clearSelection: () =>
    set({ ...clearedSelection(), palette: null, linkSourceId: null, glueSource: null, solidOpDraft: null, glueSourceInferSeg: false, alignDim: null }),
  selectLink: (linkId) => set({ ...clearedSelection(), ...(linkId ? unitSlotPatch('link', linkId) : {}) }),

  currentSelectionRefs: () => {
    const s = get();
    const refs: SelectionRefs = {
      edgeIds: [...new Set(s.selectedEdgeIds)],
      extrusionIds: [],
      revolveIds: [],
      wallIds: [],
      terrainIds: [],
      groupIds: [],
      annotationIds: [],
      filledRegionIds: [],
    };
    const bucket = (kind: SelectedKind): Id[] => (refs[SELECTED_KIND_KEY[kind]] ??= []);
    // Fold the multi-selection plus any single-object slots into the buckets.
    const add = (kind: SelectedKind, id: Id | null) => {
      if (id && !bucket(kind).includes(id)) bucket(kind).push(id);
    };
    for (const r of s.multiSelection) add(r.kind, r.id);
    for (const u of selectedUnits(s)) {
      const multiKind = SELECTION_TABLE.find((e) => e.kind === u.kind)?.multiKind;
      if (multiKind) add(multiKind, u.id);
    }
    return refs;
  },

  deleteEdge: (edgeId) => {
    commit((m) => removeEdgesFromModel(m, [edgeId]));
    set({ selectedEdgeIds: [], palette: null, linkSourceId: null });
  },

  deleteExtrusion: (extrusionId) => {
    commit((m) => removeExtrusionFromModel(m, extrusionId));
    set({ selectedExtrusionId: null, selectedTerrainId: null, palette: null, linkSourceId: null });
  },

  setFilledRegionFill: (id, fillId) =>
    commit((m) => {
      const fr = m.filledRegions[id];
      if (fr) {
        if (fillId) fr.fillId = fillId;
        else delete fr.fillId;
      }
      return m;
    }),

  setFilledRegionLevel: (id, levelId) =>
    commit((m) => {
      const fr = m.filledRegions[id];
      if (fr) fr.levelId = levelId;
      return m;
    }),

  renameFilledRegion: (id, name) =>
    commit((m) => {
      const fr = m.filledRegions[id];
      if (fr) fr.name = name;
      return m;
    }),

  deleteSelection: () => {
    const s0 = get();
    const { selectedEdgeIds, selectedLinkId, selectedGroupId, selectedExtrusionId, selectedRevolveId, selectedImportedModelId, selectedTerrainId, selectedWallId, selectedAnnotationId, selectedFilledRegionId, multiSelection } = s0;
    // A kind with its own delete action (a door / window, a stair, a beam or
    // column, a plan region, a section marker, see the selection table) is
    // selected alone: delete it through that action, as one undo step.
    const own = selectedUnits(s0).filter((u) => SELECTION_TABLE.find((e) => e.kind === u.kind)?.deleteBy === 'own');
    if (own.length) {
      for (const u of own) SELECTION_TABLE.find((e) => e.kind === u.kind)!.remove!(get(), u.id);
      set({ ...clearedSelection(), palette: null, linkSourceId: null });
      return;
    }
    if (selectedEdgeIds.length === 0 && !SWEEP_DELETE_FIELDS.some((f) => s0[f]) && multiSelection.length === 0) return;
    // Fold the single-id slots into one per-kind set so a marquee selection and
    // a single-click selection delete through the same path.
    const idsOf = (kind: SelectedKind): Id[] => multiSelection.filter((r) => r.kind === kind).map((r) => r.id);
    const groupIds = new Set([...idsOf('group'), ...(selectedGroupId ? [selectedGroupId] : [])]);
    const extrusionIds = new Set([...idsOf('extrusion'), ...(selectedExtrusionId ? [selectedExtrusionId] : [])]);
    const terrainIds = new Set([...idsOf('terrain'), ...(selectedTerrainId ? [selectedTerrainId] : [])]);
    const wallIds = new Set([...idsOf('wall'), ...(selectedWallId ? [selectedWallId] : [])]);
    const annotationIds = new Set([...idsOf('annotation'), ...(selectedAnnotationId ? [selectedAnnotationId] : [])]);
    const filledRegionIds = new Set([...idsOf('filledRegion'), ...(selectedFilledRegionId ? [selectedFilledRegionId] : [])]);
    const revolveIds = new Set([...idsOf('revolve'), ...(selectedRevolveId ? [selectedRevolveId] : [])]);
    const importedIds = new Set([...idsOf('importedModel'), ...(selectedImportedModelId ? [selectedImportedModelId] : [])]);
    // A stair's editor closes before the stair goes (deleteStair does the same).
    for (const id of idsOf('stair')) get().closeStairEditor(id);
    commit((m) => {
      if (selectedEdgeIds.length > 0) removeEdgesFromModel(m, selectedEdgeIds);
      if (selectedLinkId) delete m.links[selectedLinkId];
      for (const id of groupIds) removeGroupFromModel(m, id);
      for (const id of extrusionIds) removeExtrusionFromModel(m, id);
      for (const id of revolveIds) {
        delete m.revolves[id];
        detachMemberFromDefs(m, id); // drop it from any group it belonged to
      }
      // Imported models are top-level only — no group/def membership to detach.
      for (const id of importedIds) delete m.importedModels[id];
      if (importedIds.size) pruneImportedModelDefs(m); // last placement gone → its heavy def goes too
      for (const id of terrainIds) delete m.terrains[id];
      for (const id of wallIds) delete m.walls[id];
      for (const id of annotationIds) {
        removeTextBox(m, id); // a text box's outline (v112) goes with its note
        delete m.annotations[id];
      }
      for (const id of filledRegionIds) removeFilledRegionFromModel(m, id);
      removeUnitsFromModel(m, multiSelection);
      pruneSolidOps(m); // a deleted revolve may have been a boolean op target/operator
      return m;
    });
    set({ ...clearedSelection(), palette: null, linkSourceId: null });
  },

  // A placed annotation (text note) selected as a unit. Clears every other
  // selection kind; passing null just clears (mirrors `selectGroup`).
  selectAnnotation: (id) =>
    set(id ? { ...clearedSelection(), ...unitSlotPatch('annotation', id), palette: null } : { ...clearedSelection() }),
});
