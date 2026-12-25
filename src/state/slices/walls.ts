/**
 * Walls slice: CRUD for the first-class `Wall` element (selection + type edits +
 * delete). The *drawing* lifecycle lives in the draw slice (`mode === 'wall'` →
 * `createWall` on finalize); this slice owns everything you do to a wall after it
 * exists. A wall's body is derived, so every edit is just a record change run
 * through `commit()` — the 2D/3D renderers re-derive the geometry.
 */
import {
  wallThickness,
  pruneSolidOps,
  pruneOpenings,
  isArc,
  splitWallAt,
  openingAcrossSplit,
  deleteWallNode,
  wallNodeMergeBend,
  connectedWallIds,
  type Id,
  type WallJustification,
  retainingFromTerrain,
  levelElevationOf,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';

type WallsSlice = Pick<
  AppState,
  | 'selectWall'
  | 'renameWall'
  | 'setWallThickness'
  | 'setWallThicknessParameter'
  | 'setWallJustification'
  | 'setWallHeight'
  | 'setWallBaseOffset'
  | 'setWallSiteKind'
  | 'fitRetainingWall'
  | 'setWallSegmentSweep'
  | 'assignWallLevel'
  | 'deleteWall'
  | 'startMoveWallVertex'
  | 'insertWallVertex'
  | 'insertWallSegmentNode'
  | 'deleteWallVertex'
  | 'selectConnectedWalls'
>;

/** One id or several: the Properties edits apply to a single wall or a multi-selection alike. */
const idList = (ids: Id | Id[]): Id[] => (Array.isArray(ids) ? ids : [ids]);

export const createWallsSlice: StoreSlice<WallsSlice> = (set, _get, commit) => ({
  selectWall: (wallId) => set({ ...clearedSelection(), selectedWallId: wallId }),

  renameWall: (wallId, name) =>
    commit((m) => {
      const w = m.walls[wallId];
      if (w) w.name = name;
      return m;
    }),

  setWallThickness: (wallIds, thickness) =>
    commit((m) => {
      for (const id of idList(wallIds)) {
        const w = m.walls[id];
        if (!w) continue;
        w.thickness = Math.max(1, thickness);
        // A fixed thickness supersedes any parameter binding and any wall type (v96).
        delete w.thicknessParameterId;
        delete w.wallTypeId;
        delete w.typeFlipped;
      }
      return m;
    }),

  setWallThicknessParameter: (wallId, parameterId) =>
    commit((m) => {
      const w = m.walls[wallId];
      if (!w) return m;
      if (parameterId) {
        w.thicknessParameterId = parameterId;
        // A parameter-driven thickness replaces the wall type (v96).
        delete w.wallTypeId;
        delete w.typeFlipped;
      } else {
        // Detach: bake the currently-resolved thickness into the fixed value so
        // the wall doesn't jump back to the default.
        w.thickness = wallThickness(m, w);
        delete w.thicknessParameterId;
      }
      return m;
    }),

  setWallJustification: (wallIds, justification: WallJustification) =>
    commit((m) => {
      for (const id of idList(wallIds)) {
        const w = m.walls[id];
        if (w) w.justification = justification;
      }
      return m;
    }),

  setWallHeight: (wallIds, height) =>
    commit((m) => {
      for (const id of idList(wallIds)) {
        const w = m.walls[id];
        if (!w) continue;
        // null = inherit the level's storey height (drop the fixed override).
        if (height == null) delete w.height;
        else {
          w.height = Math.max(1, height);
          delete w.heightParameterId;
        }
      }
      return m;
    }),

  setWallBaseOffset: (wallId, offset) =>
    commit((m) => {
      const w = m.walls[wallId];
      // 0 = sits on the storey: drop the field so it stays absent (default).
      if (w) {
        if (offset === 0) delete w.baseOffset;
        else w.baseOffset = offset;
      }
      return m;
    }),

  // v104: a fence or retaining wall, or a building wall again (null).
  setWallSiteKind: (wallId, kind) => {
    if (!_get().model.walls[wallId]) return;
    commit((m) => {
      const w = m.walls[wallId];
      if (!w) return m;
      if (kind) w.siteKind = kind;
      else delete w.siteKind;
      return m;
    }, 'wall.siteKind');
  },

  // v104: a retaining wall's base and top from the ground on each side. False when the terrain does not cover both sides.
  fitRetainingWall: (wallId) => {
    const w = _get().model.walls[wallId];
    const fit = w ? retainingFromTerrain(_get().model, w) : null;
    if (!w || !fit) return false;
    commit((m) => {
      const x = m.walls[wallId];
      if (!x) return m;
      x.height = Math.round(fit.height);
      delete x.heightParameterId;
      const off = Math.round(fit.base - levelElevationOf(m, x.levelId));
      if (off === 0) delete x.baseOffset;
      else x.baseOffset = off;
      return m;
    }, 'wall.fitRetaining');
    return true;
  },

  setWallSegmentSweep: (wallId, segIndex, sweep) =>
    commit((m) => {
      const w = m.walls[wallId];
      if (!w || segIndex < 0 || segIndex + 1 >= w.baseline.length) return m;
      const arcs = (w.baselineArcs ?? []).filter((a) => a.segment !== segIndex);
      // A meaningful sweep curves the run; ~0 straightens it (drop the entry).
      if (isArc(sweep)) arcs.push({ segment: segIndex, sweep });
      if (arcs.length) {
        arcs.sort((a, b) => a.segment - b.segment);
        w.baselineArcs = arcs;
      } else delete w.baselineArcs;
      return m;
    }),

  assignWallLevel: (wallId, levelId) =>
    commit((m) => {
      const w = m.walls[wallId];
      if (!w) return m;
      if (levelId) w.levelId = levelId;
      else delete w.levelId;
      return m;
    }),

  deleteWall: (wallId) => {
    commit((m) => {
      delete m.walls[wallId];
      // A deleted wall may have been an op target/operator — clean up the cuts.
      pruneSolidOps(m);
      // …and take its openings with it (v66 — the self-healing invariant).
      pruneOpenings(m);
      return m;
    }, 'wall.delete');
    set({ selectedWallId: null, palette: null, linkSourceId: null });
  },

  startMoveWallVertex: (wallId, index, wallIds) => {
    const v = _get().model.walls[wallId]?.baseline[index];
    if (!v) return;
    set({
      // The node is its own base point: it follows the cursor and snaps there.
      move: { target: { kind: 'wallVertex', wallId, index, ...(wallIds ? { wallIds } : {}) }, base: [v[0], v[1]], dx: 0, dy: 0, keyboard: false },
      // Keep the palette open (like startMove): it renders the shared MoveControls.
      split: null,
      pushpull: null,
      draw: null,
      linkSourceId: null,
    });
  },

  // Since v77 a wall is one run, so a new node splits the wall in two
  // (`splitWallAt`: what stands on the second half follows it); a
  // move then starts on the shared node, which carries both walls' ends
  // ("split, then place").
  insertWallVertex: (wallId, index) => {
    const w = _get().model.walls[wallId];
    if (!w || w.baseline.length < 2) return;
    // Split the run *after* `index` (the last vertex has none: use the one before).
    const n = w.baseline.length;
    _get().insertWallSegmentNode(wallId, index < n - 1 ? index : index - 1);
  },

  insertWallSegmentNode: (wallId, segIndex) => {
    const w = _get().model.walls[wallId];
    if (!w || segIndex < 0 || segIndex + 1 >= w.baseline.length) return;
    // A door or window across the new node would fit on neither half.
    const across = openingAcrossSplit(_get().model, wallId, segIndex);
    if (across) {
      _get().setNotice(
        `Insert node refused: ${across.kind} ${across.id} on wall "${w.name}" spans the new node. Move or delete the ${across.kind} first.`,
      );
      return;
    }
    let split = false;
    commit((m) => {
      split = splitWallAt(m, wallId, segIndex) !== null;
      return m;
    });
    // The node is the last vertex of the first half.
    if (split && _get().model.walls[wallId]) _get().startMoveWallVertex(wallId, segIndex + 1);
  },

  deleteWallVertex: (wallId, index) => {
    // Walls that are not in line would have to bend to become one.
    const bend = wallNodeMergeBend(_get().model, wallId, index);
    if (bend) {
      _get().setNotice(`Delete node refused: walls "${_get().model.walls[wallId].name}" and "${bend.name}" are not in one straight line.`);
      return;
    }
    commit((m) => {
      // A node two walls share merges them into one; any other node takes its
      // wall with it (`deleteWallNode`). Dangling cuts and openings are pruned;
      // a merge places its openings itself, and the commit checks they fit.
      const merges = m.walls[wallId]?.baseline.length === 2;
      if (deleteWallNode(m, wallId, index) === null || !merges) pruneOpenings(m);
      pruneSolidOps(m);
      return m;
    });
    set({ palette: null });
  },

  selectConnectedWalls: (wallId) => {
    const s = _get();
    const from =
      wallId ??
      s.selectedWallId ??
      (s.palette?.target.kind === 'wall' ? s.palette.target.id : null) ??
      s.multiSelection.find((r) => r.kind === 'wall')?.id ??
      null;
    if (!from) return;
    const ids = connectedWallIds(s.model, from);
    if (ids.length <= 1) {
      s.selectWall(from);
      return;
    }
    s.selectEntities({ edgeIds: [], groupIds: [], wallIds: ids, extrusionIds: [], terrainIds: [], annotationIds: [] }, false);
  },
});
