/**
 * Revolves slice: create / edit / delete a {@link RevolveSolid} (the lathe verb).
 * Like walls and extrusions, a revolve's body is derived, so every edit is a
 * record change through `commit()`; the 3D renderer re-derives the mesh. The
 * sweep angle can be a fixed value or driven by an 'angle' parameter, reusing
 * the Phase-C parameter machinery.
 */
import { createRevolve, createSweep, createLoft, pruneSolidOps, detachMemberFromDefs, isArc, LEVEL_0_ID, type Id } from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newPlanDisplay } from './planDisplay';

type RevolvesSlice = Pick<
  AppState,
  | 'revolveProfile'
  | 'setRevolveSweep'
  | 'setRevolveSweepParameter'
  | 'setRevolveLevel'
  | 'setRevolveBaseOffset'
  | 'setRevolveLayer'
  | 'setRevolveRenovation'
  | 'deleteRevolve'
  | 'sweepProfile'
  | 'deleteSweep'
  | 'loftProfiles'
  | 'deleteLoft'
  | 'selectRevolve'
  | 'selectSweep'
  | 'selectLoft'
  | 'renameRevolve'
  | 'renameSweep'
  | 'renameLoft'
>;

export const createRevolvesSlice: StoreSlice<RevolvesSlice> = (set, get, commit) => ({
  // Selecting a solid (canvas or Navigator) refocuses the model, so it also
  // closes any open sheet — a sheet blocks the canvas, so this only ever fires
  // from the Navigator while a sheet is up.
  selectRevolve: (revolveId) =>
    set({ ...clearedSelection(), selectedRevolveId: revolveId, activeSheetId: null }),
  selectSweep: (sweepId) => set({ ...clearedSelection(), selectedSweepId: sweepId, activeSheetId: null }),
  selectLoft: (loftId) => set({ ...clearedSelection(), selectedLoftId: loftId, activeSheetId: null }),

  renameRevolve: (revolveId, name) =>
    commit((m) => {
      const r = m.revolves[revolveId];
      const trimmed = name.trim();
      if (r && trimmed) r.name = trimmed;
      return m;
    }),

  renameSweep: (sweepId, name) =>
    commit((m) => {
      const s = m.sweeps[sweepId];
      const trimmed = name.trim();
      if (s && trimmed) s.name = trimmed;
      return m;
    }),

  renameLoft: (loftId, name) =>
    commit((m) => {
      const l = m.lofts[loftId];
      const trimmed = name.trim();
      if (l && trimmed) l.name = trimmed;
      return m;
    }),

  loftProfiles: (sectionProfileIds) => {
    if (sectionProfileIds.length < 2) return null;
    let id: Id | null = null;
    commit((m) => {
      if (sectionProfileIds.some((pid) => !m.profiles[pid])) return m;
      id = createLoft(m, sectionProfileIds, { levelId: get().activeLevelId });
      Object.assign(m.lofts[id], newPlanDisplay(get()));
      return m;
    });
    return id;
  },

  deleteLoft: (loftId) => {
    commit((m) => {
      delete m.lofts[loftId];
      pruneSolidOps(m);
      return m;
    });
    if (get().selectedLoftId === loftId) set({ selectedLoftId: null });
  },

  revolveProfile: (profileId, opts) => {
    let id: Id | null = null;
    commit((m) => {
      if (!m.profiles[profileId]) return m;
      id = createRevolve(m, [{ profileId }], { levelId: get().activeLevelId, ...opts });
      Object.assign(m.revolves[id], newPlanDisplay(get()));
      return m;
    });
    return id;
  },

  setRevolveSweep: (revolveId, sweep) =>
    commit((m) => {
      const r = m.revolves[revolveId];
      if (!r) return m;
      delete r.sweepAngleParameterId;
      // Clamp to (0, 2π]; a meaningless near-zero sweep leaves it unchanged.
      if (isArc(sweep)) r.sweepAngle = Math.max(-2 * Math.PI, Math.min(2 * Math.PI, sweep));
      return m;
    }),

  setRevolveSweepParameter: (revolveId, parameterId) =>
    commit((m) => {
      const r = m.revolves[revolveId];
      if (!r) return m;
      if (parameterId) r.sweepAngleParameterId = parameterId;
      else delete r.sweepAngleParameterId; // the resolved sweep stays as the fixed value
      return m;
    }),

  setRevolveLevel: (revolveId, levelId) =>
    commit((m) => {
      const r = m.revolves[revolveId];
      if (!r || (levelId !== LEVEL_0_ID && !m.levels[levelId])) return m;
      if (levelId === LEVEL_0_ID) delete r.levelId; // ground storey is implicit
      else r.levelId = levelId;
      return m;
    }),

  setRevolveBaseOffset: (revolveId, mm) =>
    commit((m) => {
      const r = m.revolves[revolveId];
      if (!r || !Number.isFinite(mm)) return m;
      if (mm === 0) delete r.baseOffset; // 0 is implicit
      else r.baseOffset = mm;
      return m;
    }),

  setRevolveLayer: (revolveId, layerId) =>
    commit((m) => {
      const r = m.revolves[revolveId];
      if (!r) return m;
      if (layerId && m.layers[layerId]) r.layerId = layerId;
      else delete r.layerId;
      return m;
    }),

  setRevolveRenovation: (revolveId, status) =>
    commit((m) => {
      const r = m.revolves[revolveId];
      if (!r) return m;
      if (status === 'existing') delete r.renovation; // 'existing' is implicit
      else r.renovation = status;
      return m;
    }),

  deleteRevolve: (revolveId) => {
    commit((m) => {
      delete m.revolves[revolveId];
      detachMemberFromDefs(m, revolveId); // drop it from any group it belonged to
      pruneSolidOps(m); // a deleted revolve may have been an op target/operator
      return m;
    });
    if (get().selectedRevolveId === revolveId) set({ selectedRevolveId: null });
  },

  sweepProfile: (profileId, railProfileId) => {
    let id: Id | null = null;
    commit((m) => {
      if (!m.profiles[profileId] || !m.profiles[railProfileId]) return m;
      id = createSweep(m, profileId, railProfileId, { levelId: get().activeLevelId });
      Object.assign(m.sweeps[id], newPlanDisplay(get()));
      return m;
    });
    return id;
  },

  deleteSweep: (sweepId) => {
    commit((m) => {
      delete m.sweeps[sweepId];
      pruneSolidOps(m);
      return m;
    });
    if (get().selectedSweepId === sweepId) set({ selectedSweepId: null });
  },
});
