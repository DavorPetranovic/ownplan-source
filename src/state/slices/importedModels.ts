/**
 * Imported 3D models slice (v61): bring an external model file (GLB first;
 * STL/OBJ behind the same registry) into the active Space as a placeable
 * solid. The file is flattened to a plain mesh at import time and embedded in
 * the model (base64), so every later edit is an ordinary record change through
 * `commit()` — the renderers derive everything else (oriented mesh, footprint,
 * HLR plan projection) from the record.
 */
import { LEVEL_0_ID, clothFromNames, emptySelectionRefs, encodeImportedPart, importedContentRev, makeId, pruneImportedModelDefs, type Id } from '@core/index';
import { importModelFiles, importRemark } from '@state/import3d/importers';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newPlanDisplay } from './planDisplay';

/** Part of {@link AppState}. */
export interface ImportedClothActions {
  /** Draw one see-through material of an imported model's file (`seeThroughKey`) as cloth or as glass. */
  setImportedModelCloth: (modelId: Id, material: string, cloth: boolean) => void;
}

type ImportedModelsSlice = Pick<
  AppState,
  | 'importModelFromFiles'
  | 'selectImportedModel'
  | 'renameImportedModel'
  | 'setImportedModelLevel'
  | 'setImportedModelBaseOffset'
  | 'setImportedModelLayer'
  | 'setImportedModelRenovation'
  | 'setImportedModelTilt'
  | 'setImportedModelScale'
  | 'setImportedModelMaterial'
  | 'setImportedModelCloth'
  | 'deleteImportedModel'
>;

/**
 * True when an imported or library model may be placed: it lands in the
 * ACTIVE model space, so not inside a revolve or object editor and not while a
 * terrain is being edited. File > Import 3D Model, File > Model Library and the
 * library window's Place all read this one rule.
 */
export const canPlaceModel = (s: Pick<AppState, 'spaces' | 'activeSpaceId' | 'activeTerrainId'>): boolean => {
  const space = s.spaces[s.activeSpaceId];
  return !space?.revolve && !space?.object && !space?.profile && s.activeTerrainId === null;
};

export const createImportedModelsSlice:StoreSlice<ImportedModelsSlice> = (set, get, commit) => ({
  importModelFromFiles: async (files) => {
    let imported;
    try {
      imported = await importModelFiles(files);
    } catch (err) {
      get().setNotice(err instanceof Error ? err.message : String(err));
      return null;
    }
    const id = makeId('imodel');
    // Encode once, outside commit (commit may run the transform on a clone).
    const parts = imported.parts.map(encodeImportedPart);
    const textures = imported.textures.length > 0 ? imported.textures : undefined;
    const rev = importedContentRev(parts, textures);
    const cloth = clothFromNames(parts);
    const { activeLevelId } = get();
    commit((m) => {
      // The heavy payload lives ONCE on a shared def: re-importing the same
      // file (same content rev) reuses the existing def, so N placements cost
      // one payload in the save.
      let defId = Object.values(m.importedModelDefs).find((d) => d.rev === rev && d.format === imported.format)?.id;
      if (!defId) {
        defId = makeId('imdef');
        m.importedModelDefs[defId] = {
          id: defId,
          fileName: imported.fileName,
          format: imported.format,
          parts,
          ...(textures ? { textures } : {}),
          rev,
        };
      }
      m.importedModels[id] = {
        id,
        name: imported.name,
        defId,
        position: [0, 0],
        rotation: 0,
        ...(cloth ? { cloth } : {}),
        ...(activeLevelId !== LEVEL_0_ID && m.levels[activeLevelId] ? { levelId: activeLevelId } : {}),
        ...newPlanDisplay(get()),
      };
      return m;
    });
    get().selectImportedModel(id);
    // Hang the fresh import on the cursor (the Place-tool drop pattern): the
    // move gesture with its base at the model's own origin — the pointer drags
    // the footprint ghost, the next click lands it, snapping applies, Escape
    // leaves it at the origin.
    get().startSelectionMove({ ...emptySelectionRefs(), importedModelIds: [id] });
    get().setMoveBase([0, 0]);
    const remark = importRemark(imported);
    if (remark) get().setNotice(remark);
    return id;
  },

  selectImportedModel: (modelId) =>
    set({ ...clearedSelection(), selectedImportedModelId: modelId, activeSheetId: null }),

  renameImportedModel: (modelId, name) =>
    commit((m) => {
      const im = m.importedModels[modelId];
      const trimmed = name.trim();
      if (im && trimmed) im.name = trimmed;
      return m;
    }),

  setImportedModelLevel: (modelId, levelId) =>
    commit((m) => {
      const im = m.importedModels[modelId];
      if (!im || (levelId !== LEVEL_0_ID && !m.levels[levelId])) return m;
      if (levelId === LEVEL_0_ID) delete im.levelId; // ground storey is implicit
      else im.levelId = levelId;
      return m;
    }),

  setImportedModelBaseOffset: (modelId, mm) =>
    commit((m) => {
      const im = m.importedModels[modelId];
      if (!im || !Number.isFinite(mm)) return m;
      if (mm === 0) delete im.baseOffset; // 0 is implicit
      else im.baseOffset = mm;
      return m;
    }),

  setImportedModelLayer: (modelId, layerId) =>
    commit((m) => {
      const im = m.importedModels[modelId];
      if (!im) return m;
      if (layerId && m.layers[layerId]) im.layerId = layerId;
      else delete im.layerId;
      return m;
    }),

  setImportedModelRenovation: (modelId, status) =>
    commit((m) => {
      const im = m.importedModels[modelId];
      if (!im) return m;
      if (status === 'existing') delete im.renovation; // 'existing' is implicit
      else im.renovation = status;
      return m;
    }),

  // Tilt (about X / Y) and scale change the plan silhouette, so these edits
  // re-key the oriented mesh → the HLR projection recomputes. That is the
  // designed cost split; move / plan-rotate stay free.
  setImportedModelTilt: (modelId, tiltX, tiltY) =>
    commit((m) => {
      const im = m.importedModels[modelId];
      if (!im || !Number.isFinite(tiltX) || !Number.isFinite(tiltY)) return m;
      if (tiltX === 0) delete im.tiltX;
      else im.tiltX = tiltX;
      if (tiltY === 0) delete im.tiltY;
      else im.tiltY = tiltY;
      return m;
    }),

  setImportedModelScale: (modelId, factor) =>
    commit((m) => {
      const im = m.importedModels[modelId];
      if (!im || !Number.isFinite(factor) || factor <= 0) return m;
      if (factor === 1) delete im.scaleFactor;
      else im.scaleFactor = factor;
      return m;
    }),

  setImportedModelMaterial: (modelId, materialId) =>
    commit((m) => {
      const im = m.importedModels[modelId];
      if (!im) return m;
      if (materialId && m.materials[materialId]) im.materialId = materialId;
      else delete im.materialId;
      return m;
    }),

  setImportedModelCloth: (modelId, material, cloth) =>
    commit((m) => {
      const im = m.importedModels[modelId];
      if (im) im.cloth = { ...im.cloth, [material]: cloth };
      return m;
    }),

  deleteImportedModel: (modelId) => {
    commit((m) => {
      delete m.importedModels[modelId];
      pruneImportedModelDefs(m); // last placement gone → its heavy def goes too
      return m;
    });
    if (get().selectedImportedModelId === modelId) set({ selectedImportedModelId: null });
  },
});
