/**
 * Polygon-draw slice (P0-T4). `region` creates a closed profile + solid
 * extrusion (or a terrain boundary when `mode === 'terrain'`); `hole` cuts a
 * hole into the target extrusion. Shapes (polygon / rectangle / rotated
 * rectangle) all finalize through one `finalizeDrawPoints`. The mouse always
 * drives unlocked axes; typing a value locks just that axis.
 */
import { cloneData } from '@core/cloneData';
import {
  makeId,
  offsetDrawnOutline,
  slabTypeThickness,
  createPolygonProfile,
  createOpenPathProfile,
  createFilledRegion,
  createWall,
  wallThickness,
  addMemberToDef,
  axisRectCorners,
  rotatedRectCorners,
  applyRegionBoolean,
  withReno,
  polylineTrailingTangent,
  tangentArcSweep,
  type RegionBooleanOp,
  type RegionTarget,
  regionTargetNoun,
  type BooleanFailure,
  DEFAULT_PLAN_CUT_HEIGHT,
  boundaryCentre,
  ringCrossesItself,
  ringsCross,
  profileRing,
  isArc,
  tessellateArc,
  ARC_TOL_MM,
  type SceneModel,
  type TextBoxShape,
  retainingFromTerrain,
  terrainElevationSampler,
  levelElevationOf,
  FENCE_HEIGHT,
  FENCE_THICKNESS,
  RETAINING_HEIGHT,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useDisplayPrefs } from '../displayPrefs';
import type { AppState, DrawState } from '../store';
import type { StoreSlice } from './types';
import { afterDraw, drawRepeats, freshDraw } from '../drawRepeat';
import { clearedSelection } from './clearTransient';

/**
 * Sweep for the segment completing at `next`: in arc mode (point-by-point
 * `polygon` draw) an arc tangent to the trailing segment, else straight (0).
 * The first segment has no predecessor tangent, so it is always straight.
 */
const nextSegmentSweep = (draw: DrawState, next: [number, number]): number => {
  if (!draw.arcMode || draw.shape !== 'polygon' || draw.points.length < 1) return 0;
  const tangent = polylineTrailingTangent(draw.points, draw.sweeps ?? []);
  if (!tangent) return 0;
  return tangentArcSweep(tangent, draw.points[draw.points.length - 1], next);
};

import { DEFAULT_EXTRUSION_HEIGHT, toolDefaultsOf, newElementLayer } from './toolDefaults';
export { DEFAULT_EXTRUSION_HEIGHT };

type DrawSlice = Pick<
  AppState,
  | 'draw'
  | 'startDrawRegion'
  | 'startDrawTerrain'
  | 'startDrawHole'
  | 'startDrawFilledRegion'
  | 'startDrawPlanRegion'
  | 'startDrawRoom'
  | 'startDrawTextBox'
  | 'startRegionAdd'
  | 'startRegionSubtract'
  | 'notice'
  | 'setNotice'
  | 'startDrawPolyline'
  | 'startDrawReferenceLine'
  | 'startDrawWall'
  | 'setDrawShape'
  | 'toggleDrawArc'
  | 'addDrawPoint'
  | 'setDrawCursor'
  | 'setDrawDelta'
  | 'commitDrawPoint'
  | 'commitDrawShape'
  | 'removeLastDrawPoint'
  | 'closeDraw'
  | 'cancelDraw'
>;

/** User-facing reason a region boolean was rejected (shown in the StatusBar). */
const rejectMessage = (op: RegionBooleanOp, reason: BooleanFailure | 'oneRing', target?: RegionTarget): string => {
  const noun = regionTargetNoun(target);
  if (reason === 'oneRing') return 'That would split the outline into pieces, or cut a hole it cannot keep.';
  if (reason === 'disjoint') return `Added area must overlap the ${noun}.`;
  if (reason === 'empty') return `That would remove the whole ${noun}.`;
  if (reason === 'noop')
    return op === 'add' ? `That area is already inside the ${noun}.` : `That area doesn't overlap the ${noun}.`;
  if (reason === 'tilted') return "Tilted solids can't be reshaped by area booleans yet.";
  return 'Couldn’t apply that area.';
};


