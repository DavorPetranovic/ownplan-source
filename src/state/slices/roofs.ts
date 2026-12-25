/**
 * Roofs (v83): create, edit and delete through `commit`, each a labelled undo
 * step for the P1 action log. A new roof goes on the active storey unless the
 * spec names one, and takes the working renovation status.
 *
 * Stage 3: the Roof tool, selection, Move and the gable pick.
 *  - Tool, `outline` mode: the first click sets a corner; a second click off
 *    the axes places the rectangle on that diagonal; one near an axis starts
 *    an axis-locked outline that closes on its first point, or on a
 *    double-click / Enter (`finishRoofTool`), which adds the corner that
 *    closes it square.
 *  - Tool, `walls` mode ("Roof over walls"): a click inside a closed loop of
 *    walls places a roof on the loop's outer face (`wallLoopOuterBoundary`).
 *  - The tool reads `toolDefaults.roof`. A plate height of null means the top
 *    of the walls under the roof, else the storey height. A placed roof ends
 *    the tool and is selected, so its values show in Properties.
 *  - Gable ends: `roofGablePick` arms an edge pick on one roof's footprint in
 *    plan (RoofGableOverlay); each click toggles one edge's gable flag as one
 *    undo step; Escape ends it.
 *  - Roof parts (v101): the same pick with `mode` 'downpipe' or 'skylight'
 *    places that part at each click (`addRoofDownpipe`, `addRoofSkylight`).
 *    A skylight takes the project's first skylight type, else adopts the
 *    starter catalog skylight ({@link STARTER_SKYLIGHT_ID}).
 */
