/**
 * Renovation slice: statuses + filters.
 *
 * Two-part design, mirroring layers: filter/style *definitions* are model data
 * (persisted, undoable, CRUD via `commit`), while the **active** filter and the
 * **working status** for new elements are transient view state (`set`, not
 * undoable — like `activeLevelId` / `hiddenLayerIds`). A saved View carries a
 * `renovationFilterId` and restores it on activation (sheets slice).
 */
import {
  makeId,
  hasPlaceable,
  placedUnitEls,
  resolvePlaceableRefs,
  DEFAULT_RENO_FILTER_ID,
  type Id,
  type RenovationAware,
  clearViewSettingRefs,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type RenovationSlice = Pick<
  AppState,
  | 'activeRenovationFilterId'
  | 'setActiveRenovationFilter'
  | 'workingRenovationStatus'
  | 'setWorkingRenovationStatus'
  | 'addRenovationFilter'
  | 'updateRenovationFilter'
  | 'deleteRenovationFilter'
  | 'updateRenovationStyle'
  | 'assignSelectionRenovation'
>;

export const createRenovationSlice: StoreSlice<RenovationSlice> = (set, get, commit) => ({
  // null = no filtering: everything draws as authored (the pre-feature look).
  activeRenovationFilterId: null,
  workingRenovationStatus: 'existing',

  setActiveRenovationFilter: (filterId) => {
    if (filterId === null) set({ activeRenovationFilterId: null });
    else if (get().model.renovationFilters[filterId]) set({ activeRenovationFilterId: filterId });
  },

  setWorkingRenovationStatus: (status) => set({ workingRenovationStatus: status }),

  addRenovationFilter: (name) => {
    const id = makeId('renofilter');
    const trimmed = name?.trim() || `Filter ${Object.keys(get().model.renovationFilters).length + 1}`;
    commit((m) => {
      // New filters start from the default's mapping (a sensible "current state").
      const base = m.renovationFilters[DEFAULT_RENO_FILTER_ID]?.perStatus;
      m.renovationFilters[id] = {
        id,
        name: trimmed,
        perStatus: { ...(base ?? { existing: 'show', demolition: 'show', proposed: 'hide' }) },
      };
      return m;
    });
    return id;
  },

  updateRenovationFilter: (filterId, patch) =>
    commit((m) => {
      const f = m.renovationFilters[filterId];
      if (f) Object.assign(f, patch, { id: filterId });
      return m;
    }),

  deleteRenovationFilter: (filterId) => {
    if (filterId === DEFAULT_RENO_FILTER_ID) return; // the seeded default is undeletable
    if (!get().model.renovationFilters[filterId]) return;
    commit((m) => {
      // Unassign the filter from every view and view preset pointing at it
      // (absent = no filtering).
      clearViewSettingRefs(m, 'renovationFilterId', filterId);
      delete m.renovationFilters[filterId];
      return m;
    });
    // Drop the transient activation so the viewports fall back to "show all".
    if (get().activeRenovationFilterId === filterId) set({ activeRenovationFilterId: null });
  },

  updateRenovationStyle: (status, patch) =>
    commit((m) => {
      const next = { ...(m.renovationStyles[status] ?? {}), ...patch };
      // A null/undefined patch value clears the field (→ "as authored").
      for (const key of Object.keys(next) as (keyof typeof next)[]) {
        if (next[key] == null) delete next[key];
      }
      m.renovationStyles[status] = next;
      return m;
    }),

  // Assign a status across the whole selection (single pick + marquee) in one
  // undo step. Unlike the storey actions this also covers filled regions and
  // every annotation kind — a demo wall's dimensions go with it. `'existing'`
  // deletes the field (absent = existing keeps files lean).
  assignSelectionRenovation: (status) => {
    const s = get();
    const refs = resolvePlaceableRefs(s.model, {
      edgeIds: s.selectedEdgeIds,
      extrusionId: s.selectedExtrusionId,
      revolveId: s.selectedRevolveId,
      terrainId: s.selectedTerrainId,
      wallId: s.selectedWallId,
      groupId: s.selectedGroupId,
      annotationId: s.selectedAnnotationId,
      importedModelId: s.selectedImportedModelId,
      openingId: s.selectedOpeningId,
      multi: s.multiSelection,
    });
    const annotationIds = new Set<Id>();
    if (s.selectedAnnotationId && s.model.annotations[s.selectedAnnotationId])
      annotationIds.add(s.selectedAnnotationId);
    const filledRegionIds = new Set<Id>();
    if (s.selectedFilledRegionId) filledRegionIds.add(s.selectedFilledRegionId);
    for (const r of s.multiSelection) {
      if (r.kind === 'annotation') annotationIds.add(r.id);
      else if (r.kind === 'filledRegion') filledRegionIds.add(r.id);
    }
    if (!hasPlaceable(refs) && !placedUnitEls(s.model, refs).length && annotationIds.size === 0 && filledRegionIds.size === 0)
      return;
    commit((m) => {
      const put = (el: RenovationAware | undefined): void => {
        if (!el) return;
        if (status === 'existing') delete el.renovation;
        else el.renovation = status;
      };
      for (const id of refs.extrusionIds) put(m.extrusions[id]);
      for (const id of refs.revolveIds) put(m.revolves[id]);
      for (const id of refs.wallIds) put(m.walls[id]);
      for (const id of refs.terrainIds) put(m.terrains[id]);
      for (const id of refs.groupIds) put(m.groups[id]);
      for (const id of refs.openPathIds) put(m.profiles[id]);
      for (const id of refs.importedModelIds) put(m.importedModels[id]);
      for (const id of annotationIds) put(m.annotations[id]);
      for (const id of filledRegionIds) put(m.filledRegions[id]);
      // Stairs, beams and columns, rooms, roofs, railings, free openings and free forms.
      for (const el of placedUnitEls(m, refs)) put(el);
      return m;
    });
  },
});
