/**
 * Slabs (v89, gap G08): slab types (shared layer build-ups), a slab's type,
 * edge offset and stairwell switch. Every edit is one labelled, undoable
 * commit. A type edit sets the thickness of every slab using it; deleting a
 * type leaves its slabs untyped at the thickness they had.
 */
import { cloneData } from '@core/cloneData';
import {
  insertSlabDemo as insertSlabDemoRecord,
  makeId,
  normalizeSlabType,
  offsetSlabOutline,
  slabTypeThickness,
  syncSlabHeights,
  type SceneModel,
  type SlabLayer,
  type SlabType,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type SlabsSlice = Pick<
  AppState,
  | 'addSlabType'
  | 'duplicateSlabType'
  | 'updateSlabType'
  | 'deleteSlabType'
  | 'setExtrusionSlabType'
  | 'slabTypeFromExtrusion'
  | 'setSlabEdgeOffset'
  | 'setSlabStairwells'
  | 'insertSlabDemo'
>;

/** "<name>", or "<name> 2", "<name> 3" ... when the name is taken. */
const freeName = (m: SceneModel, base: string): string => {
  const taken = new Set(Object.values(m.slabTypes ?? {}).map((t) => t.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
};

/** The build-up a new slab type starts with. */
export const DEFAULT_SLAB_LAYERS: SlabLayer[] = [
  { name: 'Finish', thickness: 20 },
  { name: 'Structure', thickness: 200 },
];

export const createSlabsSlice: StoreSlice<SlabsSlice> = (_set, get, commit) => ({
  addSlabType: (spec) => {
    const id = makeId('slabtype');
    const rec = normalizeSlabType(
      { name: spec?.name ?? freeName(get().model, 'Slab type'), layers: spec?.layers ?? DEFAULT_SLAB_LAYERS },
      id,
    );
    if (!rec) return '';
    commit((m) => {
      m.slabTypes = { ...(m.slabTypes ?? {}), [id]: rec };
      return m;
    }, 'slabType.add');
    return id;
  },

  duplicateSlabType: (srcId) => {
    const src = get().model.slabTypes?.[srcId];
    if (!src) return '';
    const id = makeId('slabtype');
    commit((m) => {
      m.slabTypes = { ...(m.slabTypes ?? {}), [id]: { ...cloneData(src), id, name: freeName(m, `${src.name} copy`) } };
      return m;
    }, 'slabType.add');
    return id;
  },

  updateSlabType: (id, patch) => {
    const cur = get().model.slabTypes?.[id];
    if (!cur || !patch) return;
    // A type with no usable layer left is refused (no change).
    const next = normalizeSlabType({ ...cur, ...patch }, id);
    if (!next) return;
    commit((m) => {
      m.slabTypes![id] = next;
      return syncSlabHeights(m);
    }, 'slabType.update');
  },

  deleteSlabType: (id) => {
    if (!get().model.slabTypes?.[id]) return;
    commit((m) => {
      delete m.slabTypes![id];
      // Its slabs keep the thickness they had and become untyped.
      return syncSlabHeights(m);
    }, 'slabType.delete');
  },

  setExtrusionSlabType: (exId, typeId) => {
    const m0 = get().model;
    const ex = m0.extrusions[exId];
    if (!ex) return;
    if (typeId && !m0.slabTypes?.[typeId]) return;
    if ((ex.slabTypeId ?? null) === (typeId ?? null)) return;
    commit((m) => {
      const e = m.extrusions[exId];
      if (typeId) e.slabTypeId = typeId;
      else delete e.slabTypeId;
      return syncSlabHeights(m);
    }, 'slab.type');
  },

  slabTypeFromExtrusion: (exId) => {
    const m0 = get().model;
    const ex = m0.extrusions[exId];
    if (!ex) return '';
    const id = makeId('slabtype');
    const rec: SlabType | null = normalizeSlabType(
      {
        name: freeName(m0, `${ex.name} type`),
        layers: [{ name: 'Structure', thickness: ex.height, ...(ex.materialId ? { materialId: ex.materialId } : {}) }],
      },
      id,
    );
    if (!rec || slabTypeThickness(rec) <= 0) return '';
    commit((m) => {
      m.slabTypes = { ...(m.slabTypes ?? {}), [id]: rec };
      m.extrusions[exId].slabTypeId = id;
      return syncSlabHeights(m);
    }, 'slabType.add');
    return id;
  },

  setSlabEdgeOffset: (exId, value) => {
    const m0 = get().model;
    const ex = m0.extrusions[exId];
    if (!ex || !Number.isFinite(value) || value === (ex.edgeOffset ?? 0)) return true;
    // Try on a shallow copy first (the offset replaces objects, never mutates
    // them): a refused offset leaves no history entry.
    const trial: SceneModel = { ...m0, edges: { ...m0.edges }, extrusions: { ...m0.extrusions } };
    if (!offsetSlabOutline(trial, exId, value)) {
      get().setNotice('The edge offset would turn the outline over, or the outline has arcs.');
      return false;
    }
    commit((m) => {
      offsetSlabOutline(m, exId, value);
      return m;
    }, 'slab.edgeOffset');
    return true;
  },

  setSlabStairwells: (exId, on) => {
    const ex = get().model.extrusions[exId];
    if (!ex || !!ex.stairwells === on) return;
    commit((m) => {
      const e = m.extrusions[exId];
      if (on) e.stairwells = true;
      else delete e.stairwells;
      return m;
    }, 'slab.stairwells');
  },

  insertSlabDemo: () => {
    let lineId = '';
    const spaceId = get().activeSpaceId;
    commit((m) => {
      lineId = insertSlabDemoRecord(m, spaceId).sectionLineId;
      return m;
    }, 'slab.demo');
    return lineId;
  },
});