import {
  cleanRoofOpening,
  closeRoofOutline,
  faceAtPoint,
  makeId,
  resolveRoof,
  createRoof as createRoofRecord,
  insertRoofDemo as insertRoofDemoRecord,
  isRoofDiagonal,
  levelHeight,
  patchRoof,
  pointInPolygon,
  releaseWallsFromRoof as releaseWallsRecord,
  trimWallsToRoof as trimWallsRecord,
  wallsTrimmedTo,
  wallsUnderRoof,
  roofEdgesWithGableToggled,
  roofOrthoPoint,
  roofRectFootprint,
  wallHeight,
  wallLoopOuterBoundary,
  withReno,
  LEVEL_0_ID,
  type Id,
  type SceneModel,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import type { AppState, RoofToolState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newElementLayer, toolDefaultsOf } from './toolDefaults';
import { openingTypeNominalSize, pruneOpeningTypes, stampSkylightType } from './openingTypes';
import { fileItemCreation } from './spaces';

/** The catalog skylight a project without a skylight type adopts (types/skylight-flat-glazed.ts). */
export const STARTER_SKYLIGHT_ID = 'skylight-flat-glazed';
/** The size of an untyped skylight, or of a type without Width and Height (mm). */
export const DEFAULT_SKYLIGHT_SIZE = { width: 780, length: 980 };

type RoofsSlice = Pick<
  AppState,
  | 'createRoof'
  | 'updateRoof'
  | 'deleteRoof'
  | 'trimWallsToRoof'
  | 'releaseWallsFromRoof'
  | 'insertRoofDemo'
  | 'selectRoof'
  | 'roofTool'
  | 'startRoofTool'
  | 'setRoofToolCursor'
  | 'clickRoofTool'
  | 'finishRoofTool'
  | 'cancelRoofTool'
  | 'roofGablePick'
  | 'startRoofGablePick'
  | 'toggleRoofGable'
  | 'endRoofGablePick'
  | 'addRoofDownpipe'
  | 'addRoofSkylight'
  | 'updateRoofOpening'
  | 'removeRoofPart'
>;

/** Every other command stood down, the selection cleared (the Beam / Column tool pattern). */
const standDown = (): Partial<AppState> => ({
  stairTool: null,
  structuralTool: null,
  plantTool: null,
  lampTool: null,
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
  roofGablePick: null,
  ...clearedSelection(),
  linkSourceId: null,
  hover: null,
});

/** Highest wall top (above the storey) of the walls on `levelId` whose baseline lies inside `ring`; null = none. */
export const wallTopInside = (m: SceneModel, levelId: Id, ring: Vec2[]): number | null => {
  let top: number | null = null;
  for (const w of Object.values(m.walls)) {
    if ((w.levelId ?? LEVEL_0_ID) !== levelId || w.baseline.length < 2) continue;
    const a = w.baseline[0];
    const b = w.baseline[w.baseline.length - 1];
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (!pointInPolygon(mid, ring)) continue;
    const t = (w.baseOffset ?? 0) + wallHeight(m, w);
    if (top === null || t > top) top = t;
  }
  return top;
};

const pt = (p: [number, number]): [number, number] => [p[0], p[1]];
const near = (a: [number, number], b: [number, number], r: number): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= r;

export const createRoofsSlice: StoreSlice<RoofsSlice> = (set, get, commit) => {
  /** Place a roof from the tool on `footprint`; the tool stays armed for the next one (Escape ends it). */
  const placeFromTool = (footprint: Vec2[]): Id => {
    const s = get();
    const v = toolDefaultsOf(s).roof;
    const levelId = s.activeLevelId ?? LEVEL_0_ID;
    const plate = v.plateHeight ?? wallTopInside(s.model, levelId, footprint) ?? levelHeight(s.model, levelId);
    const id = s.createRoof({
      footprint,
      levelId,
      baseOffset: plate,
      pitch: v.pitch,
      overhang: v.overhang,
      vergeOverhang: v.vergeOverhang,
      thickness: v.thickness,
      ...(v.materialId && s.model.materials[v.materialId] ? { materialId: v.materialId } : {}),
      ...newElementLayer(s),
    });
    set({ roofTool: { mode: s.roofTool?.mode ?? 'outline', points: [], cursor: null }, ...clearedSelection() });
    return id;
  };

  const withNote = (tool: RoofToolState, note?: string): RoofToolState => {
    const next = { ...tool };
    if (note) next.note = note;
    else delete next.note;
    return next;
  };

  return {
    createRoof: (spec) => {
      let created = '' as Id;
      const levelId = spec.levelId ?? get().activeLevelId ?? undefined;
      commit((m) => {
        created = createRoofRecord(m, { ...spec, levelId });
        Object.assign(m.roofs![created], withReno(get().workingRenovationStatus ?? 'existing'));
        return m;
      }, 'roof.add');
      return created;
    },

    updateRoof: (id, patch) => {
      if (!get().model.roofs?.[id]) return;
      commit((m) => {
        patchRoof(m, id, patch);
        return m;
      }, 'roof.update');
    },

    deleteRoof: (id) => {
      if (!get().model.roofs?.[id]) return;
      commit((m) => {
        if (m.roofs) delete m.roofs[id];
        pruneOpeningTypes(m);
        releaseWallsRecord(m, id); // its walls get their own flat tops back
        return m;
      }, 'roof.delete');
      const s = get();
      if (s.selectedRoofId === id) set({ selectedRoofId: null });
      if (s.roofGablePick?.roofId === id) set({ roofGablePick: null });
    },

    trimWallsToRoof: (id) => {
      const m0 = get().model;
      if (!m0.roofs?.[id]) return 0;
      const under = wallsUnderRoof(m0, id);
      if (under.every((w) => m0.walls[w]?.topRoofId === id)) return 0;
      let n = 0;
      commit((m) => {
        n = trimWallsRecord(m, id).length;
        return m;
      }, 'roof.trimWalls');
      return n;
    },

    releaseWallsFromRoof: (id) => {
      if (wallsTrimmedTo(get().model, id).length === 0) return 0;
      let n = 0;
      commit((m) => {
        n = releaseWallsRecord(m, id).length;
        return m;
      }, 'roof.releaseWalls');
      return n;
    },

    insertRoofDemo: () => {
      let roofId = '' as Id;
      const levelId = get().activeLevelId ?? undefined;
      commit((m) => {
        roofId = insertRoofDemoRecord(m, levelId).roofId;
        return m;
      }, 'roof.demo');
      return roofId;
    },

    selectRoof: (id) => set({ ...clearedSelection(), selectedRoofId: id }),

    roofTool: null,

    startRoofTool: (mode = 'outline') => set({ ...standDown(), roofTool: { mode, points: [], cursor: null } }),

    setRoofToolCursor: (point) => {
      const tool = get().roofTool;
      if (tool) set({ roofTool: { ...tool, cursor: point ? pt(point) : null } });
    },

    clickRoofTool: (point, closeRadius = 1) => {
      const tool = get().roofTool;
      if (!tool) return null;
      const p = pt(point);
      if (tool.mode === 'walls') {
        const levelId = get().activeLevelId ?? LEVEL_0_ID;
        const ring = wallLoopOuterBoundary(get().model, p, levelId);
        if (!ring) {
          set({ roofTool: withNote(tool, 'No closed loop of walls around this point') });
          return null;
        }
        return placeFromTool(ring);
      }
      const pts = tool.points;
      if (pts.length === 0) {
        set({ roofTool: withNote({ ...tool, points: [p], cursor: p }) });
        return null;
      }
      if (pts.length === 1) {
        if (isRoofDiagonal(pts[0], p)) {
          const rect = roofRectFootprint(pts[0], p);
          return rect ? placeFromTool(rect) : null;
        }
        const q = roofOrthoPoint(pts[0], p);
        if (near(q, pts[0], 1)) return null;
        set({ roofTool: withNote({ ...tool, points: [...pts, q], cursor: q }) });
        return null;
      }
      // Back on the first point closes the outline.
      if (near(p, pts[0], Math.max(1, closeRadius))) return get().finishRoofTool();
      const last = pts[pts.length - 1];
      const q = roofOrthoPoint(last, p);
      // The second click of a double-click lands on the last point: nothing to add.
      if (near(q, last, 1)) return null;
      // A point straight on along the last segment's line extends it.
      const prev = pts[pts.length - 2];
      const sameLine =
        (Math.abs(prev[1] - last[1]) < 1 && Math.abs(q[1] - last[1]) < 1) || (Math.abs(prev[0] - last[0]) < 1 && Math.abs(q[0] - last[0]) < 1);
      const next = sameLine ? [...pts.slice(0, -1), q] : [...pts, q];
      set({ roofTool: withNote({ ...tool, points: next, cursor: q }) });
      return null;
    },

    finishRoofTool: () => {
      const tool = get().roofTool;
      if (!tool || tool.mode !== 'outline' || tool.points.length < 2) return null;
      const ring = closeRoofOutline(tool.points);
      if (!ring) {
        set({ roofTool: withNote(tool, 'This outline cannot close square') });
        return null;
      }
      return placeFromTool(ring);
    },

    cancelRoofTool: (step) => {
      const tool = get().roofTool;
      if (step && tool && tool.points.length > 0) set({ roofTool: withNote({ ...tool, points: [] }) });
      else set({ roofTool: null });
    },

    roofGablePick: null,

    startRoofGablePick: (id, mode) => {
      if (!get().model.roofs?.[id]) return;
      set({ ...standDown(), selectedRoofId: id, roofTool: null, roofGablePick: mode ? { roofId: id, mode } : { roofId: id } });
    },

    addRoofDownpipe: (roofId, at) => {
      if (!get().model.roofs?.[roofId]) return null;
      const id = makeId('dp');
      commit((m) => {
        const r = m.roofs![roofId];
        patchRoof(m, roofId, { downpipes: [...(r.downpipes ?? []), { id, at: pt(at) }] });
        return m;
      }, 'roof.downpipe');
      return id;
    },

    addRoofSkylight: (roofId, at, typeId) => {
      const r0 = get().model.roofs?.[roofId];
      if (!r0) return null;
      const res = resolveRoof(get().model, r0);
      if (res.status !== 'solved' || faceAtPoint(res.faces, pt(at)) < 0) {
        get().setNotice('Place a skylight on a face of the roof.');
        return null;
      }
      const spaces = get().spaces;
      const held = Object.values(spaces)
        .filter((sp) => sp.object?.host === 'skylight')
        .sort((a, b) => a.name.localeCompare(b.name));
      let spaceId: Id | null = typeId && spaces[typeId]?.object?.host === 'skylight' ? typeId : (held[0]?.id ?? null);
      // The starter type is adopted inside this step: one Undo takes back the
      // skylight and the new type Space together.
      let adopted: Id | null = null;
      if (!spaceId) {
        const known = new Set(Object.keys(get().spaces));
        spaceId = get().adoptCatalogType(STARTER_SKYLIGHT_ID, undefined, { fileLater: true });
        if (spaceId && !known.has(spaceId)) adopted = spaceId;
      }
      const id = makeId('sky');
      const before = get().model;
      commit((m) => {
        const type = spaceId ? stampSkylightType(get(), m, spaceId) : null;
        const size = openingTypeNominalSize(type ?? undefined);
        const r = m.roofs![roofId];
        patchRoof(m, roofId, {
          openings: [
            ...(r.openings ?? []),
            {
              id,
              at: pt(at),
              width: size.width ?? DEFAULT_SKYLIGHT_SIZE.width,
              length: size.height ?? DEFAULT_SKYLIGHT_SIZE.length,
              ...(type ? { typeId: type.id } : {}),
            },
          ],
        });
        return m;
      }, 'roof.skylight');
      if (adopted && get().model !== before) fileItemCreation(before, adopted);
      return id;
    },

    updateRoofOpening: (roofId, openingId, patch) => {
      const r = get().model.roofs?.[roofId];
      const o = r?.openings?.find((x) => x.id === openingId);
      if (!r || !o) return;
      commit((m) => {
        const next = { ...o };
        if (typeof patch.width === 'number' && patch.width > 0) next.width = patch.width;
        if (typeof patch.length === 'number' && patch.length > 0) next.length = patch.length;
        if ('typeId' in patch) {
          const type = patch.typeId ? stampSkylightType(get(), m, patch.typeId) : null;
          if (type) {
            if (next.typeId !== type.id) delete next.values;
            next.typeId = type.id;
          } else if (patch.typeId === null) {
            delete next.typeId;
            delete next.values;
          }
        }
        const clean = cleanRoofOpening(next);
        if (!clean) return m;
        patchRoof(m, roofId, { openings: m.roofs![roofId].openings!.map((x) => (x.id === openingId ? clean : x)) });
        pruneOpeningTypes(m);
        return m;
      }, 'roof.skylight.update');
    },

    removeRoofPart: (roofId, kind, id) => {
      const r = get().model.roofs?.[roofId];
      if (!r) return;
      const list = kind === 'downpipe' ? r.downpipes : r.openings;
      if (!list?.some((x) => x.id === id)) return;
      commit((m) => {
        const rr = m.roofs![roofId];
        if (kind === 'downpipe') patchRoof(m, roofId, { downpipes: (rr.downpipes ?? []).filter((x) => x.id !== id) });
        else {
          patchRoof(m, roofId, { openings: (rr.openings ?? []).filter((x) => x.id !== id) });
          pruneOpeningTypes(m);
        }
        return m;
      }, kind === 'downpipe' ? 'roof.downpipe.remove' : 'roof.skylight.remove');
    },

    toggleRoofGable: (id, edge) => {
      const r = get().model.roofs?.[id];
      if (!r || !(edge >= 0 && edge < r.footprint.length)) return;
      const edges = roofEdgesWithGableToggled(r, edge);
      commit((m) => {
        patchRoof(m, id, { edges });
        return m;
      }, 'roof.gable');
    },

    endRoofGablePick: () => set({ roofGablePick: null }),
  };
};
