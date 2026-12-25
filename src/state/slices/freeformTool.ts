/**
 * Free form interaction (v119): the Free form tool (draw a planar face in the
 * 3D view), the in-place edit mode, and push/pull of a face.
 *
 * The 3D view hands this slice rays and screen-space decisions only (which
 * snap point is near the cursor, how many mm a few pixels are); the plane, the
 * points, the inference and every commit are decided here, so the whole flow
 * runs headless (tests/freeformStore.test.ts).
 *
 * - Tool: it starts at "pick a plane". The 3D view names the planar face of
 *   any drawn solid under the cursor (`planeHit`); over empty space the
 *   candidate is the active storey's floor plane. A click fixes the plane and
 *   places no point. Then a rectangle takes two clicks and a polygon closes on
 *   its first point, Enter or a double-click. A finished face releases the
 *   plane: the tool is back at "pick a plane". Outside edit mode a finished
 *   face becomes a new free form and its edit mode opens; inside, the face
 *   joins the free form in edit (cutting a hole in the face it was drawn on,
 *   when the picked plane was one of its faces).
 * - Drawing locks are the plan draw tool's: Shift holds the segment to the
 *   nearer in-plane axis (a rectangle becomes a square), and the shared
 *   arrow-key lock (state/axisLock.ts) holds it to the plane's u (Left /
 *   Right) or v (Up / Down) through the last point.
 * - Edit mode: `freeformEditId`, exclusive with an open group, terrain and
 *   object member focus. Not undoable; an edit that removes the free form ends it.
 * - Push/pull: the shared `pushpull` command with a `freeformFace` target, so
 *   the distance box, the reference, Tab / Enter / Esc and Apply / Cancel are the plan's.
 */
import {
  addFace,
  axisInference,
  closestOnLineToRay,
  distanceToPlane,
  faceNormal,
  facePlane,
  fromPlane2d,
  loopPoints,
  newFaceGeometry,
  planeBasis,
  projectToPlane,
  pushPullFace,
  rayPlane,
  toPlane2d,
  vec3,
  FREEFORM_PLANAR_TOLERANCE,
  FREEFORM_WELD_TOLERANCE,
  type FreeformAxis,
  type FreeformGeometry,
  type Plane3,
  type Ray3,
} from '@core/freeform';
import { isLayerHidden, isRenoHidden, levelElevationOf, makeId, renoContext, withReno, type Freeform, type Id, type PickCandidate } from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';
import type { AppState } from '../store';
import type { Commit, StoreGet, StoreSet, StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newElementLayer, toolDefaultsOf } from './toolDefaults';
import { DOUBLE_CLICK_MS, DOUBLE_CLICK_SLOP_PX } from '../doubleClick';
import { planToolArmed } from '../commandRunning';
import { axisLockAnchorOf, lockToAxis } from '../axisLock';
import { freeformEdgeStandDown, pruneFreeformEdge } from './freeformEdge';
import { roundedCursorDistance, withCursorDistance } from './pushpullRef';

export type FreeformShape = 'rectangle' | 'polygon';

/**
 * What the cursor locked onto: a corner or edge midpoint, an axis from the last
 * point (a world axis by inference, or the plane axis Shift or the arrow-key
 * lock holds; `axis` names the world axis it runs along, if any), or the
 * polygon's first point.
 */
export interface FreeformToolSnap {
  kind: 'vertex' | 'midpoint' | 'axis' | 'close';
  axis?: FreeformAxis;
}

/** A planar face the 3D view found under the cursor: what a click of the plane step would pick. */
export interface FreeformPlaneHit {
  /** The face's plane, its normal towards the viewer. */
  plane: Plane3;
  /** Where the cursor ray meets the face. */
  point: Vec3;
  /** The face's boundary loops, for the highlight and the camera fit. */
  outline: Vec3[][];
  /** The face's triangles in world space, nine numbers each, for the tint. */
  triangles?: number[];
  /** Set when the face belongs to a free form: which one and which of its faces. */
  source?: { freeformId?: Id; face?: number };
}

/** The plane a click of the plane step would pick, with what the view highlights. */
export interface FreeformPlaneCandidate {
  plane: Plane3;
  hostFace: number | null;
  /** True for the active storey's floor plane (nothing was under the cursor). */
  onFloor: boolean;
  point: Vec3;
  outline: Vec3[][];
  triangles: number[];
}

/**
 * The armed Free form tool. With `plane` null it is at "pick a plane" and
 * `candidate` is what a click would pick; a click fixes `plane` (and
 * `hostFace`), which stay until the face is finished or Escape releases them.
 */
