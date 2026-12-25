/**
 * Wall types (v96, gap G09; UI: Wall Types): the attribute's CRUD and the
 * assignment to walls. Every edit is one labelled, undoable commit. An edit
 * that could not draw (no skin, a skin without thickness) is refused. A wall
 * keeps its total thickness when its type is removed or deleted, so it never
 * jumps.
 */
import { cloneData } from '@core/cloneData';
import {
  WALL_TYPE_PRESETS,
  makeId,
  nextWallTypeMark,
  patchedWallType,
  wallThickness,
  wallTypeFromPreset,
  wallTypeOf,
  type Id,
  type SceneModel,
  type WallType,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type WallTypesSlice = Pick<
  AppState,
  | 'addWallType'
  | 'duplicateWallType'
  | 'updateWallType'
  | 'deleteWallType'
  | 'setWallType'
  | 'setWallTypeFlipped'
  | 'wallTypesFocus'
  | 'openWallTypes'
>;

const idList = (ids: Id | Id[]): Id[] => (Array.isArray(ids) ? ids : [ids]);

/** "<name>", or "<name> 2", "<name> 3" ... when the name is taken. */
const freeName = (m: SceneModel, base: string): string => {
  const taken = new Set(Object.values(m.wallTypes ?? {}).map((t) => t.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
};

export const createWallTypesSlice: StoreSlice<WallTypesSlice> = (set, get, commit) => ({
  wallTypesFocus: null,

  openWallTypes: (id) => {
    set((s) => ({ wallTypesFocus: { id }, resourceWindows: { ...s.resourceWindows, wallTypes: true } }));
  },

  addWallType: (preset = 0) => {
    const m0 = get().model;
    const p = WALL_TYPE_PRESETS[preset] ?? WALL_TYPE_PRESETS[0];
    const id = makeId('wt');
    const rec = wallTypeFromPreset(id, nextWallTypeMark(m0), p, freeName(m0, p.name));
    commit((m) => {
      if (!m.wallTypes) m.wallTypes = {};
      m.wallTypes[id] = rec;
      return m;
    }, 'wallType.add');
    return id;
  },

  duplicateWallType: (srcId) => {
    const m0 = get().model;
    const src = m0.wallTypes?.[srcId];
    if (!src) return '';
    const id = makeId('wt');
    const rec: WallType = { ...cloneData(src), id, name: freeName(m0, `${src.name} copy`), mark: nextWallTypeMark(m0) };
    commit((m) => {
      if (!m.wallTypes) m.wallTypes = {};
      m.wallTypes[id] = rec;
      return m;
    }, 'wallType.add');
    return id;
  },

  updateWallType: (id, patch) => {
    const cur = get().model.wallTypes?.[id];
    if (!cur || !patch) return;
    const next = patchedWallType(cur, patch);
    if (!next) return;
    commit((m) => {
      m.wallTypes![id] = next;
      // Walls of the type keep their own thickness in step, so removing the type later keeps the wall's size.
      for (const w of Object.values(m.walls)) if (w.wallTypeId === id) w.thickness = wallThickness(m, w);
      return m;
    }, 'wallType.update');
  },

  deleteWallType: (id) => {
    if (!get().model.wallTypes?.[id]) return;
    commit((m) => {
      for (const w of Object.values(m.walls)) {
        if (w.wallTypeId !== id) continue;
        // The wall keeps the type's total thickness as its own.
        w.thickness = wallThickness(m, w);
        delete w.wallTypeId;
        delete w.typeFlipped;
      }
      delete m.wallTypes![id];
      return m;
    }, 'wallType.delete');
  },

  setWallType: (wallIds, typeId) => {
    const m0 = get().model;
    if (typeId && !m0.wallTypes?.[typeId]) return;
    commit((m) => {
      for (const wid of idList(wallIds)) {
        const w = m.walls[wid];
        if (!w) continue;
        // Bake the size the wall shows now (type or not) before the change.
        w.thickness = wallThickness(m, w);
        if (typeId) {
          w.wallTypeId = typeId;
          delete w.thicknessParameterId;
          w.thickness = wallThickness(m, w);
        } else {
          delete w.wallTypeId;
          delete w.typeFlipped;
        }
      }
      return m;
    }, 'wall.type');
  },

  setWallTypeFlipped: (wallIds, flipped) =>
    commit((m) => {
      for (const wid of idList(wallIds)) {
        const w = m.walls[wid];
        if (!w || !wallTypeOf(m, w)) continue;
        if (flipped) w.typeFlipped = true;
        else delete w.typeFlipped;
      }
      return m;
    }, 'wall.typeFlip'),
});