/** Shown when a drawn area's outline crosses itself (a bow-tie: no single intended region). */
export const SELF_CROSSING_NOTICE = 'Shape crosses itself.';
/** Shown when a drawn hole crosses its solid's outline or another hole. */
export const HOLE_CROSSING_NOTICE = 'Hole crosses the solid’s outline or another hole.';

/** The drawn loop as the profile will store it: arc segments tessellated, open ring. */
const drawnRing = (points: Vec2[], sweeps: readonly number[] | undefined): Vec2[] => {
  if (!sweeps?.some((s) => isArc(s))) return points;
  const ring: Vec2[] = [];
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    const s = sweeps[i];
    if (isArc(s)) ring.push(...tessellateArc(p, q, s, ARC_TOL_MM).slice(0, -1));
    else ring.push(p);
  });
  return ring;
};

/**
 * Why a drawn closed area must be refused, or null. A self-crossing outline is
 * undefined input for the area booleans (user decision Q7 = d, see
 * core/geometry/ringCrossing.ts), so no area tool commits one; a drawn hole
 * must also not cross its solid's outline or another hole.
 */
const crossingNotice = (m: SceneModel, draw: DrawState, ring: Vec2[], hasArcs: boolean): string | null => {
  // A ring with tessellated arcs is judged at the tessellation's own sag (ARC_TOL_MM).
  if (ringCrossesItself(ring, hasArcs ? ARC_TOL_MM : undefined)) return SELF_CROSSING_NOTICE;
  if (draw.mode === 'hole' && draw.targetExtrusionId) {
    const ex = m.extrusions[draw.targetExtrusionId];
    if (ex) {
      for (const pid of [ex.outerProfileId, ...ex.holeProfileIds]) {
        const other = m.profiles[pid] ? profileRing(m, pid) : [];
        // Stored outlines and holes have their arcs tessellated at ARC_TOL_MM: a hole touching
        // (or just inside) an arc lies up to that sag outside the chord, so contacts use that tolerance.
        if (other.length >= 3 && ringsCross(ring, other, ARC_TOL_MM)) return HOLE_CROSSING_NOTICE;
      }
    }
  }
  return null;
};

/** Two plan points closer than 1e-6 mm count as one point. */
const samePoint = (a: readonly number[], b: readonly number[]): boolean =>
  Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;