export interface FreeformToolState {
  shape: FreeformShape;
  plane: Plane3 | null;
  /** The face of the free form in edit the new face is drawn on (it gets a hole), or null. */
  hostFace: number | null;
  /** Whether `plane` is the storey's floor plane (picked over empty space). */
  onFloor: boolean;
  candidate: FreeformPlaneCandidate | null;
  points: Vec3[];
  cursor: Vec3 | null;
  snap: FreeformToolSnap | null;
}

/** A pointer position in the 3D view, as the Free form tool reads it. */
export interface FreeformToolInput {
  ray: Ray3;
  /** The planar face of a drawn solid under the cursor (the view's raycast of the scene); absent over empty space. */
  planeHit?: FreeformPlaneHit;
  /**
   * A snap point near the cursor on screen: a vertex of a solid in the scene, an edge midpoint of the
   * free form in edit, or the polygon's first point (`close`). One off the drawing plane is projected onto it.
   */
  snapPoint?: { point: Vec3; kind: 'vertex' | 'midpoint' | 'close' };
  /** How far (mm, at the cursor) a point may sit from a world axis through the last point and still lock onto it; 0 or absent = no axis lock. */
  axisTolerance?: number;
  /** Shift is held: the segment keeps to the nearer in-plane axis, a rectangle becomes a square (as in the plan draw tool). */
  shift?: boolean;
}

export interface FreeformToolSlice {
  freeformTool: FreeformToolState | null;
  /** The free form open for editing in place (transient, not undoable). */
  freeformEditId: Id | null;
  /** The face of the free form in edit under the cursor (set by the 3D view). */
  freeformHoverFace: number | null;
  /** The Push/pull tool of the edit mode: a click on a face starts push/pull on it, and it stays armed after each one. */
  freeformPushPullArmed: boolean;
  /** The armed tool is Push/Pull to Distance (read only while `freeformPushPullArmed`). */
  freeformPushPullToDistance: boolean;

  startFreeformTool: () => void;
  /**
   * Ends the tool. With `dropFirst` (Escape) it steps back once instead and stays armed: a face in
   * progress loses its points (the plane stays), then the plane is released, then the tool ends.
   */
  cancelFreeformTool: (dropFirst?: boolean) => void;
  /** Rectangle or polygon; kept as the tool's value for the next face (toolDefaults.freeform). */
  setFreeformShape: (shape: FreeformShape) => void;
  freeformToolCursor: (input: FreeformToolInput) => void;
  freeformToolClick: (input: FreeformToolInput) => void;
  /** Backspace: removes the last point placed. */
  freeformToolBack: () => void;
  /** Enter or a double-click: closes a polygon of three or more points. */
  freeformToolFinish: () => void;

  enterFreeformEdit: (id: Id) => void;
  exitFreeformEdit: () => void;
  setFreeformHoverFace: (face: number | null) => void;
  /** A click on a face of the free form in edit: push/pull while that tool is armed, else select the face and open its palette. */
  pickFreeformFace: (id: Id, face: number, clientX: number, clientY: number) => void;

  /** Arms the Push/pull tool (edit mode only); `toDistance` arms Push/Pull to Distance. */
  startFreeformPushPull: (toDistance?: boolean) => void;
  cancelFreeformPushPull: () => void;
  /** Starts push/pull on a face of the free form in edit; `at` (client px) opens the face's palette there (Apply, Cancel). */
  startPushPullFreeformFace: (id: Id, face: number, at?: { x: number; y: number }) => void;
  /**
   * The 3D cursor of a running face push/pull: the distance is where the ray
   * passes nearest the face's normal line (whole mm), or the height of
   * `snapPoint` along it (kept as `snap3`, a click there sets the reference).
   * Ignored once a distance was typed.
   */
  pushPullCursor3d: (ray: Ray3, snapPoint?: Vec3) => void;
}

const UP: Vec3 = [0, 0, 1];

/** The tool at "pick a plane". */
const freshTool = (shape: FreeformShape, cursor: Vec3 | null = null): FreeformToolState => ({
  shape,
  plane: null,
  hostFace: null,
  onFloor: false,
  candidate: null,
  points: [],
  cursor,
  snap: null,
});

/** The tool on its plane with no point placed. */
const emptied = (tool: FreeformToolState): FreeformToolState => ({ ...tool, points: [], snap: null });

const shapeOf = (s: Pick<AppState, 'toolDefaults'>): FreeformShape => (toolDefaultsOf(s).freeform?.shape === 'polygon' ? 'polygon' : 'rectangle');

