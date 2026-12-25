/**
 * Layers slice (P0-T4): named organizational layers. Layer *definitions* are
 * model data (persisted, undoable); their on/off **visibility** is transient
 * view state (`hiddenLayerIds`, like `showLinkLabels`). Hiding a layer hides
 * every element assigned to it — groups, terrains, dimensions, and (per-element
 * layers) solids, walls, polylines, and filled regions — across the 2D plan and
 * 3D preview, whether the element is top-level or a group member.
 */
import { layeredElements, makeId, placedUnitEls, resolvePlaceableRefs } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type LayersSlice = Pick<
  AppState,
  | 'hiddenLayerIds'
  | 'toggleLayerVisibility'
  | 'addLayer'
  | 'renameLayer'
  | 'deleteLayer'
  | 'assignGroupLayer'
  | 'assignLayerToSelection'
>;

export const createLayersSlice: StoreSlice<LayersSlice> = (set, get, commit) => ({
  hiddenLayerIds: {},

  // Visibility is a transient view toggle (not undoable, mirrors showLinkLabels):
  // hide the layer, or show it again by dropping its entry, so hiddenLayerIds
  // only ever lists hidden layers.
  toggleLayerVisibility: (layerId) =>
    set((s) => {
      if (!s.hiddenLayerIds[layerId]) return { hiddenLayerIds: { ...s.hiddenLayerIds, [layerId]: true } };
      const { [layerId]: _shown, ...rest } = s.hiddenLayerIds;
      return { hiddenLayerIds: rest };
    }),

  addLayer: (name) => {
    const id = makeId('layer');
    const trimmed = name.trim() || `Layer ${Object.keys(get().model.layers).length + 1}`;
    commit((m) => {
      m.layers[id] = { id, name: trimmed };
      return m;
    });
    return id;
  },

  renameLayer: (layerId, name) =>
    commit((m) => {
      const layer = m.layers[layerId];
      const trimmed = name.trim();
      if (layer && trimmed) layer.name = trimmed;
      return m;
    }),

  deleteLayer: (layerId) => {
    commit((m) => {
      // Unassign every element on this layer (the list the usage count reads),
      // plus any closed profile still carrying it, then drop the layer itself.
      for (const el of layeredElements(m)) {
        if (el.layerId === layerId) delete el.layerId;
      }
      for (const p of Object.values(m.profiles)) {
        if (p.layerId === layerId) delete p.layerId;
      }
      delete m.layers[layerId];
      return m;
    });
    // Drop its (view-only) visibility entry so a reused id starts visible.
    set((s) => {
      if (!(layerId in s.hiddenLayerIds)) return {};
      const { [layerId]: _gone, ...rest } = s.hiddenLayerIds;
      return { hiddenLayerIds: rest };
    });
  },

  assignGroupLayer: (groupId, layerId) =>
    commit((m) => {
      const g = m.groups[groupId];
      if (!g) return m;
      if (layerId) g.layerId = layerId;
      else delete g.layerId;
      return m;
    }),

  // Assign (or clear, with `null`) the organizational layer across every
  // layer-bearing element in the current selection — solids, walls, terrains,
  // groups, standalone polylines, and filled regions, single pick + marquee,
  // plus the marquee's stairs, members, rooms, roofs, railings and free forms, and free
  // doors and windows (v118, single pick too) — in one undo step. A selected group member (a face / a polyline picked while the
  // group is open) re-homes just like a top-level element, so members can carry
  // their own layer independent of the group.
  assignLayerToSelection: (layerId) => {
    const s = get();
    if (layerId && !s.model.layers[layerId]) return;
    const refs = resolvePlaceableRefs(s.model, {
      edgeIds: s.selectedEdgeIds,
      extrusionId: s.selectedExtrusionId,
      revolveId: s.selectedRevolveId,
      terrainId: s.selectedTerrainId,
      wallId: s.selectedWallId,
      groupId: s.selectedGroupId,
      filledRegionId: s.selectedFilledRegionId,
      importedModelId: s.selectedImportedModelId,
      openingId: s.selectedOpeningId,
      multi: s.multiSelection,
    });
    const hasTarget =
      refs.extrusionIds.length > 0 ||
      refs.revolveIds.length > 0 ||
      refs.wallIds.length > 0 ||
      refs.terrainIds.length > 0 ||
      refs.groupIds.length > 0 ||
      refs.openPathIds.length > 0 ||
      refs.filledRegionIds.length > 0 ||
      refs.importedModelIds.length > 0 ||
      placedUnitEls(s.model, refs).length > 0;
    if (!hasTarget) return;
    commit((m) => {
      const put = (el?: { layerId?: string }): void => {
        if (!el) return;
        if (layerId) el.layerId = layerId;
        else delete el.layerId;
      };
      for (const id of refs.extrusionIds) put(m.extrusions[id]);
      for (const id of refs.revolveIds) put(m.revolves[id]);
      for (const id of refs.wallIds) put(m.walls[id]);
      for (const id of refs.terrainIds) put(m.terrains[id]);
      for (const id of refs.groupIds) put(m.groups[id]);
      for (const id of refs.openPathIds) put(m.profiles[id]);
      for (const id of refs.filledRegionIds) put(m.filledRegions[id]);
      for (const id of refs.importedModelIds) put(m.importedModels[id]);
      for (const el of placedUnitEls(m, refs)) put(el);
      return m;
    });
  },
});