export const createDrawSlice: StoreSlice<DrawSlice> = (set, get, commit) => {
  // Auto-clear token for the transient `notice` — the newest message wins, so a
  // stale timeout never wipes a fresher notice.
  let noticeToken = 0;

  /**
   * Build a closed profile (a new region solid, terrain boundary, or a hole in
   * the draw's target extrusion) from an explicit vertex loop and end the draw
   * command. Shared by `closeDraw` and `commitDrawShape` so both go through one
   * finalize + undo step. No-op when the loop has fewer than 3 points.
   */
  const finalizeDrawPoints = (draw: DrawState, loop: [number, number][], closed = false) => {
    // Drop a point that repeats the one before it (a double-click places two):
    // its zero-length segment and that segment's sweep go with it, so a wall or
    // path is never built from coincident points.
    const points: [number, number][] = [];
    const keptSweeps: number[] = [];
    loop.forEach((p, i) => {
      const prev = points[points.length - 1];
      if (prev && samePoint(prev, p)) return;
      if (i > 0 && draw.sweeps) keptSweeps.push(draw.sweeps[i - 1] ?? 0);
      points.push([p[0], p[1]]);
    });
    // An open path / wall needs only one segment (2 points); closed shapes need 3.
    const openMode = draw.mode === 'polyline' || draw.mode === 'wall' || draw.mode === 'railing';
    if (points.length < (openMode ? 2 : 3)) return;
    // A closed polyline needs ≥ 3 points to enclose an area.
    if (closed && points.length < 3) return;

    // A rectangle / rotated-rectangle method yields a 4-corner list. For an *open*
    // run (wall / polyline) we re-append the first corner so the run forms a
    // complete rectangle outline; a closed polyline keeps its raw corners (the
    // profile wraps the last edge back to the first), and region / hole close
    // implicitly through their profile.
    const pathPoints =
      !closed && openMode && draw.shape !== 'polygon' && points.length >= 3 ? [...points, points[0]] : points;

    // New elements are stamped with the current working renovation status
    // ('existing' spreads nothing — absent = existing). Copies/paste keep their
    // source status; only fresh creation reads the working status.
    const reno = withReno(get().workingRenovationStatus);
    // The layer new elements go on, and each tool's own values (Properties,
    // while the tool is armed).
    const layer = newElementLayer(get());
    const tools = toolDefaultsOf(get());

    // Per-segment sweeps apply only to the point-by-point (`polygon`) method;
    // rectangle methods are always straight.
    const sweeps = draw.shape === 'polygon' && draw.sweeps ? keptSweeps : undefined;

    if (draw.mode === 'wall') {
      // One wall per run (v77, walls are stored as segments), all in one commit
      // so the chain is one undo step. A chain of several runs shares a
      // `chainId` so its corners stay continuous where other walls meet them.
      const count = Object.keys(get().model.walls).length + 1;
      const levelId = get().activeLevelId;
      // The Wall tool's values (Properties, while the tool is armed).
      const wd = tools.wall;
      // A fence or retaining wall (v104): its own name, a fence's slim body and
      // height, and a retaining wall's base and height read from the terrain.
      const site = draw.siteKind;
      const word = site === 'fence' ? 'Fence' : site === 'retaining' ? 'Retaining Wall' : 'Wall';
      const sample = site === 'retaining' ? terrainElevationSampler(get().model) : null;
      commit((m) => {
        const runs = pathPoints.length - 1;
        let chainId: string | undefined;
        for (let i = 0; i < runs; i++) {
          const sweep = sweeps?.[i];
          const wid = createWall(m, [pathPoints[i], pathPoints[i + 1]], `${word} ${count + i}`, {
            levelId,
            thickness: site === 'fence' ? FENCE_THICKNESS : wd.thickness,
            justification: wd.justification,
            ...(sweep !== undefined ? { sweeps: [sweep] } : {}),
          });
          // The tool's wall type (v96), while it still exists: it sets the
          // thickness. A fence keeps its own slim body and takes no type.
          if (site !== 'fence' && wd.wallTypeId && m.wallTypes?.[wd.wallTypeId]) {
            m.walls[wid].wallTypeId = wd.wallTypeId;
            m.walls[wid].thickness = wallThickness(m, m.walls[wid]);
          }
          if (wd.height !== null) m.walls[wid].height = wd.height;
          if (wd.baseOffset !== 0) m.walls[wid].baseOffset = wd.baseOffset;
          if (site) {
            m.walls[wid].siteKind = site;
            if (wd.height === null) m.walls[wid].height = site === 'fence' ? FENCE_HEIGHT : RETAINING_HEIGHT;
            const fit = sample ? retainingFromTerrain(m, m.walls[wid], sample) : null;
            // Typed values win: a typed height keeps its value (the base still
            // sits on the low side's ground), a typed base offset keeps its base.
            if (fit) {
              if (wd.height === null) m.walls[wid].height = Math.round(fit.height);
              if (wd.baseOffset === 0) m.walls[wid].baseOffset = Math.round(fit.base - levelElevationOf(m, levelId));
            }
          }
          Object.assign(m.walls[wid], reno, layer);
          if (runs > 1) {
            chainId ??= wid;
            m.walls[wid].chainId = chainId;
          }
        }
        return m;
      });
      set(afterDraw(draw));
      return;
    }

    // Railing (v95): one railing along the drawn path, open (a rectangle method
    // closes it), on the active storey.
    if (draw.mode === 'railing') {
      const ring = pathPoints.length >= 4 && samePoint(pathPoints[0], pathPoints[pathPoints.length - 1]);
      get().addRailing({
        path: (ring ? pathPoints.slice(0, -1) : pathPoints).map((p): [number, number] => [p[0], p[1]]),
        ...(ring || closed ? { closed: true } : {}),
      });
      set(afterDraw(draw));
      return;
    }

    if (draw.mode === 'polyline') {
      const { activeGroupId } = get();
      const count =
        Object.values(get().model.profiles).filter((p) => p.type === 'openPath').length + 1;
      const levelId = get().activeLevelId;
      commit((m) => {
        const inGroup = activeGroupId != null && !!m.groups[activeGroupId];
        // Inside an open group the path is a group member: its points already
        // arrive in the group's local frame (the overlay converts), so the stored
        // coords are local and the group transform + level govern display — just
        // like a region solid drawn in-group. At top level it's loose linework
        // pinned to the active storey.
        const name = draw.construction ? `Reference ${count}` : `Polyline ${count}`;
        const pid = inGroup
          ? createOpenPathProfile(m, pathPoints, name, undefined, undefined, closed, sweeps)
          : createOpenPathProfile(m, pathPoints, name, levelId, undefined, closed, sweeps);
        Object.assign(m.profiles[pid], reno, layer);
        if (draw.construction) m.profiles[pid].construction = true;
        // The tool's pen and line type, while those resources still exist.
        const { penId, lineTypeId } = tools.polyline;
        for (const eid of m.profiles[pid].edgeIds) {
          const e = m.edges[eid];
          if (!e) continue;
          if (penId && m.pens[penId]) e.penId = penId;
          if (lineTypeId && m.lineTypes[lineTypeId]) e.lineTypeId = lineTypeId;
        }
        if (inGroup) addMemberToDef(m, m.groups[activeGroupId!], pid);
        return m;
      });
      set(afterDraw(draw));
      return;
    }

    // Every mode below draws a closed area (region, hole, terrain, filled region,
    // Add / Subtract area): refuse an outline that crosses itself before anything commits.
    // A region solid keeps its arcs (createPolygonProfile) and a planting area stores them as
    // short chords; the other modes store the chord of each arc.
    const keepsArcs = (draw.mode === 'region' || draw.mode === 'plantingArea') && !!sweeps?.some((s) => isArc(s));
    const crossing = crossingNotice(get().model, draw, keepsArcs ? drawnRing(points, sweeps) : points, keepsArcs);
    if (crossing) {
      set(afterDraw(draw));
      get().setNotice(crossing);
      return;
    }

    if (draw.mode === 'terrain') {
      const count = Object.keys(get().model.terrains).length + 1;
      const id = makeId('terrain');
      commit((m) => {
        m.terrains[id] = {
          id,
          name: `Terrain ${count}`,
          // Boundary vertices start flat at Z=0; relief comes from contours/points.
          boundary: points.map((p) => [p[0], p[1], 0]),
          points: {},
          contours: {},
          regions: {},
          ...reno,
          ...layer,
        };
        return m;
      });
      // Auto-enter the new terrain: you just made it, now edit it (Contour / Spot
      // tools live inside the context). Mirrors how a fresh group reads as a unit.
      set({ draw: null, activeTerrainId: id, activeGroupId: null });
      return;
    }

    if (draw.mode === 'regionAdd' || draw.mode === 'regionSubtract') {
      const target = draw.regionTarget;
      set({ draw: null });
      if (!target) return;
      const op: RegionBooleanOp = draw.mode === 'regionAdd' ? 'add' : 'subtract';
      // Classify on a throwaway clone first so a rejected gesture (no overlap /
      // total cut) never records a useless undo step — `commit` always pushes.
      const probe = applyRegionBoolean(cloneData(get().model), target, op, points);
      if (!probe.ok) {
        get().setNotice(rejectMessage(op, probe.reason ?? 'degenerate', target));
        return;
      }
      commit((m) => {
        applyRegionBoolean(m, target, op, points);
        return m;
      });
      return;
    }

    if (draw.mode === 'filledRegion') {
      const { activeGroupId } = get();
      const count = Object.keys(get().model.filledRegions).length + 1;
      const levelId = get().activeLevelId;
      commit((m) => {
        const inGroup = activeGroupId != null && !!m.groups[activeGroupId];
        // Inside an open group the region is a group member: its points already
        // arrive in the group's local frame (the overlay converts), so the stored
        // coords are local and the group transform + level govern display — just
        // like a region solid or polyline drawn in-group. At top level it's pinned
        // to the active storey.
        const toolFill = tools.fill.fillId;
        const fillOpt = toolFill && m.fills[toolFill] ? { fillId: toolFill } : {};
        const frId = inGroup
          ? createFilledRegion(m, points, `Fill ${count}`, fillOpt)
          : createFilledRegion(m, points, `Fill ${count}`, { levelId, ...fillOpt });
        Object.assign(m.filledRegions[frId], reno, layer);
        if (inGroup) addMemberToDef(m, m.groups[activeGroupId!], frId);
        return m;
      });
      set(afterDraw(draw));
      return;
    }

    // Plan region (v73): an area of the active storey's plan with its own view
    // range. It starts at the storey's own range so nothing jumps; the cut
    // height is then set in Storey settings. Turns the plan cut display on so
    // the region has something to show.
    // Room by outline (v85): a drawn room on the active storey.
    if (draw.mode === 'room') {
      const id = get().addRoom({ boundary: points.map((p): [number, number] => [p[0], p[1]]) });
      set(afterDraw(draw));
      if (!id) get().setNotice('Room: the outline encloses no area.');
      return;
    }

    if (draw.mode === 'plantingArea') {
      const id = get().addPlantingArea(drawnRing(points, sweeps));
      set(afterDraw(draw));
      if (!id) get().setNotice('Planting area: the outline encloses no area.');
      return;
    }

    // Text box (v112): the outline becomes real edges, a drawn arc an arc edge, as a
    // filled region's does. It goes to its note, or arms the text tool to place a
    // new note at the box's centre (the tool's ghost wraps in the chord ring).
    if (draw.mode === 'textBox') {
      const arcs = !!sweeps?.some((s) => isArc(s));
      const ring = arcs ? drawnRing(points, sweeps) : points;
      set({ draw: null });
      if (ringCrossesItself(ring, arcs ? ARC_TOL_MM : undefined)) {
        if (!draw.textBoxTarget) set({ draw: freshDraw(draw) });
        get().setNotice(SELF_CROSSING_NOTICE);
        return;
      }
      const box: TextBoxShape = { points: points.map((p): Vec2 => [p[0], p[1]]), ...(arcs ? { sweeps: [...sweeps!] } : {}) };
      if (draw.textBoxTarget) {
        if (get().setTextBox(draw.textBoxTarget, box)) get().selectAnnotation(draw.textBoxTarget);
        return;
      }
      get().startTextTool();
      const tool = get().textTool;
      if (tool) set({ textTool: { ...tool, space: draw.textSpace ?? tool.space, boundary: ring.map((p): Vec2 => [p[0], p[1]]), box, cursor: boundaryCentre(ring) } });
      return;
    }

    if (draw.mode === 'planRegion') {
      const levelId = get().activeLevelId;
      const level = get().model.levels[levelId];
      const id = makeId('planRegion');
      const count = Object.keys(get().model.planRegions ?? {}).length + 1;
      commit((m) => {
        m.planRegions = m.planRegions ?? {};
        m.planRegions[id] = {
          id,
          levelId,
          outline: points.map((p) => [p[0], p[1]]),
          cutHeight: level?.cutHeight ?? DEFAULT_PLAN_CUT_HEIGHT,
          name: `Plan region ${count}`,
        };
        return m;
      });
      set(afterDraw(draw));
      if (!useDisplayPrefs.getState().planCut) useDisplayPrefs.getState().setPlanCut(true);
      return;
    }

    if (draw.mode === 'region') {
      const { activeGroupId } = get();
      const count = Object.keys(get().model.extrusions).length + 1;
      // New slabs are named "Slab N" (Dev Note 2026-11-10); a revolve editor's
      // shapes become lathe sections and keep the Region / Solid names.
      const inRevolve = !!get().spaces[get().activeSpaceId]?.revolve;
      // The Slab tool's values (Properties, while the tool is armed); a lathe section has none.
      const sd = tools.slab;
      // The Slab tool's slab type and edge offset (v89). The offset moves a
      // straight-edged outline off the drawn line; an outline with arcs, or one
      // the offset would turn over, is kept as drawn.
      const slabType = !inRevolve && sd.slabTypeId ? get().model.slabTypes?.[sd.slabTypeId] : undefined;
      const wantOffset = !inRevolve && !!sd.edgeOffset && !(sweeps ?? []).some((s) => isArc(s));
      const offsetPoints = wantOffset ? offsetDrawnOutline(points, sd.edgeOffset!) : null;
      commit((m) => {
        const profileId = createPolygonProfile(m, offsetPoints ?? points, `${inRevolve ? 'Region' : 'Slab'} ${count}`, undefined, sweeps);
        const exId = makeId('extrusion');
        m.extrusions[exId] = {
          id: exId,
          name: `${inRevolve ? 'Solid' : 'Slab'} ${count}`,
          type: 'extrudeRegion',
          outerProfileId: profileId,
          holeProfileIds: [],
          height: inRevolve ? DEFAULT_EXTRUSION_HEIGHT : slabType ? slabTypeThickness(slabType) : sd.height,
          ...(slabType ? { slabTypeId: slabType.id } : {}),
          ...(offsetPoints ? { edgeOffset: sd.edgeOffset } : {}),
          ...(!inRevolve && sd.baseOffset !== 0 ? { baseOffset: sd.baseOffset } : {}),
          ...reno,
          ...(inRevolve ? {} : layer),
        };
        // Drawing inside an open group adds the new solid to that group. Points
        // already arrive in the group's local frame (the overlay converts), so
        // the geometry is stored local and the group transform places it.
        if (activeGroupId && m.groups[activeGroupId]) {
          addMemberToDef(m, m.groups[activeGroupId], exId);
        }
        return m;
      });
    } else if (draw.targetExtrusionId) {
      const exId = draw.targetExtrusionId;
      commit((m) => {
        const ex = m.extrusions[exId];
        if (!ex) return m;
        const holeCount = ex.holeProfileIds.length + 1;
        const profileId = createPolygonProfile(m, points, `Hole ${holeCount}`);
        ex.holeProfileIds = [...ex.holeProfileIds, profileId];
        return m;
      });
    }
    set(afterDraw(draw));
  };

  return {
    draw: null,
    notice: null,

    setNotice: (message) => {
      set({ notice: message });
      if (message) {
        const token = ++noticeToken;
        setTimeout(() => {
          if (noticeToken === token) set({ notice: null });
        }, 4000);
      }
    },

    startDrawRegion: (shape = 'polygon') =>
      set({
        draw: { mode: 'region', shape, points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
        palette: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    // A 2D filled region (poché area) — drawn like a region, but creates a
    // first-class FilledRegion (boolean-editable, hole-capable) instead of a solid.
    startDrawFilledRegion: (shape = 'polygon') =>
      set({
        draw: { mode: 'filledRegion', shape, points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
        notice: null,
        palette: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    startDrawPlanRegion: (shape = 'polygon') =>
      set({
        draw: { mode: 'planRegion', shape, points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
        notice: null,
        palette: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    // A text box (v112) is drawn like a plan region; a rectangle by default.
    startDrawTextBox: (targetId) =>
      set({
        draw: {
          mode: 'textBox',
          shape: 'rectangle',
          ...(targetId ? { textBoxTarget: targetId } : {}),
          points: [],
          cursor: null,
          dx: 0,
          dy: 0,
          lockX: false,
          lockY: false,
        },
        notice: null,
        palette: null,
        textTool: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    startDrawRoom: (shape = 'polygon') =>
      set({
        draw: { mode: 'room', shape, points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
        notice: null,
        palette: null,
        ...clearedSelection(),
        roomTool: null,
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    // An open path is always point-by-point (shape 'polygon'); it finalizes open.
    startDrawPolyline: () =>
      set({
        draw: { mode: 'polyline', shape: 'polygon', points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
        palette: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    // A reference/construction line: the same point-by-point open path, flagged so
    // it finalizes as a dashed datum (a "reference plane") that edges can link to.
    startDrawReferenceLine: () =>
      set({
        draw: { mode: 'polyline', shape: 'polygon', construction: true, points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
        palette: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    // A wall is drawn as a polyline baseline (point-by-point); finalize builds a
    // Wall whose body (band outline + solid) is derived from baseline + thickness.
    startDrawWall: (siteKind) =>
      set({
        draw: { mode: 'wall', shape: 'polygon', points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false, ...(siteKind ? { siteKind } : {}) },
        palette: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    // Switch the geometry method (point-to-point / rectangle / rotated rectangle)
    // without leaving the tool: keep the mode + target, but clear placed points and
    // the pending delta so the new method starts from a clean slate.
    setDrawShape: (shape) => {
      const { draw } = get();
      if (!draw || draw.shape === shape) return;
      set({
        draw: { ...draw, shape, points: [], sweeps: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
      });
    },

    // Flip "flowing arc" mode: subsequent point-by-point segments are drawn as
    // arcs tangent to the previous one. No-op unless a point-by-point draw is active.
    toggleDrawArc: () => {
      const { draw } = get();
      if (!draw || draw.shape !== 'polygon') return;
      set({ draw: { ...draw, arcMode: !draw.arcMode } });
    },

    startDrawTerrain: (shape = 'polygon') =>
      set({
        draw: { mode: 'terrain', shape, points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
        palette: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    startDrawHole: (extrusionId) =>
      set({
        draw: {
          mode: 'hole',
          shape: 'polygon',
          targetExtrusionId: extrusionId,
          points: [],
          cursor: null,
          dx: 0,
          dy: 0,
          lockX: false,
          lockY: false,
        },
        palette: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        linkSourceId: null,
      }),

    // Higher-order region edits: draw an area (polygon / rect / rotated rect), then
    // union it into (Add) or difference it from (Subtract) the target region on
    // finish. Point-to-point by default, like the other area tools; the target's
    // own corners are snappable via the draw overlay's model-geometry snapping.
    startRegionAdd: (target) =>
      set({
        draw: { mode: 'regionAdd', shape: 'polygon', regionTarget: target, points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
        notice: null,
        palette: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    startRegionSubtract: (target) =>
      set({
        draw: { mode: 'regionSubtract', shape: 'polygon', regionTarget: target, points: [], cursor: null, dx: 0, dy: 0, lockX: false, lockY: false },
        notice: null,
        palette: null,
        ...clearedSelection(),
        move: null,
        measure: null,
        crop: null,
        setOrigin: null,
        rotateRef: null,
        contour: null,
        spot: null,
        linkSourceId: null,
      }),

    addDrawPoint: (point) => {
      const { draw } = get();
      if (!draw) return;
      // A click on the last placed point (the second click of a double-click)
      // adds no segment.
      const prev = draw.points[draw.points.length - 1];
      if (prev && samePoint(prev, point)) return;
      // Completing a segment (2nd point on) records its sweep — a tangent arc in
      // arc mode, else straight. Placing a point releases any axis locks.
      const sweeps =
        draw.points.length >= 1 ? [...(draw.sweeps ?? []), nextSegmentSweep(draw, point)] : draw.sweeps ?? [];
      set({
        draw: {
          ...draw,
          points: [...draw.points, point],
          sweeps,
          dx: 0,
          dy: 0,
          lockX: false,
          lockY: false,
        },
      });
    },

    setDrawCursor: (point, constrain = false, zoom) => {
      const { draw: prev } = get();
      if (!prev) return;
      const draw = zoom && zoom > 0 ? { ...prev, cursorZoom: zoom } : prev;
      // The mouse always drives unlocked axes — active even while typing.
      if (draw.points.length >= 1) {
        const last = draw.points[draw.points.length - 1];
        let dx = draw.lockX ? draw.dx : point[0] - last[0];
        let dy = draw.lockY ? draw.dy : point[1] - last[1];
        if (constrain) {
          if (draw.shape === 'rectangle') {
            // Shift makes a square: match the larger magnitude on both axes.
            const m = Math.max(Math.abs(dx), Math.abs(dy));
            if (!draw.lockX) dx = (dx < 0 ? -1 : 1) * m;
            if (!draw.lockY) dy = (dy < 0 ? -1 : 1) * m;
          } else {
            // Shift constrains the segment to the closest axis (zero the smaller,
            // cursor-driven component; locked axes keep their typed value).
            if (Math.abs(dx) >= Math.abs(dy)) {
              if (!draw.lockY) dy = 0;
            } else if (!draw.lockX) {
              dx = 0;
            }
          }
        }
        set({ draw: { ...draw, cursor: point, dx, dy } });
      } else {
        set({ draw: { ...draw, cursor: point } });
      }
    },

    setDrawDelta: (axis, value) => {
      const { draw, axisLock } = get();
      if (!draw) return;
      if (value === null) {
        // Empty field: release the lock so the cursor drives this axis again.
        set({ draw: { ...draw, [axis === 'x' ? 'lockX' : 'lockY']: false } });
        return;
      }
      set({
        draw: {
          ...draw,
          [axis === 'x' ? 'dx' : 'dy']: value,
          [axis === 'x' ? 'lockX' : 'lockY']: true,
        },
        // A distance typed across the locked axis frees the lock: the number wins.
        ...(axisLock && axisLock !== axis && value !== 0 ? { axisLock: null } : {}),
      });
    },

    commitDrawPoint: () => {
      const { draw } = get();
      if (!draw || draw.points.length === 0) return;
      const last = draw.points[draw.points.length - 1];
      const next: [number, number] = [last[0] + draw.dx, last[1] + draw.dy];
      if (samePoint(last, next)) return;
      const sweeps = [...(draw.sweeps ?? []), nextSegmentSweep(draw, next)];
      // Reset the delta + locks so the next segment follows the cursor again.
      set({
        draw: { ...draw, points: [...draw.points, next], sweeps, dx: 0, dy: 0, lockX: false, lockY: false },
      });
    },

    removeLastDrawPoint: () => {
      const { draw } = get();
      if (!draw || draw.points.length === 0) return;
      // Step back one placed node; drop its segment's sweep too. Reset the pending
      // delta + locks so the rubber band follows the cursor cleanly from the new
      // last point (works for every shape — each click is one undoable node).
      set({
        draw: {
          ...draw,
          points: draw.points.slice(0, -1),
          sweeps: (draw.sweeps ?? []).slice(0, -1),
          dx: 0,
          dy: 0,
          lockX: false,
          lockY: false,
        },
      });
    },

    closeDraw: (override, closed = false) => {
      const { draw } = get();
      if (!draw) return;
      finalizeDrawPoints(draw, override ?? draw.points, closed);
    },

    commitDrawShape: () => {
      const { draw } = get();
      if (!draw) return;
      const n = draw.points.length;
      if (n === 0) return;
      // The final corner is the live endpoint (last + the pending delta).
      const last = draw.points[n - 1];
      const endpoint: [number, number] = [last[0] + draw.dx, last[1] + draw.dy];

      // A rectangle / rotated-rectangle drawn with the polyline tool is a closed
      // loop (fillable); the wall tool keeps it an open run.
      const loop = draw.mode === 'polyline';
      if (draw.shape === 'rectangle') {
        // Needs the start corner + a non-degenerate opposite corner.
        if (Math.abs(draw.dx) < 1e-6 || Math.abs(draw.dy) < 1e-6) return;
        finalizeDrawPoints(draw, axisRectCorners(draw.points[0], endpoint), loop);
      } else if (draw.shape === 'rotatedRectangle') {
        // Needs the base edge (2 points) + a non-zero perpendicular height.
        if (n < 2) return;
        const corners = rotatedRectCorners(draw.points[0], draw.points[1], endpoint);
        // Reject a flat (zero-height) rectangle.
        const h = Math.hypot(corners[3][0] - corners[0][0], corners[3][1] - corners[0][1]);
        if (h < 1e-6) return;
        finalizeDrawPoints(draw, corners, loop);
      }
    },

    cancelDraw: (step) => {
      const { draw } = get();
      if (step && draw && draw.points.length > 0 && drawRepeats(draw)) set(afterDraw(draw));
      else set({ draw: null });
    },
  };
};