/** The four corners of the rectangle on `plane` between two opposite corners, its sides along the plane's basis (world X / Y on a floor plane). */
export const freeformRectangle = (plane: Plane3, a: Vec3, b: Vec3): Vec3[] => {
  const basis = planeBasis(plane);
  const p = toPlane2d(plane, a, basis);
  const q = toPlane2d(plane, b, basis);
  return [
    fromPlane2d(plane, [p[0], p[1]], basis),
    fromPlane2d(plane, [q[0], p[1]], basis),
    fromPlane2d(plane, [q[0], q[1]], basis),
    fromPlane2d(plane, [p[0], q[1]], basis),
  ];
};

/** The outline the tool would close now, for the rubber band: the rectangle to the cursor, or the polygon's points and the cursor. */
export const freeformToolOutline = (tool: FreeformToolState): Vec3[] => {
  if (!tool.plane || tool.points.length === 0) return [];
  if (tool.shape === 'rectangle') return tool.cursor ? freeformRectangle(tool.plane, tool.points[0], tool.cursor) : [tool.points[0]];
  return tool.cursor ? [...tool.points, tool.cursor] : tool.points;
};

/** The middle of a face's outer loop (the anchor of its push/pull line). */
export const freeformFaceCentroid = (geom: FreeformGeometry, face: number): Vec3 => {
  const pts = loopPoints(geom, geom.faces[face]?.loop ?? []);
  let c: Vec3 = [0, 0, 0];
  for (const p of pts) c = vec3.add(c, p);
  return pts.length ? vec3.scale(c, 1 / pts.length) : c;
};

/** The selected face of the free form in edit: the one its palette is on, or the one being pushed. */
export const freeformSelectedFace = (s: Pick<AppState, 'palette' | 'pushpull' | 'freeformEditId'>): number | null => {
  const id = s.freeformEditId;
  if (!id) return null;
  const p = s.pushpull?.target;
  if (p?.kind === 'freeformFace' && p.id === id) return p.face;
  const t = s.palette?.target;
  return t?.kind === 'freeformFace' && t.id === id ? t.face : null;
};

