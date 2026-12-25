/**
 * Plants (v124): the Plant tool, edits, delete and the conversion of placed
 * landscape objects. Labelled commits for the action log. Moving, turning,
 * mirroring and copying a plant are the shared selection commands.
 *
 * The tool reads its values from `toolDefaults.plant` (species, height,
 * spread, vary) when it places: every click places one, the tool stays armed.
 */
import {
  genericSpecies,
  groundReader,
  isLandscapeObject,
  isRenoHidden,
  makeId,
  plantFromObject,
  plantSeed,
  plantSpecies,
  plantTurn,
  renoContext,
  withReno,
  workingBlockedLayers,
  type Id,
  type Plant,
  type PlantSpecies,
  type PlantVary,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { createPlantingAreaActions, type PlantingAreaActions } from './plantingAreas';
import { removeGroupFromModel } from './selection';
import { newElementLayer, toolDefaultsOf } from './toolDefaults';

/** An edit of a plant: its own fields, `undefined` to drop an optional one. */
export type PlantPatch = Partial<Omit<Plant, 'id' | 'form' | 'seed'>>;

export interface PlantingSlice extends PlantingAreaActions {
  plantTool: { cursor: [number, number] | null } | null;
  startPlantTool: () => void;
  setPlantToolCursor: (point: [number, number] | null) => void;
  /** Places one plant and returns its id. */
  clickPlantTool: (point: [number, number]) => Id | null;
  cancelPlantTool: () => void;
  updatePlants: (ids: readonly Id[], patch: PlantPatch) => void;
  deletePlant: (id: Id) => void;
  /** Turn the selected landscape objects into plants, or every one when none is selected. */
  convertToPlants: () => void;
}

/** How copies of plants vary, as the tool values say. */
export const plantVaryOf = (s: Pick<AppState, 'toolDefaults'>): PlantVary => toolDefaultsOf(s).plant.vary;

/** `size` as a plant of `to` takes it: a size that is still the old species' usual one moves to the new one's, a chosen size stays. */
const sizeFor = (p: Plant, to: PlantSpecies): Pick<Plant, 'height' | 'spread'> => {
  const from = plantSpecies(p.speciesId);
  const usual = !!from && p.height === from.height[1] && p.spread === from.spread[1];
  return usual ? { height: to.height[1], spread: to.spread[1] } : { height: p.height, spread: p.spread };
};

const POSITIVE: readonly (keyof PlantPatch)[] = ['height', 'spread', 'trunkDiameter'];

/** The plant after `patch`, or null when the patch holds an unusable value. */
export const patchedPlant = (p: Plant, patch: PlantPatch): Plant | null => {
  for (const [k, v] of Object.entries(patch))
    if (typeof v === 'number' && (!Number.isFinite(v) || (POSITIVE.includes(k as keyof PlantPatch) && v <= 0))) return null;
  const to = patch.speciesId !== undefined && patch.speciesId !== p.speciesId ? plantSpecies(patch.speciesId) : undefined;
  if (patch.speciesId !== undefined && patch.speciesId !== p.speciesId && !to) return null;
  const next = { ...p, ...(to ? { form: to.form, ...sizeFor(p, to) } : {}), ...patch } as Plant & Record<string, unknown>;
  for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === null || next[k] === '') delete next[k];
  if (next.renovation === 'existing') delete next.renovation;
  if (next.lean && !next.lean.angle) delete next.lean;
  return next;
};

/** Every other command stood down, the selection cleared (the Column tool pattern). */
const standDown = (): Partial<AppState> => ({
  lampTool: null,
  stairTool: null,
  structuralTool: null,
  siteTool: null,
  roomTool: null,
  roofTool: null,
  roofGablePick: null,
  openingTool: null,
  datumTool: null,
  sectionTool: null,
  annoDim: null,
  alignDim: null,
  textTool: null,
  annoTool: null,
  draw: null,
  measure: null,
  move: null,
  split: null,
  pushpull: null,
  moveDim: null,
  crop: null,
  setOrigin: null,
  rotateRef: null,
  contour: null,
  spot: null,
  palette: null,
  placePanelOpen: false,
  ...clearedSelection(),
  linkSourceId: null,
  hover: null,
});

