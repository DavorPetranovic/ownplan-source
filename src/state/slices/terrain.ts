/**
 * Terrain (site mesh) slice (P0-T4): the terrain editing context
 * (`activeTerrainId`, enter/exit) plus its authoring commands — drawing
 * contours and spot heights inside an open terrain — and the palette-driven
 * terrain edits (rename / delete / layer / per-vertex elevation / contour-vertex
 * editing). The visible TIN surface is derived in core; this slice only edits
 * the authoring inputs.
 */
import {
  makeId,
  clipPolylineToRegion,
  ensureTerrainRegionProfile,
  deleteTerrainRegionProfile,
  editCrossesItself,
  pruneSolidOps,
  DEFAULT_MATERIAL_ID,
  envelopeAfterVertexInsert,
  envelopeAfterVertexDelete,
  setEdgeSetback,
  setSiteMaxHeight as setSiteMaxHeightOn,
  insertEnvelopeDemo as insertEnvelopeDemoRecord,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { freeformStandDown } from './freeformTool';
import { SELF_CROSSING_NOTICE } from './draw';

/**
 * Re-stitch the segment-soup from `clipPolylineToRegion` back into ordered point
 * chains: consecutive kept segments that share an endpoint join into one polyline,
 * a gap starts a new chain. Used to turn a boundary-trimmed contour back into
 * contour polylines (one per inside run).
 */
const stitchSegments = (segs: [[number, number], [number, number]][]): [number, number][][] => {
  const almost = (a: [number, number], b: [number, number]) =>
    Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
  const chains: [number, number][][] = [];
  let cur: [number, number][] = [];
  for (const [a, b] of segs) {
    if (cur.length === 0) cur = [a, b];
    else if (almost(cur[cur.length - 1], a)) cur.push(b);
    else {
      chains.push(cur);
      cur = [a, b];
    }
  }
  if (cur.length > 0) chains.push(cur);
  return chains;
};

type TerrainSlice = Pick<
  AppState,
  | 'activeTerrainId'
  | 'enterTerrain'
  | 'exitTerrain'
  | 'contour'
  | 'startContour'
  | 'addContourPoint'
  | 'setContourCursor'
  | 'setContourElevation'
  | 'setContourClosed'
  | 'removeLastContourPoint'
  | 'commitContour'
  | 'cancelContour'
  | 'spot'
  | 'startSpotPoints'
  | 'setSpotElevation'
  | 'setSpotCursor'
  | 'addSpotPoint'
  | 'cancelSpot'
  | 'region'
  | 'startRegion'
  | 'addRegionPoint'
  | 'setRegionCursor'
  | 'setRegionMaterial'
  | 'removeLastRegionPoint'
  | 'commitRegion'
  | 'cancelRegion'
  | 'setTerrainBaseMaterial'
  | 'setTerrainRegionMaterial'
  | 'setTerrainRegionRenovation'
  | 'setTerrainRegionSurfaceClass'
  | 'setTerrainRegionFinishedLevel'
  | 'deleteTerrainRegion'
  | 'renameTerrain'
  | 'deleteTerrain'
  | 'assignTerrainLayer'
  | 'setTerrainLineType'
  | 'setTerrainPen'
  | 'setTerrainGround'
  | 'setTerrainSectionDisplay'
  | 'setSiteMaxHeight'
  | 'setSiteEdgeSetback'
  | 'insertEnvelopeDemo'
  | 'setTerrainBoundaryElevation'
  | 'setTerrainContourElevation'
  | 'deleteTerrainContour'
  | 'startMoveContourVertex'
  | 'startMoveBoundaryVertex'
  | 'deleteTerrainHole'
  | 'addBoundaryVertex'
  | 'deleteBoundaryVertex'
  | 'addContourVertex'
  | 'deleteContourVertex'
  | 'setTerrainPointElevation'
  | 'deleteTerrainPoint'
>;

export const createTerrainSlice: StoreSlice<TerrainSlice> = (set, get, commit) => ({
  activeTerrainId: null,

  enterTerrain: (terrainId) => {
    if (!get().model.terrains[terrainId]) return;
    // Opening a terrain context: its internals become editable, everything else
    // dims (mirrors entering a group). Contexts are mutually exclusive.
    set({
      ...clearedSelection(),
      activeTerrainId: terrainId,
      activeGroupId: null,
      ...freeformStandDown(get()),
      activeSheetId: null, // entering a model context closes any open sheet
      palette: null,
      linkSourceId: null,
    });
  },

  exitTerrain: () =>
    set({ ...clearedSelection(), activeTerrainId: null, palette: null, linkSourceId: null }),

  contour: null,

  startContour: () => {
    const terrainId = get().activeTerrainId;
    if (!terrainId || !get().model.terrains[terrainId]) return; // only inside a terrain
    set({
      contour: { terrainId, elevation: 0, points: [], cursor: null, closed: false },
      // Owns the cursor: stand down the other pointer commands (mirrors measure).
      draw: null,
      measure: null,
      crop: null,
      setOrigin: null,
      rotateRef: null,
      spot: null,
      region: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      palette: null,
      ...clearedSelection(),
      activeTerrainId: terrainId, // author inside the terrain editing context
      activeGroupId: null,
      linkSourceId: null,
    });
  },

  addContourPoint: (point) => {
    const { contour } = get();
    if (!contour) return;
    set({ contour: { ...contour, points: [...contour.points, point] } });
  },

  setContourCursor: (point) => {
    const { contour } = get();
    if (!contour) return;
    set({ contour: { ...contour, cursor: point } });
  },

  setContourElevation: (z) => {
    const { contour } = get();
    if (!contour) return;
    set({ contour: { ...contour, elevation: z } });
  },

  setContourClosed: (closed) => {
    const { contour } = get();
    if (!contour) return;
    set({ contour: { ...contour, closed } });
  },

  removeLastContourPoint: () => {
    const { contour } = get();
    if (!contour || contour.points.length === 0) return;
    set({ contour: { ...contour, points: contour.points.slice(0, -1) } });
  },

  commitContour: () => {
    const { contour, model } = get();
    if (!contour || contour.points.length < 2) return; // a contour needs a segment
    const { terrainId, elevation, points, closed } = contour;
    const terrain = model.terrains[terrainId];
    if (!terrain) {
      set({ contour: null });
      return;
    }

    // Trim to the boundary: any part of the contour outside the terrain is
    // dropped, with a new vertex created where it crosses the boundary. A
    // contour that weaves out and back in yields one trimmed contour per inside
    // run. (Keeping contours inside the boundary also keeps the constrained
    // triangulation's break-lines non-crossing.)
    const ring = terrain.boundary.map((p) => [p[0], p[1]] as [number, number]);
    const poly = closed && points.length >= 2 ? [...points, points[0]] : points;
    const chains: [number, number][][] =
      ring.length >= 3 ? stitchSegments(clipPolylineToRegion(poly, { outer: ring, holes: [] })) : [poly];

    const usable = chains.filter((c) => c.length >= 2);
    if (usable.length > 0) {
      commit((m) => {
        const t = m.terrains[terrainId];
        if (!t) return m;
        for (const chain of usable) {
          const id = makeId('contour');
          t.contours[id] = { id, points: chain.map((p) => [p[0], p[1], elevation]), closed: false };
        }
        return m;
      });
    }
    // Re-arm a fresh contour at the same elevation for quick successive drawing.
    set({ contour: { terrainId, elevation, points: [], cursor: null, closed } });
  },

  cancelContour: () => set({ contour: null }),

  spot: null,

  startSpotPoints: () => {
    const terrainId = get().activeTerrainId;
    if (!terrainId || !get().model.terrains[terrainId]) return; // only inside a terrain
    set({
      spot: { terrainId, elevation: 0, cursor: null },
      draw: null,
      measure: null,
      crop: null,
      setOrigin: null,
      rotateRef: null,
      contour: null,
      region: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      palette: null,
      ...clearedSelection(),
      activeTerrainId: terrainId, // author inside the terrain editing context
      activeGroupId: null,
      linkSourceId: null,
    });
  },

  setSpotElevation: (z) => {
    const { spot } = get();
    if (!spot) return;
    set({ spot: { ...spot, elevation: z } });
  },

  setSpotCursor: (point) => {
    const { spot } = get();
    if (!spot) return;
    set({ spot: { ...spot, cursor: point } });
  },

  addSpotPoint: (point) => {
    const { spot } = get();
    if (!spot) return;
    const { terrainId, elevation } = spot;
    commit((m) => {
      const t = m.terrains[terrainId];
      if (!t) return m;
      const id = makeId('spot');
      t.points[id] = { id, position: [point[0], point[1], elevation] };
      return m;
    });
    // Stays armed for rapid placement until Escape.
  },

  cancelSpot: () => set({ spot: null }),

  region: null,

  startRegion: () => {
    const terrainId = get().activeTerrainId;
    if (!terrainId || !get().model.terrains[terrainId]) return; // only inside a terrain
    // Default to the first non-default material if one exists (so the split reads
    // immediately), else the default; the user re-picks in the HUD.
    const matIds = Object.keys(get().model.materials);
    const materialId = matIds.find((id) => id !== DEFAULT_MATERIAL_ID) ?? matIds[0] ?? DEFAULT_MATERIAL_ID;
    set({
      region: { terrainId, materialId, points: [], cursor: null },
      draw: null,
      measure: null,
      crop: null,
      setOrigin: null,
      rotateRef: null,
      contour: null,
      spot: null,
      move: null,
      split: null,
      pushpull: null,
      moveDim: null,
      palette: null,
      ...clearedSelection(),
      activeTerrainId: terrainId, // author inside the terrain editing context
      activeGroupId: null,
      linkSourceId: null,
    });
  },

  addRegionPoint: (point) => {
    const { region } = get();
    if (!region) return;
    set({ region: { ...region, points: [...region.points, point] } });
  },

  setRegionCursor: (point) => {
    const { region } = get();
    if (!region) return;
    set({ region: { ...region, cursor: point } });
  },

  setRegionMaterial: (materialId) => {
    const { region } = get();
    if (!region) return;
    set({ region: { ...region, materialId } });
  },

  removeLastRegionPoint: () => {
    const { region } = get();
    if (!region || region.points.length === 0) return;
    set({ region: { ...region, points: region.points.slice(0, -1) } });
  },

  commitRegion: () => {
    const { region, model } = get();
    if (!region || region.points.length < 3) return; // a region needs a closed polygon
    const { terrainId, materialId, points } = region;
    if (!model.terrains[terrainId]) {
      set({ region: null });
      return;
    }
    commit((m) => {
      const t = m.terrains[terrainId];
      if (!t) return m;
      const id = makeId('region');
      const count = Object.keys(t.regions).length + 1;
      t.regions[id] = {
        id,
        name: `Region ${count}`,
        outline: points.map((p) => [p[0], p[1]]),
        materialId,
      };
      // The outline is also a closed profile of real edges (pens / line types /
      // per-view hiding / edge picking — like other forms' outlines).
      ensureTerrainRegionProfile(m, t.regions[id]);
      return m;
    });
    // Re-arm a fresh region with the same material for quick successive drawing.
    set({ region: { terrainId, materialId, points: [], cursor: null } });
  },

  cancelRegion: () => set({ region: null }),

  // Terrain edits (palette-driven; each a single undoable step).
  renameTerrain: (terrainId, name) =>
    commit((m) => {
      const t = m.terrains[terrainId];
      const trimmed = name.trim();
      if (t && trimmed) t.name = trimmed;
      return m;
    }),

  deleteTerrain: (terrainId) => {
    commit((m) => {
      const t = m.terrains[terrainId];
      // Cascade: each region's outline profile + edges go with the terrain
      // (links + per-view overrides keyed by them are pruned too).
      if (t) for (const r of Object.values(t.regions ?? {})) deleteTerrainRegionProfile(m, r);
      delete m.terrains[terrainId];
      // v76: a terrain can be a boolean operand; drop or trim the ops it was in.
      pruneSolidOps(m);
      return m;
    });
    set((s) => ({
      selectedTerrainId: s.selectedTerrainId === terrainId ? null : s.selectedTerrainId,
      activeTerrainId: s.activeTerrainId === terrainId ? null : s.activeTerrainId,
      palette: null,
      contour: s.contour?.terrainId === terrainId ? null : s.contour,
      spot: s.spot?.terrainId === terrainId ? null : s.spot,
      region: s.region?.terrainId === terrainId ? null : s.region,
    }));
  },

  assignTerrainLayer: (terrainId, layerId) =>
    commit((m) => {
      const t = m.terrains[terrainId];
      if (!t) return m;
      if (layerId) t.layerId = layerId;
      else delete t.layerId;
      return m;
    }),

  setTerrainLineType: (terrainId, lineTypeId) =>
    commit((m) => {
      const t = m.terrains[terrainId];
      if (!t) return m;
      if (lineTypeId) t.lineTypeId = lineTypeId;
      else delete t.lineTypeId;
      return m;
    }),

  setTerrainPen: (terrainId, penId) =>
    commit((m) => {
      const t = m.terrains[terrainId];
      if (!t) return m;
      if (penId) t.penId = penId;
      else delete t.penId;
      return m;
    }),

  insertEnvelopeDemo: () => {
    commit((m) => {
      insertEnvelopeDemoRecord(m);
      return m;
    }, 'envelope.demo');
  },

  setTerrainGround: (terrainId, kind) =>
    commit((m) => {
      const t = m.terrains[terrainId];
      if (!t) return m;
      if (kind === 'finished') t.ground = 'finished';
      else delete t.ground;
      return m;
    }),

  setTerrainSectionDisplay: (terrainId, patch) =>
    commit((m) => {
      const t = m.terrains[terrainId];
      if (!t) return m;
      const next: Record<string, unknown> = { ...(t.sectionDisplay ?? {}) };
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined || v === false) delete next[k];
        else next[k] = v;
      }
      // Defaults are absent: full fill and the band depth fall back on read.
      if (next.poche === 'full') delete next.poche;
      if (Object.keys(next).length) t.sectionDisplay = next as typeof t.sectionDisplay;
      else delete t.sectionDisplay;
      return m;
    }),

  setSiteMaxHeight: (terrainId, mm) =>
    commit((m) => {
      const t = m.terrains[terrainId];
      if (t) setSiteMaxHeightOn(t, mm);
      return m;
    }),

  setSiteEdgeSetback: (terrainId, edge, patch) =>
    commit((m) => {
      const t = m.terrains[terrainId];
      if (t) setEdgeSetback(t, edge, patch);
      return m;
    }),

  setTerrainBoundaryElevation: (terrainId, index, z) =>
    commit((m) => {
      const v = m.terrains[terrainId]?.boundary[index];
      if (v) v[2] = z;
      return m;
    }),

  setTerrainContourElevation: (terrainId, contourId, z) =>
    commit((m) => {
      const c = m.terrains[terrainId]?.contours[contourId];
      if (c) c.points = c.points.map((p) => [p[0], p[1], z]);
      return m;
    }),

  deleteTerrainContour: (terrainId, contourId) => {
    commit((m) => {
      const t = m.terrains[terrainId];
      if (t) delete t.contours[contourId];
      return m;
    });
    set({ palette: null });
  },

  startMoveContourVertex: (terrainId, contourId, index) => {
    const v = get().model.terrains[terrainId]?.contours[contourId]?.points[index];
    if (!v) return;
    set({
      // The node is its own base point: it follows the cursor and snaps there.
      move: { target: { kind: 'contourVertex', terrainId, contourId, index }, base: [v[0], v[1]], dx: 0, dy: 0, keyboard: false },
      // Keep the palette open (like startMove): it renders the shared MoveControls.
      split: null,
      pushpull: null,
      draw: null,
      linkSourceId: null,
    });
  },

  addBoundaryVertex: (terrainId, index) => {
    const b = get().model.terrains[terrainId]?.boundary;
    if (!b || b.length < 3) return;
    const n = b.length;
    // Split segment `index` (index → index+1, wrapping) at its midpoint; the new
    // vertex interpolates the endpoints' elevations, then a move starts so the
    // user places it — "add a vertex, then position it", like a contour vertex.
    const a = b[index % n];
    const q = b[(index + 1) % n];
    const mid: [number, number, number] = [(a[0] + q[0]) / 2, (a[1] + q[1]) / 2, (a[2] + q[2]) / 2];
    const newIndex = (index % n) + 1;
    commit((m) => {
      const t = m.terrains[terrainId];
      if (t) {
        t.boundary.splice(newIndex, 0, mid);
        envelopeAfterVertexInsert(t, newIndex);
      }
      return m;
    });
    get().startMoveBoundaryVertex(terrainId, newIndex);
  },

  deleteBoundaryVertex: (terrainId, index) => {
    const b = get().model.terrains[terrainId]?.boundary;
    // A boundary keeps at least a triangle.
    if (!b || b.length <= 3 || index < 0 || index >= b.length) return false;
    // Nor may the rest cross itself, as the draw tool refuses it.
    const ring = b.map((p): [number, number] => [p[0], p[1]]);
    if (editCrossesItself(ring, ring.filter((_, i) => i !== index))) {
      get().setNotice(SELF_CROSSING_NOTICE);
      return false;
    }
    commit((m) => {
      const t = m.terrains[terrainId];
      if (t) {
        t.boundary.splice(index, 1);
        envelopeAfterVertexDelete(t, index);
      }
      return m;
    });
    set({ palette: null });
    return true;
  },

  deleteTerrainHole: (terrainId, holeIndex) => {
    commit((m) => {
      const t = m.terrains[terrainId];
      if (!t?.holes?.[holeIndex]) return m;
      t.holes.splice(holeIndex, 1);
      if (t.holes.length === 0) delete t.holes;
      return m;
    });
    set({ palette: null });
  },

  startMoveBoundaryVertex: (terrainId, index) => {
    const v = get().model.terrains[terrainId]?.boundary[index];
    if (!v) return;
    set({
      // The node is its own base point: it follows the cursor and snaps there.
      move: { target: { kind: 'boundaryVertex', terrainId, index }, base: [v[0], v[1]], dx: 0, dy: 0, keyboard: false },
      // Keep the palette open (like startMove): it renders the shared MoveControls.
      split: null,
      pushpull: null,
      draw: null,
      linkSourceId: null,
    });
  },

  addContourVertex: (terrainId, contourId, index) => {
    const c = get().model.terrains[terrainId]?.contours[contourId];
    if (!c || c.points.length < 2) return;
    const n = c.points.length;
    // Insert at the midpoint of the segment *after* `index` (wrap when closed;
    // for the last vertex of an open contour, use the preceding segment). The
    // new vertex inherits the contour's (shared) elevation, then a move starts
    // so the user positions it — "add a vertex, then place it", like an edge.
    const hasNext = c.closed || index < n - 1;
    const i = hasNext ? index : index - 1; // segment i → i+1
    const a = c.points[i];
    const b = c.points[(i + 1) % n];
    const mid: [number, number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, a[2]];
    const newIndex = i + 1;
    commit((m) => {
      const cc = m.terrains[terrainId]?.contours[contourId];
      if (cc) cc.points.splice(newIndex, 0, mid);
      return m;
    });
    get().startMoveContourVertex(terrainId, contourId, newIndex);
  },

  deleteContourVertex: (terrainId, contourId, index) => {
    commit((m) => {
      const cc = m.terrains[terrainId]?.contours[contourId];
      if (!cc) return m;
      cc.points.splice(index, 1);
      // A contour needs at least a segment; drop it entirely if it falls below 2.
      if (cc.points.length < 2) delete m.terrains[terrainId]!.contours[contourId];
      return m;
    });
    set({ palette: null });
  },

  setTerrainPointElevation: (terrainId, pointId, z) =>
    commit((m) => {
      const sp = m.terrains[terrainId]?.points[pointId];
      if (sp) sp.position = [sp.position[0], sp.position[1], z];
      return m;
    }),

  deleteTerrainPoint: (terrainId, pointId) => {
    commit((m) => {
      const t = m.terrains[terrainId];
      if (t) delete t.points[pointId];
      return m;
    });
    set({ palette: null });
  },

  setTerrainBaseMaterial: (terrainId, materialId) =>
    commit((m) => {
      const t = m.terrains[terrainId];
      if (!t) return m;
      if (materialId) t.materialId = materialId;
      else delete t.materialId;
      return m;
    }),

  setTerrainRegionMaterial: (terrainId, regionId, materialId) =>
    commit((m) => {
      const r = m.terrains[terrainId]?.regions[regionId];
      if (r) r.materialId = materialId;
      return m;
    }),

  // Per-region renovation status (absent = follow the terrain). An explicit
  // status is stored even when it is 'existing', so a region can stay Existing
  // under a Proposed/Demolition parent; only `null` (Follow terrain) clears it.
  setTerrainRegionRenovation: (terrainId, regionId, status) =>
    commit((m) => {
      const r = m.terrains[terrainId]?.regions[regionId];
      if (!r) return m;
      if (status) r.renovation = status;
      else delete r.renovation;
      return m;
    }),

  setTerrainRegionSurfaceClass: (terrainId, regionId, surfaceClass) =>
    commit((m) => {
      const r = m.terrains[terrainId]?.regions[regionId];
      if (!r) return m;
      if (surfaceClass) r.surfaceClass = surfaceClass;
      else delete r.surfaceClass;
      return m;
    }),

  setTerrainRegionFinishedLevel: (terrainId, regionId, level) =>
    commit((m) => {
      const r = m.terrains[terrainId]?.regions[regionId];
      if (!r) return m;
      if (level !== null && Number.isFinite(level)) r.finishedLevel = level;
      else delete r.finishedLevel;
      return m;
    }),

  deleteTerrainRegion: (terrainId, regionId) => {
    commit((m) => {
      const t = m.terrains[terrainId];
      const r = t?.regions[regionId];
      if (r) deleteTerrainRegionProfile(m, r);
      if (t) delete t.regions[regionId];
      return m;
    });
    set({ palette: null });
  },
});