/** `points` wound counter-clockwise about the plane's normal, so the new face looks the way the plane does. */
const woundAbout = (plane: Plane3, points: Vec3[]): Vec3[] => {
  const basis = planeBasis(plane);
  const flat = points.map((p) => toPlane2d(plane, p, basis));
  let area = 0;
  for (let i = 0; i < flat.length; i++) {
    const a = flat[i];
    const b = flat[(i + 1) % flat.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area < 0 ? [...points].reverse() : points;
};

/** A free point on the plane, on whole mm of the plane's own grid. */
const rounded = (plane: Plane3, p: Vec3): Vec3 => {
  const basis = planeBasis(plane);
  const q = toPlane2d(plane, p, basis);
  return fromPlane2d(plane, [Math.round(q[0]), Math.round(q[1])], basis);
};

interface Resolved {
  point: Vec3;
  snap: FreeformToolSnap | null;
}

type PlaneState = Pick<AppState, 'model' | 'freeformEditId' | 'activeLevelId'>;

/** The active storey's floor plane, looking up. */
const floorPlane = (s: PlaneState): Plane3 => ({ origin: [0, 0, levelElevationOf(s.model, s.activeLevelId)], normal: UP });

/** How far (mm) the floor patch reaches from the cursor when the view names no size. */
const FLOOR_PATCH = 400;

/**
 * What a click of the plane step would pick at this pointer position: the
 * face the view found under the cursor (a face of the free form in edit is
 * also the host of the new face; of any other solid only the plane is taken,
 * turned to look at the viewer), else the active storey's floor plane with a
 * patch around the cursor. Null when the ray meets neither.
 */
export const freeformPlaneCandidate = (s: PlaneState, input: FreeformToolInput): FreeformPlaneCandidate | null => {
  const hit = input.planeHit;
  if (hit) {
    const editId = s.freeformEditId;
    const ff = editId ? s.model.freeforms?.[editId] : undefined;
    const face = hit.source?.face;
    const host = !!ff && hit.source?.freeformId === editId && face !== undefined && !!ff.faces[face];
    const n = hit.plane.normal;
    const towards: Vec3 = vec3.dot(n, input.ray.dir) > 0 ? [0 - n[0], 0 - n[1], 0 - n[2]] : n;
    // A host face keeps its own outward normal: the new face is wound like the face it is cut into.
    const plane: Plane3 = host ? facePlane(ff!, face!) : { origin: hit.plane.origin, normal: vec3.normalize(towards) };
    return {
      plane,
      hostFace: host ? face! : null,
      onFloor: false,
      point: projectToPlane(plane, hit.point),
      outline: hit.outline,
      triangles: hit.triangles ?? [],
    };
  }
  const plane = floorPlane(s);
  const raw = rayPlane(input.ray, plane);
  if (!raw) return null;
  const point = rounded(plane, raw);
  const r = (input.axisTolerance ?? 0) > 0 ? input.axisTolerance! * 5 : FLOOR_PATCH;
  const z = point[2];
  const [a, b, c, d]: Vec3[] = [
    [point[0] - r, point[1] - r, z],
    [point[0] + r, point[1] - r, z],
    [point[0] + r, point[1] + r, z],
    [point[0] - r, point[1] + r, z],
  ];
  return { plane, hostFace: null, onFloor: true, point, outline: [[a, b, c, d]], triangles: [...a, ...b, ...c, ...a, ...c, ...d] };
};

/**
 * The plane the tool draws on: the one it picked, else the one a click here
 * would pick (see {@link freeformPlaneCandidate}), else the floor plane.
 * `hostFace` is the face of the free form in edit it lies on, if any.
 */
export const freeformDrawingPlane = (s: PlaneState, tool: FreeformToolState, input?: FreeformToolInput): { plane: Plane3; hostFace: number | null } => {
  if (tool.plane) return { plane: tool.plane, hostFace: tool.hostFace };
  const c = input ? freeformPlaneCandidate(s, input) : null;
  return c ? { plane: c.plane, hostFace: c.hostFace } : { plane: floorPlane(s), hostFace: null };
};

/** The world axis a direction runs along, if it does. */
const worldAxisOf = (dir: Vec3): FreeformAxis | undefined =>
  Math.abs(dir[0]) > 1 - 1e-9 ? 'x' : Math.abs(dir[1]) > 1 - 1e-9 ? 'y' : Math.abs(dir[2]) > 1 - 1e-9 ? 'z' : undefined;

/**
 * The world axis the shared arrow-key lock holds on a picked plane ('x' is the
 * plane's u, 'y' its v), or undefined when that plane axis runs along none: on
 * a wall face Up / Down holds world Z, which is what the rubber band colours.
 */
export const freeformLockAxis = (plane: Plane3, lock: 'x' | 'y'): FreeformAxis | undefined => {
  const basis = planeBasis(plane);
  return worldAxisOf(lock === 'x' ? basis.u : basis.v);
};

/**
 * Where a pointer position puts the next point on the picked plane. In order:
 * a snap point (projected onto the plane), Shift (the nearer plane axis from
 * the last point; a square for a rectangle), a world axis within the
 * tolerance (polygon), else the whole mm under the cursor. The shared
 * arrow-key lock then holds the result to the plane's u or v through the last
 * point; a snap still sets the free axis, as in plan.
 */
const resolvePoint = (s: AppState, tool: FreeformToolState, input: FreeformToolInput): Resolved | null => {
  const plane = tool.plane;
  if (!plane) return null;
  const basis = planeBasis(plane);
  const lock = s.axisLock;
  const anchor = lock ? axisLockAnchorOf(s) : null;
  const axisSnap = (along: 'x' | 'y'): FreeformToolSnap => {
    const axis = worldAxisOf(along === 'x' ? basis.u : basis.v);
    return { kind: 'axis', ...(axis ? { axis } : {}) };
  };
  const held = (p: Vec3): Vec3 => (lock && anchor ? fromPlane2d(plane, lockToAxis(toPlane2d(plane, p, basis), anchor, lock), basis) : p);

  const sp = input.snapPoint;
  if (sp) {
    const on = projectToPlane(plane, sp.point);
    // The first point closes the polygon whatever is locked.
    return { point: sp.kind === 'close' ? on : held(on), snap: { kind: sp.kind } };
  }
  const raw = rayPlane(input.ray, plane);
  if (!raw) return null;
  if (lock && anchor) return { point: held(rounded(plane, raw)), snap: axisSnap(lock) };

  const from = tool.shape === 'rectangle' ? tool.points[0] : tool.points[tool.points.length - 1];
  if (input.shift && from) {
    const a = toPlane2d(plane, from, basis);
    const q = toPlane2d(plane, rounded(plane, raw), basis);
    let dx = q[0] - a[0];
    let dy = q[1] - a[1];
    if (tool.shape === 'rectangle') {
      // Shift makes a square: the larger side on both axes.
      const m = Math.max(Math.abs(dx), Math.abs(dy));
      dx = (dx < 0 ? -1 : 1) * m;
      dy = (dy < 0 ? -1 : 1) * m;
      return { point: fromPlane2d(plane, [a[0] + dx, a[1] + dy], basis), snap: null };
    }
    const alongU = Math.abs(dx) >= Math.abs(dy);
    if (alongU) dy = 0;
    else dx = 0;
    return { point: fromPlane2d(plane, [a[0] + dx, a[1] + dy], basis), snap: axisSnap(alongU ? 'x' : 'y') };
  }
  const last = tool.points[tool.points.length - 1];
  const tol = input.axisTolerance ?? 0;
  if (tool.shape === 'polygon' && last && tol > 0) {
    const ax = axisInference(last, raw, plane, tol);
    if (ax) {
      const start = projectToPlane(plane, last);
      const run = vec3.distance(start, ax.point);
      const point = run > 1e-9 ? vec3.add(start, vec3.scale(vec3.sub(ax.point, start), Math.round(run) / run)) : ax.point;
      return { point, snap: { kind: 'axis', axis: ax.axis } };
    }
  }
  return { point: rounded(plane, raw), snap: null };
};

/**
 * Whether a command, a tool or a two-click gesture is running (a double-click
 * must not open the edit mode under it): the shared list of running commands
 * (commandRunning.ts) and the glue / link sources waiting for their second pick.
 */
const commandBusy = (s: AppState): boolean => planToolArmed(s) || !!(s.glueSource || s.vertexLinkSource || s.datumLinkSource);

/** Whether the 3D view draws this free form: its layer is on and the renovation filter shows its status. */
export const freeformDrawn3d = (s: Pick<AppState, 'model' | 'hiddenLayerIds' | 'activeRenovationFilterId'>, ff: Freeform): boolean =>
  !isLayerHidden(ff.layerId, s.hiddenLayerIds) && !isRenoHidden(ff, renoContext(s.model, s.activeRenovationFilterId));

/**
 * What entering another editing context (a group, a terrain, an object member)
 * does to Free form: the edit mode closes, and the tool, the Push/pull tool, a
 * running face push/pull, the Move Edge tool and a running edge move end,
 * since none of them runs in there.
 */
export const freeformStandDown = (s: Pick<AppState, 'pushpull' | 'palette' | 'move' | 'split'>): Partial<AppState> => ({
  freeformEditId: null,
  freeformHoverFace: null,
  freeformPushPullArmed: false,
  freeformTool: null,
  ...(s.pushpull?.target.kind === 'freeformFace' ? { pushpull: null } : {}),
  ...(s.palette?.target.kind === 'freeformFace' ? { palette: null } : {}),
  ...freeformEdgeStandDown(s),
});

/**
 * Whether the picked plane is still there: its host face still lies on it, or
 * (a floor pick) the storey's floor still does. A plane taken from another
 * solid is kept: only the plane was taken, and it stands without the solid.
 */
const toolPlaneHolds = (s: Pick<AppState, 'model' | 'freeformEditId' | 'activeLevelId'>, tool: FreeformToolState): boolean => {
  const plane = tool.plane;
  if (!plane) return true;
  if (tool.hostFace === null)
    return !tool.onFloor || Math.abs(distanceToPlane(plane, [0, 0, levelElevationOf(s.model, s.activeLevelId)])) <= FREEFORM_PLANAR_TOLERANCE;
  const ff = s.freeformEditId ? s.model.freeforms?.[s.freeformEditId] : undefined;
  const face = ff?.faces[tool.hostFace];
  if (!ff || !face) return false;
  return (
    vec3.dot(faceNormal(ff, tool.hostFace), plane.normal) > 0 &&
    loopPoints(ff, face.loop).every((p) => Math.abs(distanceToPlane(plane, p)) <= FREEFORM_PLANAR_TOLERANCE)
  );
};

/**
 * After the model changed under Free form (an undo, a redo, a delete): the
 * edit mode of a free form that is gone ends; a face in progress whose plane or
 * host face the model no longer has is dropped (the tool stays armed); a
 * running face push/pull, a face palette and a hovered face that name a face
 * index that is gone end, and so do an edge move, an edge palette and a
 * hovered edge whose edge is gone. The store calls it on every model swap, and when
 * the active storey changes: a floor plane picked on the storey before is not
 * the floor of this one, and a new free form is homed on the active storey.
 */
export const pruneFreeformTransient = (get: StoreGet, set: StoreSet): void => {
  const at = get();
  if (at.freeformEditId && !at.model.freeforms?.[at.freeformEditId]) at.exitFreeformEdit();
  const s = get();
  const gone = (t: { kind: string; id?: Id; face?: number } | undefined): boolean =>
    t?.kind === 'freeformFace' && !s.model.freeforms?.[t.id ?? '']?.faces[t.face ?? -1];
  const patch: Partial<AppState> = pruneFreeformEdge(s);
  const tool = s.freeformTool;
  if (tool?.plane && !toolPlaneHolds(s, tool)) patch.freeformTool = freshTool(tool.shape, tool.cursor);
  if (gone(s.pushpull?.target)) patch.pushpull = null;
  if (gone(s.palette?.target)) patch.palette = null;
  const edit = s.freeformEditId ? s.model.freeforms?.[s.freeformEditId] : undefined;
  if (s.freeformHoverFace !== null && !edit?.faces[s.freeformHoverFace]) patch.freeformHoverFace = null;
  if (Object.keys(patch).length) set(patch);
};

let lastClick: { id: Id; at: number; x: number; y: number } | null = null;

/**
 * The 3D double-click on a free form: the second plain click on the same one,
 * within the double-click time and slop, opens its edit mode (closing the
 * palette the first click opened). True when it did, so the caller commits no
 * second pick. `now` is the click's time (ms).
 */
export const freeformDoubleClick3d = (s: AppState, c: PickCandidate, shiftKey: boolean, x: number, y: number, now: number = Date.now()): boolean => {
  if (c.kind !== 'freeform' || shiftKey) {
    lastClick = null;
    return false;
  }
  const prev = lastClick;
  lastClick = { id: c.id, at: now, x, y };
  if (!prev || prev.id !== c.id || now - prev.at > DOUBLE_CLICK_MS || Math.hypot(x - prev.x, y - prev.y) > DOUBLE_CLICK_SLOP_PX) return false;
  // The first click selected it: a click a running command consumed selects nothing.
  if (s.selection?.kind !== 'freeform' || s.selection.id !== c.id || commandBusy(s)) return false;
  lastClick = null;
  s.enterFreeformEdit(c.id);
  return true;
};

/**
 * The commit of a face push/pull (called by `commitPushPull`): one undo step
 * 'Push/pull'. A refusal leaves the command armed with a notice. The pushed
 * face stays selected under its new index, unless the Push/pull tool is armed
 * (it waits for the next face).
 */
export const commitFreeformPushPull = (get: StoreGet, set: StoreSet, commit: Commit): void => {
  const { pushpull, model } = get();
  const t = pushpull?.target;
  if (!pushpull || t?.kind !== 'freeformFace') return;
  const ff = model.freeforms?.[t.id];
  // A face that is gone (the model changed under the command) ends it: no distance would ever commit.
  if (!ff?.faces[t.face]) {
    set({ pushpull: null, palette: null });
    return;
  }
  const r = pushPullFace(ff, t.face, pushpull.distance);
  if (!r.ok) {
    get().setNotice(r.reason);
    return; // still armed: push another distance
  }
  // Read before the commit: the model swap prunes a palette whose face index the push removed.
  const palette = get().palette;
  commit((m) => {
    const cur = m.freeforms?.[t.id];
    if (cur) m.freeforms![t.id] = { ...cur, vertices: r.geometry.vertices, faces: r.geometry.faces };
    return m;
  }, 'Push/pull');
  const s = get();
  const keep = palette?.target.kind === 'freeformFace' && !s.freeformPushPullArmed && s.model !== model;
  set({
    pushpull: null,
    palette: keep && palette ? { ...palette, target: { kind: 'freeformFace', id: t.id, face: r.face } } : null,
  });
};

export const createFreeformToolSlice: StoreSlice<FreeformToolSlice> = (set, get, commit) => {
  /** Lands the outline as a face: a new free form (and its edit mode), or a face of the one in edit. False when refused. */
  const finishFace = (outline: Vec3[]): boolean => {
    const s = get();
    const tool = s.freeformTool;
    if (!tool?.plane) return false;
    const points = woundAbout(tool.plane, outline);
    const editId = s.freeformEditId;
    const rec = editId ? s.model.freeforms?.[editId] : undefined;
    const r = rec ? addFace(rec, points, tool.hostFace ?? undefined) : newFaceGeometry(points);
    if (!r.ok) {
      s.setNotice(r.reason);
      return false; // still armed, the points stay: Backspace or another click
    }
    const before = s.model;
    if (rec && editId) {
      commit((m) => {
        const cur = m.freeforms?.[editId];
        if (cur) m.freeforms![editId] = { ...cur, vertices: r.geometry.vertices, faces: r.geometry.faces };
        return m;
      }, 'Free form face');
      if (get().model === before) return false;
    } else {
      const id = makeId('freeform');
      const levelId = s.activeLevelId;
      const made: Freeform = {
        id,
        name: `Free form ${Object.keys(s.model.freeforms ?? {}).length + 1}`,
        ...(levelId ? { levelId } : {}),
        vertices: r.geometry.vertices,
        faces: r.geometry.faces,
        ...newElementLayer(s),
        ...withReno(s.workingRenovationStatus ?? 'existing'),
      };
      commit((m) => {
        (m.freeforms ??= {})[id] = made;
        return m;
      }, 'Free form');
      if (!get().model.freeforms?.[id]) return false;
      // The next face, and push/pull, act on the free form just made. One the view does not draw
      // (its layer is off, or the renovation filter hides its status) opens no edit mode: like a
      // wall drawn onto a hidden layer it is made and stays out of sight.
      if (freeformDrawn3d(get(), made)) get().enterFreeformEdit(id);
    }
    set({ freeformTool: freshTool(tool.shape, tool.cursor) });
    return true;
  };

  return {
    freeformTool: null,
    freeformEditId: null,
    freeformHoverFace: null,
    freeformPushPullArmed: false,
    freeformPushPullToDistance: false,

    startFreeformTool: () =>
      set({
        ...clearedSelection(),
        freeformTool: freshTool(shapeOf(get())),
        freeformPushPullArmed: false,
        freeformHoverFace: null,
        freeformEdgeMoveArmed: false,
        freeformHoverEdge: null,
        pushpull: null,
        move: null,
        draw: null,
        palette: null,
        linkSourceId: null,
      }),

    cancelFreeformTool: (dropFirst) => {
      const tool = get().freeformTool;
      if (!tool) return;
      if (dropFirst && tool.points.length > 0) set({ freeformTool: emptied(tool) });
      else if (dropFirst && tool.plane) set({ freeformTool: freshTool(tool.shape, tool.cursor) });
      else set({ freeformTool: null });
    },

    setFreeformShape: (shape) => {
      if (shape !== 'rectangle' && shape !== 'polygon') return;
      get().setToolDefaults('freeform', { shape });
      const tool = get().freeformTool;
      // The points of the other shape go; the picked plane stays.
      if (tool && tool.shape !== shape) set({ freeformTool: { ...emptied(tool), shape } });
    },

    freeformToolCursor: (input) => {
      const s = get();
      const tool = s.freeformTool;
      if (!tool) return;
      if (!tool.plane) {
        const candidate = freeformPlaneCandidate(s, input);
        if (!candidate && !tool.candidate) return;
        set({ freeformTool: { ...tool, candidate, cursor: candidate?.point ?? tool.cursor, snap: null } });
        return;
      }
      const r = resolvePoint(s, tool, input);
      if (!r) return;
      set({ freeformTool: { ...tool, cursor: r.point, snap: r.snap } });
    },

    freeformToolClick: (input) => {
      const s = get();
      const tool = s.freeformTool;
      if (!tool) return;
      if (!tool.plane) {
        // The plane step: the click picks the plane and places no point.
        const c = freeformPlaneCandidate(s, input);
        if (c) set({ freeformTool: { ...tool, plane: c.plane, hostFace: c.hostFace, onFloor: c.onFloor, candidate: null, points: [], cursor: c.point, snap: null } });
        return;
      }
      const r = resolvePoint(s, tool, input);
      if (!r) return;
      if (tool.points.length === 0) {
        set({ freeformTool: { ...tool, points: [r.point], cursor: r.point, snap: r.snap } });
        return;
      }
      if (tool.shape === 'rectangle') {
        set({ freeformTool: { ...tool, cursor: r.point, snap: r.snap } });
        finishFace(freeformRectangle(tool.plane, tool.points[0], r.point));
        return;
      }
      const onFirst = r.snap?.kind === 'close' || vec3.distance(r.point, tool.points[0]) <= FREEFORM_WELD_TOLERANCE;
      if (onFirst) {
        // A click on the first point closes the polygon (it needs three points to enclose anything).
        if (tool.points.length >= 3) finishFace(tool.points);
        return;
      }
      // The second press of a double-click lands on the point the first one placed.
      if (vec3.distance(r.point, tool.points[tool.points.length - 1]) <= FREEFORM_WELD_TOLERANCE) return;
      set({ freeformTool: { ...tool, points: [...tool.points, r.point], cursor: r.point, snap: r.snap } });
    },

    freeformToolBack: () => {
      const tool = get().freeformTool;
      if (!tool || tool.points.length === 0) return;
      const points = tool.points.slice(0, -1);
      // The plane stays picked when the only point goes: Escape releases it.
      set({ freeformTool: { ...tool, points, snap: null } });
    },

    freeformToolFinish: () => {
      const tool = get().freeformTool;
      if (!tool || tool.shape !== 'polygon' || tool.points.length < 3) return;
      finishFace(tool.points);
    },

    enterFreeformEdit: (id) => {
      if (!get().model.freeforms?.[id]) return;
      const pushing = get().pushpull?.target.kind === 'freeformFace';
      set({
        ...clearedSelection(),
        freeformEditId: id,
        freeformHoverFace: null,
        freeformPushPullArmed: false,
        // Editing contexts are mutually exclusive.
        activeGroupId: null,
        activeTerrainId: null,
        objectMemberFocus: null,
        activeSheetId: null,
        palette: null,
        linkSourceId: null,
        ...(pushing ? { pushpull: null } : {}),
        ...freeformEdgeStandDown(get()),
      });
    },

    exitFreeformEdit: () => {
      const s = get();
      if (!s.freeformEditId) return;
      set({
        ...clearedSelection(),
        freeformEditId: null,
        freeformHoverFace: null,
        freeformPushPullArmed: false,
        ...freeformEdgeStandDown(s),
        palette: null,
        ...(s.pushpull?.target.kind === 'freeformFace' ? { pushpull: null } : {}),
        // A face in progress on the free form that is closing goes with it; the tool stays armed.
        ...(s.freeformTool ? { freeformTool: freshTool(s.freeformTool.shape, s.freeformTool.cursor) } : {}),
      });
    },

    setFreeformHoverFace: (face) => {
      if (get().freeformHoverFace !== face) set({ freeformHoverFace: face });
    },

    pickFreeformFace: (id, face, clientX, clientY) => {
      const s = get();
      if (s.freeformEditId !== id || !s.model.freeforms?.[id]?.faces[face]) return;
      if (s.freeformPushPullArmed) {
        s.startPushPullFreeformFace(id, face, { x: clientX, y: clientY });
        if (s.freeformPushPullToDistance) get().markPushPullToDistance();
      } else s.openPalette({ kind: 'freeformFace', id, face }, clientX, clientY);
    },

    startFreeformPushPull: (toDistance = false) => {
      if (!get().freeformEditId) return;
      set({ ...clearedSelection(), freeformPushPullArmed: true, freeformPushPullToDistance: toDistance, freeformTool: null, pushpull: null, ...freeformEdgeStandDown(get()), palette: null });
    },

    cancelFreeformPushPull: () => {
      const s = get();
      if (!s.freeformPushPullArmed) return;
      set({ freeformPushPullArmed: false, ...(s.pushpull?.target.kind === 'freeformFace' ? { pushpull: null, palette: null } : {}) });
    },

    startPushPullFreeformFace: (id, face, at) => {
      const s = get();
      if (s.freeformEditId !== id || !s.model.freeforms?.[id]?.faces[face]) return;
      // The palette carries Apply and Cancel (PushPullControls), so it opens on the face when the click names a place.
      if (at) s.openPalette({ kind: 'freeformFace', id, face }, at.x, at.y);
      set({
        pushpull: { target: { kind: 'freeformFace', id, face }, distance: 0, keyboard: false, snap: null },
        move: null,
        split: null,
        draw: null,
        linkSourceId: null,
        freeformTool: null,
      });
    },

    pushPullCursor3d: (ray, snapPoint) => {
      const { pushpull, model } = get();
      const t = pushpull?.target;
      if (!pushpull || pushpull.keyboard || t?.kind !== 'freeformFace') return;
      const ff = model.freeforms?.[t.id];
      if (!ff?.faces[t.face]) return;
      const normal = faceNormal(ff, t.face);
      const anchor = freeformFaceCentroid(ff, t.face);
      const along = snapPoint ? vec3.dot(vec3.sub(snapPoint, anchor), normal) : closestOnLineToRay(anchor, normal, ray);
      // A ray along the normal names no distance: the last one stays.
      if (along === null || !Number.isFinite(along)) return;
      const distance = snapPoint ? along : roundedCursorDistance(pushpull.ref, along);
      const snap3 = snapPoint ?? null;
      const same = snap3 === (pushpull.snap3 ?? null) || (!!snap3 && !!pushpull.snap3 && vec3.distance(snap3, pushpull.snap3) === 0);
      if (distance !== pushpull.distance || !same) set({ pushpull: { ...withCursorDistance(pushpull, distance), snap: null, snap3 } });
    },
  };
};
