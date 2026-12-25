/**
 * Building parts (v99, gap G11): ceilings, ramps, footings and the curtain
 * wall. Ceilings, ramps and footings are solids with `Extrusion.part`; every
 * edit is one labelled, undoable commit. The curtain wall is the starter
 * AI-authored window type `window-curtain-wall-grid`, placed over a whole wall
 * run so its grid follows the run's length and the wall's height.
 */
import {
  createCeilingFromRoom,
  createOpening,
  insertPartsDemo as insertPartsDemoRecord,
  makeCeiling,
  makeRamp,
  openingsOfWall,
  patchFooting,
  patchRamp,
  pointInRoom,
  polygonCentroid,
  profileRing,
  resolveRoomBoundary,
  roomLevelId,
  syncFootings,
  wallHeight,
  wallSegmentLength,
  MIN_CEILING_HEIGHT,
  type Id,
} from '@core/index';
import curtainWallType from './openingCatalog/types/window-curtain-wall-grid';
import { stampOpeningType } from './openingTypes';
import { fileItemCreation } from './spaces';
import type { AppState } from '../store';
import type { StoreSlice } from './types';

type PartsSlice = Pick<
  AppState,
  | 'addCeilingsFromRooms'
  | 'setExtrusionPart'
  | 'setCeilingHeight'
  | 'setRamp'
  | 'generateFootings'
  | 'setFootingSize'
  | 'addCurtainWall'
  | 'insertPartsDemo'
>;

export const createPartsSlice: StoreSlice<PartsSlice> = (_set, get, commit) => ({
  addCeilingsFromRooms: (roomIds) => {
    const m0 = get().model;
    const level = get().activeLevelId;
    const ids = (roomIds ?? Object.values(m0.rooms ?? {}).filter((r) => roomLevelId(r) === level).map((r) => r.id)).filter((id) => {
      const r = m0.rooms?.[id];
      if (!r || resolveRoomBoundary(m0, r).outer.length < 3) return false;
      // A room that already has a ceiling over it keeps it.
      return !Object.values(m0.extrusions).some(
        (ex) =>
          ex.part === 'ceiling' &&
          (ex.levelId ?? 'level-0') === roomLevelId(r) &&
          pointInRoom(m0, r, polygonCentroid(profileRing(m0, ex.outerProfileId))),
      );
    });
    if (ids.length === 0) {
      get().setNotice('No room without a ceiling on this storey.');
      return [];
    }
    const out: Id[] = [];
    commit((m) => {
      out.length = 0; // the transform may run twice (store.ts runCommitTransform)
      for (const id of ids) {
        const c = createCeilingFromRoom(m, id);
        if (c) out.push(c);
      }
      return m;
    }, 'ceiling.fromRooms');
    return out;
  },

  setExtrusionPart: (exId, part) => {
    const ex = get().model.extrusions[exId];
    if (!ex || (ex.part ?? null) === part || ex.part === 'footing') return;
    commit((m) => {
      const e = m.extrusions[exId];
      if (part === 'ceiling') makeCeiling(m, exId);
      else if (part === 'ramp') makeRamp(m, exId);
      else {
        delete e.part;
        delete e.ramp;
        delete e.tilt;
      }
      return m;
    }, 'part.set');
  },

  setCeilingHeight: (exId, height) => {
    const ex = get().model.extrusions[exId];
    if (ex?.part !== 'ceiling' || !Number.isFinite(height) || height < MIN_CEILING_HEIGHT || height === ex.baseOffset) return;
    commit((m) => {
      m.extrusions[exId].baseOffset = height;
      return m;
    }, 'ceiling.height');
  },

  setRamp: (exId, patch) => {
    if (get().model.extrusions[exId]?.part !== 'ramp') return;
    commit((m) => {
      patchRamp(m, exId, patch);
      return m;
    }, 'ramp.set');
  },

  generateFootings: (opts) => {
    let result = { created: [] as Id[], updated: [] as Id[], removed: [] as Id[] };
    commit((m) => {
      result = syncFootings(m, opts?.allStoreys ? null : get().activeLevelId);
      return m;
    }, 'footing.generate');
    if (result.created.length + result.updated.length + result.removed.length === 0)
      get().setNotice('No wall or column on this storey to put a footing under.');
    return result;
  },

  setFootingSize: (exId, patch) => {
    if (!get().model.extrusions[exId]?.footing) return;
    commit((m) => {
      patchFooting(m, exId, patch);
      return m;
    }, 'footing.size');
  },

  addCurtainWall: (wallId) => {
    const w = get().model.walls[wallId];
    if (!w) return [];
    if (openingsOfWall(get().model, wallId).length > 0) {
      get().setNotice('A curtain wall replaces the whole run: remove its doors and windows first.');
      return [];
    }
    get().ensureHostActive();
    const had = Object.values(get().spaces).some(
      (sp) => sp.object?.catalog?.id === curtainWallType.id && sp.object?.host === curtainWallType.kind,
    );
    const typeId = get().addOpeningTypeFromDefinition(curtainWallType);
    if (!typeId) return [];
    const out: Id[] = [];
    const before = get().model;
    commit((m) => {
      out.length = 0; // the transform may run twice (store.ts runCommitTransform)
      const wall = m.walls[wallId];
      const height = wallHeight(m, wall);
      for (let i = 0; i < wall.baseline.length - 1; i++) {
        const len = wallSegmentLength(m, wallId, i);
        if (!len) continue;
        const oid = createOpening(m, { wallId, segIndex: i, distance: 0, width: len, kind: 'window', sillHeight: 0, headHeight: height });
        if (!oid) continue;
        stampOpeningType(get(), m, oid, typeId);
        out.push(oid);
      }
      return m;
    }, 'curtainWall.add');
    // A type built now lives outside the model: file it under this step so one
    // Undo takes back the curtain wall and its type together.
    const past = get().history.past;
    if (!had && past[past.length - 1] === before) fileItemCreation(before, typeId);
    if (out.length === 0) get().setNotice('A curtain wall needs a straight wall run.');
    // Building the type switches Spaces, which clears the selection: the wall stays in hand.
    else if (get().selectedWallId !== wallId && get().model.walls[wallId]) get().selectWall(wallId);
    return out;
  },

  insertPartsDemo: () => {
    let viewIds: { ceiling: Id; footing: Id } = { ceiling: '', footing: '' };
    let wallId = '';
    commit((m) => {
      const r = insertPartsDemoRecord(m);
      viewIds = r.views;
      wallId = r.curtainWallId;
      return m;
    }, 'parts.demo');
    get().addCurtainWall(wallId);
    return viewIds;
  },
});