type ConvertState = Pick<AppState, 'model' | 'selectedGroupId' | 'multiSelection' | 'hiddenLayerIds' | 'workingLayerPresetId' | 'hiddenElementIds' | 'activeRenovationFilterId'>;

/**
 * The landscape objects the conversion takes: the selected ones, or all of them
 * when none is selected. `left` counts the ones it then leaves out because they
 * cannot be selected: on a locked or hidden layer, hidden in the Navigator, or
 * hidden by the renovation filter.
 */
export const landscapeObjects = (s: ConvertState): { ids: Id[]; left: number } => {
  const picked = [...(s.selectedGroupId ? [s.selectedGroupId] : []), ...s.multiSelection.filter((r) => r.kind === 'group').map((r) => r.id)].filter((id) =>
    isLandscapeObject(s.model.groups[id]),
  );
  if (picked.length) return { ids: picked, left: 0 };
  const all = Object.values(s.model.groups).filter(isLandscapeObject);
  if (all.length === 0) return { ids: [], left: 0 };
  const blocked = workingBlockedLayers(s.model, s.hiddenLayerIds, s.workingLayerPresetId);
  const reno = renoContext(s.model, s.activeRenovationFilterId);
  const ids = all.filter((g) => !(g.layerId && blocked[g.layerId]) && !s.hiddenElementIds?.[g.id] && !isRenoHidden(g, reno)).map((g) => g.id);
  return { ids, left: all.length - ids.length };
};

export const createPlantingSlice: StoreSlice<PlantingSlice> = (set, get, commit) => ({
  ...createPlantingAreaActions(set, get, commit),
  plantTool: null,

  startPlantTool: () => set({ ...standDown(), plantTool: { cursor: null } }),

  setPlantToolCursor: (point) => {
    if (get().plantTool) set({ plantTool: { cursor: point } });
  },

  clickPlantTool: (point) => {
    const s = get();
    if (!s.plantTool) return null;
    const v = toolDefaultsOf(s).plant;
    const species = plantSpecies(v.species) ?? genericSpecies('tree');
    const layer = newElementLayer(s);
    const id = makeId('plant');
    commit((m) => {
      (m.plants ??= {})[id] = {
        id,
        speciesId: species.id,
        form: species.form,
        position: [point[0], point[1]],
        height: v.height,
        spread: v.spread,
        seed: plantSeed(id),
        ...(v.vary === 'none' ? {} : { rotation: plantTurn(id) }),
        ...(s.activeLevelId ? { levelId: s.activeLevelId } : {}),
        ...layer,
        ...withReno(s.workingRenovationStatus ?? 'existing'),
      };
      return m;
    }, 'plant.add');
    return id;
  },

  cancelPlantTool: () => set({ plantTool: null }),

  updatePlants: (ids, patch) => {
    const plants = get().model.plants;
    const next = ids.flatMap((id) => {
      const p = plants?.[id];
      const q = p ? patchedPlant(p, patch) : null;
      return q ? [q] : [];
    });
    if (next.length === 0) return;
    commit((m) => {
      for (const p of next) m.plants![p.id] = p;
      return m;
    }, 'plant.update');
  },

  deletePlant: (id) => {
    if (!get().model.plants?.[id]) return;
    commit((m) => {
      delete m.plants?.[id];
      return m;
    }, 'plant.delete');
    const sel = get().selection;
    if (sel?.kind === 'plant' && sel.id === id) set({ ...clearedSelection() });
  },

  convertToPlants: () => {
    const { model } = get();
    const { ids, left } = landscapeObjects(get());
    const ground = groundReader(model);
    const made = ids.flatMap((gid) => {
      const plant = plantFromObject(model, model.groups[gid], makeId('plant'), ground);
      return plant ? [{ gid, plant }] : [];
    });
    if (made.length === 0) return;
    commit((m) => {
      for (const { gid, plant } of made) {
        (m.plants ??= {})[plant.id] = plant;
        removeGroupFromModel(m, gid);
      }
      return m;
    }, 'plant.convert');
    set({ ...clearedSelection(), palette: null, multiSelection: made.map(({ plant }) => ({ kind: 'plant' as const, id: plant.id })) });
    if (left > 0) get().setNotice(`${left} ${left === 1 ? 'object' : 'objects'} on locked layers or hidden left as ${left === 1 ? 'it was' : 'they were'}.`);
  },
});
