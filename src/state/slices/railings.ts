/**
 * Railings (v95, gap G07): the Railing tool, Railing on stair, Railing on slab
 * edge, edits and delete. Labelled commits for the P1 action log.
 *
 * Railing tool: the path is drawn point by point (the Draw command, mode
 * 'railing', slices/draw.ts) and finishes open with Enter or Finish. Railing on
 * stair hosts one railing on each side asked for of a stair flight, at 865 mm
 * above the pitch line; Railing on slab edge runs one around a slab's outline
 * on its top. A hosted railing follows its host; Move moves a free one only.
 */
import {
  createRailing,
  patchedRailing,
  railingOnSlabSpec,
  railingOnStairSpec,
  withReno,
  type Id,
  type RailingSpec,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newElementLayer } from './toolDefaults';
import { unitSlotPatch } from '../selectionTable';

type RailingsSlice = Pick<
  AppState,
  'addRailing' | 'updateRailing' | 'deleteRailing' | 'selectRailing' | 'startDrawRailing' | 'addRailingsOnStair' | 'addRailingOnSlab'
>;

export const createRailingsSlice: StoreSlice<RailingsSlice> = (set, get, commit) => {
  /** Add railings from specs in one commit, on the spec's storey else the active one. Returns their ids. */
  const addAll = (specs: RailingSpec[], label: string): Id[] => {
    const ids: Id[] = [];
    if (specs.length === 0) return ids;
    const active = get().activeLevelId ?? undefined;
    const layer = newElementLayer(get());
    const reno = withReno(get().workingRenovationStatus ?? 'existing');
    try {
      commit((m) => {
        ids.length = 0; // the transform may run twice (store.ts runCommitTransform)
        for (const spec of specs) {
          const levelId = spec.levelId ?? active;
          const id = createRailing(m, { ...layer, ...spec, ...(levelId ? { levelId } : {}) });
          Object.assign(m.railings![id], reno);
          ids.push(id);
        }
        return m;
      }, label);
    } catch {
      return [];
    }
    return ids;
  };

  return {
    startDrawRailing: () =>
      set({
        draw: { mode: 'railing', shape: 'polygon', points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
        notice: null,
        palette: null,
        ...clearedSelection(),
        stairTool: null,
        structuralTool: null,
        plantTool: null,
        lampTool: null,
        roomTool: null,
        roofTool: null,
        roofGablePick: null,
        openingTool: null,
        sectionTool: null,
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    selectRailing: (id) =>
      set(id && get().model.railings?.[id] ? { ...clearedSelection(), ...unitSlotPatch('railing', id) } : { ...clearedSelection(), palette: null }),

    addRailing: (spec) => addAll([spec], 'railing.add')[0] ?? '',

    addRailingsOnStair: (stairId, sides) => {
      const m = get().model;
      if (!m.stairs?.[stairId]) return [];
      const list: ('left' | 'right')[] = sides === 'both' ? ['left', 'right'] : [sides];
      const specs = list.map((side) => railingOnStairSpec(m, stairId, side)).filter((s): s is RailingSpec => !!s);
      if (specs.length === 0) {
        get().setNotice('Railing: this stair has no flight to follow.');
        return [];
      }
      const ids = addAll(specs, 'railing.addOnStair');
      if (ids.length > 0) set({ ...clearedSelection(), ...unitSlotPatch('railing', ids[ids.length - 1]), palette: null });
      return ids;
    },

    addRailingOnSlab: (extrusionId) => {
      const spec = railingOnSlabSpec(get().model, extrusionId);
      if (!spec) {
        get().setNotice('Railing: this slab has no outline to follow.');
        return '';
      }
      const id = addAll([spec], 'railing.addOnSlab')[0] ?? '';
      if (id) set({ ...clearedSelection(), ...unitSlotPatch('railing', id), palette: null });
      return id;
    },

    updateRailing: (id, patch) => {
      const r = get().model.railings?.[id];
      if (!r || !patch) return;
      const next = patchedRailing(r, patch);
      if (!next) return;
      commit((m) => {
        m.railings![id] = next;
        return m;
      }, 'railing.update');
    },

    deleteRailing: (id) => {
      if (!get().model.railings?.[id]) return;
      commit((m) => {
        if (m.railings) delete m.railings[id];
        return m;
      }, 'railing.delete');
      const sel = get().selection;
      if (sel?.kind === 'railing' && sel.id === id) set({ selection: null });
    },
  };
};
