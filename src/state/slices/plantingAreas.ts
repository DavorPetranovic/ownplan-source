/**
 * Planting areas (v124): the outline tool, the recipe edits and the outline
 * edits. Drawing runs in the Draw command (mode 'plantingArea'), Add and
 * Subtract area in the region boolean flow, moving, turning, mirroring and
 * copying in the shared selection commands.
 *
 * An outline edit names its ring by its place in `areaRings` (0 the outer ring,
 * then the holes). The outline helpers are the plan regions'.
 */
import {
  PLANTING_KIND_LABEL,
  areaRings,
  makeId,
  plantSeed,
  plantSpecies,
  plantingRecipe,
  removeBoundaryVertex,
  withAreaRings,
  withPlantingKind,
  withReno,
  type Id,
  type PlantingArea,
  type SceneModel,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { editCrossesItself } from '@core/geometry/ringCrossing';
import { polygonArea } from '@core/geometry/polygon';
import type { AppState, DrawState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { insertedOutlineVertex, movedOutlineVertex } from './planRegions';
import { newElementLayer, toolDefaultsOf } from './toolDefaults';

/** An edit of a planting area: its recipe, name, layer and status; `undefined` drops an optional field. */
export type PlantingAreaPatch = Partial<Omit<PlantingArea, 'id' | 'boundary' | 'holes'>>;

export interface PlantingAreaActions {
  startDrawPlantingArea: (shape?: DrawState['shape']) => void;
  /** A new area of the tool's kind on the active storey; null when the outline encloses nothing. */
  addPlantingArea: (boundary: readonly Vec2[]) => Id | null;
  updatePlantingAreas: (ids: readonly Id[], patch: PlantingAreaPatch) => void;
  /** Other random places for the plants of the area. */
  newPlantingArrangement: (id: Id) => void;
  deletePlantingArea: (id: Id) => void;
  /** Ring `ring` of the outline; refused (false) when it would cross itself or hold fewer than 3 corners. */
  setPlantingAreaRing: (id: Id, ring: number, pts: Vec2[]) => boolean;
  insertPlantingAreaVertex: (id: Id, ring: number, edge: number) => void;
  deletePlantingAreaVertex: (id: Id, ring: number, index: number) => boolean;
  startMovePlantingAreaVertex: (id: Id, ring: number, index: number) => void;
  startPushPullPlantingArea: (id: Id, ring: number, segIndex: number) => void;
}

/** The least area a new planting area encloses (mm2). */
const MIN_AREA = 10_000;

const SHARES: readonly (keyof PlantingAreaPatch)[] = ['cover', 'flowers', 'seedHeads', 'dryness', 'barePatches', 'leafLitter'];
const SIZES: readonly (keyof PlantingAreaPatch)[] = ['density', 'edgeDropoff'];

const badRange = (r: unknown): boolean => Array.isArray(r) && !(r[0] > 0 && r[1] >= r[0] && Number.isFinite(r[1]));

/** The area after `patch`, or null when the patch holds an unusable value. */
export const patchedPlantingArea = (a: PlantingArea, patch: PlantingAreaPatch): PlantingArea | null => {
  for (const k of SHARES) if (patch[k] !== undefined && !((patch[k] as number) >= 0 && (patch[k] as number) <= 1)) return null;
  for (const k of SIZES) if (patch[k] !== undefined && !((patch[k] as number) >= 0 && Number.isFinite(patch[k]))) return null;
  const grass = (patch.kind ?? a.kind) !== 'plants';
  if (patch.edgeSoftness !== undefined && (!Number.isFinite(patch.edgeSoftness) || (!grass && patch.edgeSoftness < 0))) return null;
  if (!grass && patch.edgeDropoff !== undefined) return null;
  if (badRange(patch.height) || patch.mix?.some((e) => badRange(e.height) || !(e.weight > 0) || !plantSpecies(e.speciesId))) return null;
  if (patch.mow && !(patch.mow.width > 0 && Number.isFinite(patch.mow.angle) && patch.mow.strength >= 0 && patch.mow.strength <= 1)) return null;
  if (patch.name !== undefined && !patch.name.trim()) return null;
  if (patch.seed !== undefined && !(Number.isInteger(patch.seed) && patch.seed >= 0 && patch.seed < 2 ** 32)) return null;
  const { kind, ...rest } = patch;
  const next = { ...(kind ? withPlantingKind(a, kind) : a), ...rest } as PlantingArea & Record<string, unknown>;
  for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === null || next[k] === '') delete next[k];
  for (const k of ['flowers', 'seedHeads', 'dryness', 'barePatches', 'leafLitter', 'edgeSoftness']) if (next[k] === 0) delete next[k];
  if (next.mix && !next.mix.length) delete next.mix;
  if (next.renovation === 'existing') delete next.renovation;
  return next;
};

/** The edges of an area's outline that stay put while corner `index` of `ring` moves (its own snap targets). */
export const plantingAreaRestEdges = (m: SceneModel, id: Id, ring: number, index: number): { start: Vec2; end: Vec2 }[] => {
  const a = m.plantingAreas?.[id];
  return (a ? areaRings(a) : []).flatMap((r, k) =>
    r.flatMap((p, i) => {
      const j = (i + 1) % r.length;
      return k === ring && (i === index || j === index) ? [] : [{ start: [p[0], p[1]] as Vec2, end: [r[j][0], r[j][1]] as Vec2 }];
    }),
  );
};

/** The corners of one ring of an area's outline, or none. */
export const plantingAreaRing = (m: SceneModel, id: Id, ring = 0): Vec2[] => {
  const a = m.plantingAreas?.[id];
  return (a && areaRings(a)[ring]) || [];
};

export const createPlantingAreaActions: StoreSlice<PlantingAreaActions> = (set, get, commit) => ({
  startDrawPlantingArea: (shape = 'polygon') =>
    set({
      draw: { mode: 'plantingArea', shape, points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
      notice: null,
      palette: null,
      ...clearedSelection(),
      roomTool: null,
      plantTool: null,
      lampTool: null,
      move: null,
      measure: null,
      crop: null,
      setOrigin: null,
      rotateRef: null,
      contour: null,
      spot: null,
      linkSourceId: null,
    }),

  addPlantingArea: (boundary) => {
    const pts = boundary.map((p): Vec2 => [p[0], p[1]]);
    if (pts.length < 3 || polygonArea(pts) < MIN_AREA) return null;
    const s = get();
    const { kind } = toolDefaultsOf(s).plantingArea;
    const layer = newElementLayer(s);
    const id = makeId('plantingArea');
    const word = kind === 'plants' ? 'Planting' : PLANTING_KIND_LABEL[kind];
    const names = new Set(Object.values(s.model.plantingAreas ?? {}).map((a) => a.name));
    let n = 1;
    while (names.has(`${word} ${n}`)) n++;
    commit((m) => {
      const area: PlantingArea = {
        id,
        name: `${word} ${n}`,
        kind,
        boundary: pts,
        ...plantingRecipe(kind),
        seed: plantSeed(id),
        ...(s.activeLevelId ? { levelId: s.activeLevelId } : {}),
        ...layer,
        ...withReno(s.workingRenovationStatus ?? 'existing'),
      };
      (m.plantingAreas ??= {})[id] = withAreaRings(area, [pts]);
      return m;
    }, 'plantingArea.add');
    return id;
  },

  updatePlantingAreas: (ids, patch) => {
    const areas = get().model.plantingAreas;
    const next = ids.flatMap((id) => {
      const a = areas?.[id];
      const b = a ? patchedPlantingArea(a, patch) : null;
      return b ? [b] : [];
    });
    if (next.length === 0) return;
    commit((m) => {
      for (const a of next) m.plantingAreas![a.id] = a;
      return m;
    }, 'plantingArea.update');
  },

  newPlantingArrangement: (id) => {
    const a = get().model.plantingAreas?.[id];
    if (a) get().updatePlantingAreas([id], { seed: plantSeed(`${id}:${a.seed}`) });
  },

  deletePlantingArea: (id) => {
    if (!get().model.plantingAreas?.[id]) return;
    commit((m) => {
      delete m.plantingAreas?.[id];
      return m;
    }, 'plantingArea.delete');
    const sel = get().selection;
    if (sel?.kind === 'plantingArea' && sel.id === id) set({ ...clearedSelection() });
  },

  setPlantingAreaRing: (id, ring, pts) => {
    const a = get().model.plantingAreas?.[id];
    const rings = a ? areaRings(a) : [];
    if (!a || !rings[ring] || pts.length < 3 || polygonArea(pts) < 1 || editCrossesItself(rings[ring], pts)) return false;
    const next = withAreaRings(a, rings.map((r, i) => (i === ring ? pts.map((p): Vec2 => [p[0], p[1]]) : r)));
    commit((m) => {
      m.plantingAreas![id] = next;
      return m;
    }, 'plantingArea.outline');
    return true;
  },

  insertPlantingAreaVertex: (id, ring, edge) => {
    const next = insertedOutlineVertex(plantingAreaRing(get().model, id, ring), edge);
    if (next) get().setPlantingAreaRing(id, ring, next);
  },

  deletePlantingAreaVertex: (id, ring, index) => {
    const pts = plantingAreaRing(get().model, id, ring);
    const next = index >= 0 && index < pts.length ? removeBoundaryVertex(pts, index) : null;
    return !!next && get().setPlantingAreaRing(id, ring, next);
  },

  startMovePlantingAreaVertex: (id, ring, index) => {
    const v = plantingAreaRing(get().model, id, ring)[index];
    if (!v) return;
    set({
      // The node is its own base point: it follows the cursor and snaps there.
      move: { target: { kind: 'plantingAreaVertex', id, ring, index }, base: [v[0], v[1]], dx: 0, dy: 0, keyboard: false },
      split: null,
      pushpull: null,
      draw: null,
      linkSourceId: null,
    });
  },

  startPushPullPlantingArea: (id, ring, segIndex) => {
    if (segIndex < 0 || segIndex >= plantingAreaRing(get().model, id, ring).length) return;
    set({
      pushpull: { target: { kind: 'plantingArea', id, ring, segIndex }, distance: 0, keyboard: false, snap: null },
      move: null,
      split: null,
      draw: null,
      linkSourceId: null,
    });
  },
});

/** Finish a Move of one corner; false when the new outline is refused. */
export const commitPlantingAreaVertex = (s: AppState, id: Id, ring: number, index: number, dx: number, dy: number): boolean => {
  const pts = plantingAreaRing(s.model, id, ring);
  const next = pts[index] ? movedOutlineVertex(pts, index, [pts[index][0] + dx, pts[index][1] + dy]) : null;
  return !next || s.setPlantingAreaRing(id, ring, next);
};
