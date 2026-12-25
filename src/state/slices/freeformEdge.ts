/**
 * Moving an edge of the free form in edit, in the 3D view.
 *
 * It is the shared Move command with a `freeformEdge` target, the way the
 * face push/pull is the shared `pushpull` command with a `freeformFace`
 * target: `toggleMoveAxisLock`, `commitMove` and `cancelMove` are Move's own,
 * and `commitMove` hands the commit to {@link commitFreeformEdgeMove}.
 *
 * - From the edge's palette the move is Move's two clicks: a base point, then
 *   the destination. With the Move Edge tool armed the click on the edge is
 *   the pick and the base point in one.
 * - The core rule (`edgeMoveFreedom`) names the directions that keep the
 *   adjoining faces flat: a line, a plane or all of space. The cursor is read
 *   in that set: along the line, on the plane through the base point, or on
 *   the plane through the base point that faces the viewer.
 * - The arrow keys lock one of two directions: the allowed plane's horizontal
 *   axis (Left / Right) and the one square to it (Up / Down); world X and Y
 *   where the edge moves freely. Shift holds the nearer of the two. A world
 *   axis through the base point is taken by inference when the cursor is near it.
 * - The 3D view hands this slice rays and screen-space decisions only (which
 *   snap point is near the cursor, how many mm a few pixels are), so the whole
 *   flow runs headless (tests/freeformEdgeStore.test.ts).
 */
import {
  closestOnLineToRay,
  constrainEdgeMove,
  edgeMoveFreedom,
  isFreeformEdge,
  moveEdge,
  planeBasis,
  rayPlane,
  vec3,
  EDGE_MOVE_REASON_PINNED,
  FREEFORM_MIN_DISTANCE,
  type EdgeMoveFreedom,
  type FreeformAxis,
  type FreeformGeometry,
  type Ray3,
} from '@core/freeform';
import type { Id } from '@core/index';
import type { Vec3 } from '@core/geometry/vec3';
import type { AppState, MoveState } from '../store';
import type { Commit, StoreGet, StoreSet, StoreSlice } from './types';
import { clearedSelection } from './clearTransient';

/** An edge of the free form in edit: two vertex indices, `a` < `b`. */
export interface FreeformEdgeRef {
  a: number;
  b: number;
}

/**
 * The edge under the cursor. `at` is the point on it nearest the cursor; at a
 * click the 3D view writes the snap point at the cursor there instead, so the
 * Move Edge tool takes the base point a base point click would.
 */
export interface FreeformHoverEdge extends FreeformEdgeRef {
  at: Vec3;
}

/**
 * What the cursor of a running edge move locked onto: a snap point (`point`
 * is the point itself, which may lie off the allowed directions), or one
 * direction (`axis` names the world axis it runs along, if any).
 */
export interface FreeformEdgeMoveSnap {
  kind: 'vertex' | 'midpoint' | 'axis';
  axis?: FreeformAxis;
  point?: Vec3;
}

/** A pointer position in the 3D view, as a running edge move reads it. */
export interface FreeformEdgeMoveInput {
  ray: Ray3;
  /** The direction the camera looks along: an edge free in three dimensions moves on the plane facing it. Absent = the ray's own direction. */
  viewDir?: Vec3;
  /** A snap point near the cursor on screen. One off the allowed directions is laid into them. */
  snapPoint?: { point: Vec3; kind: 'vertex' | 'midpoint' };
  /** How far (mm, at the cursor) the ray may pass from a world axis through the base point and still lock onto it; 0 or absent = no inference. */
  axisTolerance?: number;
  /** Shift is held: the move keeps to the nearer of the two lock directions. */
  shift?: boolean;
}

export interface FreeformEdgeSlice {
  /** The edge of the free form in edit under the cursor (set by the 3D view). */
  freeformHoverEdge: FreeformHoverEdge | null;
  /** The Move Edge tool of the edit mode: a click on an edge starts its move from the clicked point, and it stays armed after each one. */
  freeformEdgeMoveArmed: boolean;

  setFreeformHoverEdge: (edge: FreeformHoverEdge | null) => void;
  /** Arms the Move Edge tool (edit mode only). */
  startFreeformEdgeMove: () => void;
  cancelFreeformEdgeMove: () => void;
  /** A click on an edge of the free form in edit: its move while the tool is armed, else select the edge and open its palette. */
  pickFreeformEdge: (id: Id, a: number, b: number, clientX: number, clientY: number) => void;
  /**
   * Starts the move of an edge of the free form in edit. `at` (client px) opens the edge's palette there
   * for the distance field; `base` is the base point when the click on the edge already named it.
   * An edge its faces hold in place is refused with a notice.
   */
  startMoveFreeformEdge: (id: Id, a: number, b: number, at?: { x: number; y: number }, base?: Vec3) => void;
  /** The base point click of a running edge move: the snap point, else the point of the edge nearest the ray. */
  setMoveBase3d: (input: { ray: Ray3; snapPoint?: { point: Vec3 } }) => void;
  /** The 3D cursor of a running edge move (after the base point). Ignored once a distance was typed. */
  moveCursor3d: (input: FreeformEdgeMoveInput) => void;
  /** A typed distance (mm) along the current direction of a running edge move; the cursor stops driving it. */
  setMoveDistance3d: (value: number) => void;
}

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];
const WORLD: [FreeformAxis, Vec3][] = [
  ['x', X],
  ['y', Y],
  ['z', Z],
];
const ZERO: Vec3 = [0, 0, 0];

/** The world axis a unit direction runs along, if it does. */
const worldAxisOf = (dir: Vec3): FreeformAxis | undefined =>
  Math.abs(dir[0]) > 1 - 1e-9 ? 'x' : Math.abs(dir[1]) > 1 - 1e-9 ? 'y' : Math.abs(dir[2]) > 1 - 1e-9 ? 'z' : undefined;

const sameVec = (p: Vec3, q: Vec3): boolean => p[0] === q[0] && p[1] === q[1] && p[2] === q[2];

/** `d` with a negative zero written as zero (a direction with a zero part, scaled by a negative distance). */
const tidy = (d: Vec3): Vec3 => [d[0] + 0, d[1] + 0, d[2] + 0];

/** The edge a move or a palette target names, in vertex order. */
const edgeRef = (a: number, b: number): FreeformEdgeRef => ({ a: Math.min(a, b), b: Math.max(a, b) });

/** The running edge move, or null when Move runs on something else (or not at all). */
export const freeformEdgeMoveOf = (s: Pick<AppState, 'move'>): (MoveState & { target: { kind: 'freeformEdge'; id: Id; a: number; b: number } }) | null => {
  const m = s.move;
  return m?.target.kind === 'freeformEdge' ? (m as MoveState & { target: { kind: 'freeformEdge'; id: Id; a: number; b: number } }) : null;
};

/** The move vector of a running edge move (mm, world). */
export const freeformEdgeMoveDelta = (move: Pick<MoveState, 'dx' | 'dy' | 'dz'>): Vec3 => [move.dx, move.dy, move.dz ?? 0];

/** The selected edge of the free form in edit: the one being moved, or the one its palette is on. */
export const freeformSelectedEdge = (s: Pick<AppState, 'palette' | 'move' | 'freeformEditId'>): FreeformEdgeRef | null => {
  const id = s.freeformEditId;
  if (!id) return null;
  const m = s.move?.target;
  if (m?.kind === 'freeformEdge' && m.id === id) return { a: m.a, b: m.b };
  const t = s.palette?.target;
  return t?.kind === 'freeformEdge' && t.id === id ? { a: t.a, b: t.b } : null;
};

/**
 * The normal of the plane an edge free in two dimensions moves in, turned one
 * fixed way (up, else towards +X, else +Y) so the lock directions do not
 * depend on the order the core lists its basis in.
 */
const allowedNormal = (f: EdgeMoveFreedom): Vec3 => {
  const n = vec3.normalize(vec3.cross(f.basis[0], f.basis[1]));
  const flip = Math.abs(n[2]) > 1e-9 ? n[2] < 0 : Math.abs(n[0]) > 1e-9 ? n[0] < 0 : n[1] < 0;
  return flip ? vec3.scale(n, -1) : n;
};

/**
 * The two directions the arrow keys lock for an edge with this freedom: the
 * allowed plane's horizontal axis (Left / Right) and the one square to it
 * (Up / Down), the Free form tool's convention for a picked plane; world X
 * and Y where the edge is free in three dimensions. Null for an edge that
 * moves along one line, or not at all: there is nothing to lock.
 */
export const freeformEdgeLockDirections = (f: EdgeMoveFreedom): [Vec3, Vec3] | null => {
  if (f.dimension === 3) return [X, Y];
  if (f.dimension !== 2) return null;
  const { u, v } = planeBasis({ origin: ZERO, normal: allowedNormal(f) });
  return [u, v];
};

/** How far (mm) the ray passes from `point`. */
const rayGap = (ray: Ray3, point: Vec3): number => {
  const dir = vec3.normalize(ray.dir);
  const w = vec3.sub(point, ray.origin);
  const along = Math.max(0, vec3.dot(w, dir));
  return vec3.length(vec3.sub(w, vec3.scale(dir, along)));
};

interface Resolved {
  d: Vec3;
  snap: FreeformEdgeMoveSnap | null;
}

const axisSnap = (dir: Vec3): FreeformEdgeMoveSnap => {
  const axis = worldAxisOf(dir);
  return { kind: 'axis', ...(axis ? { axis } : {}) };
};

/**
 * Where a pointer position puts a running edge move, as a vector from its
 * base point. In order: a snap point (laid into the allowed directions), the
 * arrow-key lock, Shift (the nearer lock direction), a world axis within the
 * tolerance, else the whole mm under the cursor. Under a lock a snap point
 * still sets the distance along the locked direction. Null when the ray names
 * no point (it runs along the line, or along the plane): the last vector stays.
 */
const resolveMove = (ff: FreeformGeometry, move: MoveState, a: number, b: number, base: Vec3, input: FreeformEdgeMoveInput): Resolved | null => {
  const f = edgeMoveFreedom(ff, a, b);
  if (f.dimension === 0) return null;
  const sp = input.snapPoint;
  const snapped = (d: Vec3): Resolved => ({ d, snap: { kind: sp!.kind, point: sp!.point } });
  const laid = sp ? constrainEdgeMove(ff, a, b, vec3.sub(sp.point, base)) : null;

  if (f.dimension === 1) {
    if (laid) return snapped(laid);
    const t = closestOnLineToRay(base, f.basis[0], input.ray);
    if (t === null || !Number.isFinite(t)) return null;
    return { d: vec3.scale(f.basis[0], Math.round(t)), snap: null };
  }

  const locks = freeformEdgeLockDirections(f)!;
  const flat = f.dimension === 2;
  /** The distance along a lock direction the cursor names: on the allowed plane its coordinate there, in free space the nearest point of the line to the ray. */
  const alongLock = (dir: Vec3, free: Vec3): number => {
    if (flat) return vec3.dot(free, dir);
    const t = closestOnLineToRay(base, dir, input.ray);
    return t === null || !Number.isFinite(t) ? vec3.dot(free, dir) : t;
  };
  const lock = move.axisLock ?? null;
  const lockDir = lock ? locks[lock === 'x' ? 0 : 1] : null;
  // Under a lock a snap sets the distance along the locked direction only.
  if (laid && lockDir) return snapped(vec3.scale(lockDir, vec3.dot(laid, lockDir)));
  if (laid) return snapped(laid);

  const normal = flat ? allowedNormal(f) : vec3.normalize(input.viewDir ?? input.ray.dir);
  const hit = rayPlane(input.ray, { origin: base, normal });
  if (!hit) return null;
  const free = constrainEdgeMove(ff, a, b, vec3.sub(hit, base));

  if (lockDir) return { d: vec3.scale(lockDir, Math.round(alongLock(lockDir, free))), snap: axisSnap(lockDir) };
  if (input.shift) {
    const dir = Math.abs(vec3.dot(free, locks[0])) >= Math.abs(vec3.dot(free, locks[1])) ? locks[0] : locks[1];
    return { d: vec3.scale(dir, Math.round(alongLock(dir, free))), snap: axisSnap(dir) };
  }

  const tol = input.axisTolerance ?? 0;
  if (tol > 0) {
    let best: { d: Vec3; axis: FreeformAxis; gap: number } | null = null;
    for (const [axis, dir] of WORLD) {
      // An axis that leaves the allowed plane is no direction of this edge.
      if (flat && Math.abs(vec3.dot(dir, normal)) > 1e-6) continue;
      const t = closestOnLineToRay(base, dir, input.ray);
      if (t === null || !Number.isFinite(t)) continue;
      const gap = rayGap(input.ray, vec3.add(base, vec3.scale(dir, t)));
      if (gap <= tol && (!best || gap < best.gap)) best = { d: vec3.scale(dir, Math.round(t)), axis, gap };
    }
    if (best) return { d: best.d, snap: { kind: 'axis', axis: best.axis } };
  }

  // Whole mm: on the allowed plane's own grid, or of the world axes in free space.
  const d: Vec3 = flat
    ? vec3.add(vec3.scale(locks[0], Math.round(vec3.dot(free, locks[0]))), vec3.scale(locks[1], Math.round(vec3.dot(free, locks[1]))))
    : [Math.round(free[0]), Math.round(free[1]), Math.round(free[2])];
  return { d, snap: null };
};

/**
 * The direction a typed distance of a running edge move runs along: the one
 * the distance before it ran along, else the locked direction, else the way
 * the edge is moving now, else the first allowed direction. Null when the
 * edge cannot move.
 */
export const freeformEdgeMoveDirection = (ff: FreeformGeometry, move: MoveState, a: number, b: number): Vec3 | null => {
  // A direction a typed distance already runs along stays, so a negative entry does not turn the next one around.
  if (move.keyboard && move.dir3) return move.dir3;
  const f = edgeMoveFreedom(ff, a, b);
  if (f.dimension === 0) return null;
  const locks = freeformEdgeLockDirections(f);
  if (locks && move.axisLock) return locks[move.axisLock === 'x' ? 0 : 1];
  const d = freeformEdgeMoveDelta(move);
  return vec3.length(d) > FREEFORM_MIN_DISTANCE ? vec3.normalize(d) : f.basis[0];
};

/**
 * What leaving the edit mode, or entering another editing context, does to
 * the edge move: the hovered edge and the Move Edge tool go, and so do a
 * running edge move, a running Add vertex or Divide on an edge, and an edge palette.
 */
export const freeformEdgeStandDown = (s: Pick<AppState, 'move' | 'palette' | 'split'>): Partial<AppState> => ({
  freeformHoverEdge: null,
  freeformEdgeMoveArmed: false,
  ...(s.move?.target.kind === 'freeformEdge' ? { move: null } : {}),
  ...(s.split?.target.kind === 'freeformEdge' ? { split: null } : {}),
  ...(s.palette?.target.kind === 'freeformEdge' ? { palette: null } : {}),
});

/**
 * The arrow-key lock of a running edge move: the distance goes onto the locked
 * direction at once, so Enter right after the arrow is on it. A typed number
 * stays; freeing the lock hands the move back to the cursor.
 */
export const lockFreeformEdgeMove = (ff: FreeformGeometry | undefined, move: MoveState, axis: 'x' | 'y'): MoveState => {
  const next = move.axisLock === axis ? null : axis;
  const free: MoveState = { ...move, axisLock: next, keyboard: false };
  const t = move.target;
  if (!next || !ff || t.kind !== 'freeformEdge' || !move.base3) return free;
  const dir = freeformEdgeLockDirections(edgeMoveFreedom(ff, t.a, t.b))?.[next === 'x' ? 0 : 1];
  if (!dir) return free;
  const now = freeformEdgeMoveDelta(move);
  const typed = move.keyboard && !!move.dir3;
  const d = tidy(vec3.scale(dir, vec3.dot(now, typed ? move.dir3! : dir)));
  return { ...free, dx: d[0], dy: d[1], dz: d[2], snap3: null, keyboard: typed, dir3: typed ? dir : undefined };
};

/**
 * How an edge move ends with nothing moved (Escape, or a commit of no
 * distance): the edge stays selected, unless the Move Edge tool is armed. The
 * tool waits for the next edge with no palette up, as after a commit.
 */
export const freeformEdgeMoveEnd = (s: Pick<AppState, 'palette' | 'freeformEdgeMoveArmed'>): Partial<AppState> => ({
  move: null,
  ...(s.freeformEdgeMoveArmed && s.palette?.target.kind === 'freeformEdge' ? { palette: null } : {}),
});

/**
 * After the model changed under an edge (an undo, a redo, a delete): a
 * running edge move, a running Add vertex or Divide, an edge palette and a
 * hovered edge whose two vertices are no longer an edge of the free form
 * end. One whose edge is still there
 * stays, and a running move goes back to its base point click: the edge may
 * stand somewhere else now, so the old base point and vector say nothing of it.
 */
export const pruneFreeformEdge = (s: AppState): Partial<AppState> => {
  const patch: Partial<AppState> = {};
  const gone = (t: { kind: string; id?: Id; a?: number; b?: number } | undefined): boolean => {
    if (t?.kind !== 'freeformEdge') return false;
    const ff = s.model.freeforms?.[t.id ?? ''];
    return !ff || !isFreeformEdge(ff, t.a ?? -1, t.b ?? -1);
  };
  const move = freeformEdgeMoveOf(s);
  if (gone(move?.target)) patch.move = null;
  else if (move?.base3) patch.move = { ...move, base: null, base3: null, dx: 0, dy: 0, dz: 0, keyboard: false, snap3: null, dir3: undefined };
  if (gone(s.palette?.target)) patch.palette = null;
  // A split keeps its typed or cursor distance: the boxes read it against the edge as it stands now.
  if (gone(s.split?.target)) patch.split = null;
  const h = s.freeformHoverEdge;
  const edit = s.freeformEditId ? s.model.freeforms?.[s.freeformEditId] : undefined;
  if (h && (!edit || !isFreeformEdge(edit, h.a, h.b))) patch.freeformHoverEdge = null;
  return patch;
};

/**
 * The commit of an edge move (called by `commitMove`): one undo step
 * 'Move edge'. A refusal leaves the command armed with a notice. The moved
 * edge stays selected, unless the Move Edge tool is armed (it waits for the
 * next edge).
 */
export const commitFreeformEdgeMove = (get: StoreGet, set: StoreSet, commit: Commit): void => {
  const s0 = get();
  const move = freeformEdgeMoveOf(s0);
  if (!move) return;
  const t = move.target;
  const model = s0.model;
  const ff = model.freeforms?.[t.id];
  // An edge that is gone (the model changed under the command) ends it: no move would ever commit.
  if (!ff || !isFreeformEdge(ff, t.a, t.b)) {
    set({ move: null, palette: null });
    return;
  }
  // The base point comes first, as in every Move.
  if (!move.base3) return;
  const d = freeformEdgeMoveDelta(move);
  if (vec3.length(d) <= FREEFORM_MIN_DISTANCE) {
    // No distance: the move ends with nothing moved.
    set(freeformEdgeMoveEnd(s0));
    return;
  }
  const r = moveEdge(ff, t.a, t.b, d);
  if (!r.ok) {
    s0.setNotice(r.reason);
    return; // still armed: pick another destination
  }
  // Read before the commit: the model swap prunes a palette whose edge the move removed.
  const palette = s0.palette;
  commit((m) => {
    const cur = m.freeforms?.[t.id];
    if (cur) m.freeforms![t.id] = { ...cur, vertices: r.geometry.vertices, faces: r.geometry.faces };
    return m;
  }, 'Move edge');
  const s = get();
  const keep = palette?.target.kind === 'freeformEdge' && !s.freeformEdgeMoveArmed && s.model !== model;
  set({
    move: null,
    palette: keep && palette ? { ...palette, target: { kind: 'freeformEdge', id: t.id, ...edgeRef(r.edge[0], r.edge[1]) } } : null,
  });
};

export const createFreeformEdgeSlice: StoreSlice<FreeformEdgeSlice> = (set, get) => ({
  freeformHoverEdge: null,
  freeformEdgeMoveArmed: false,

  setFreeformHoverEdge: (edge) => {
    const cur = get().freeformHoverEdge;
    if (cur === edge) return;
    if (cur && edge && cur.a === edge.a && cur.b === edge.b && sameVec(cur.at, edge.at)) return;
    set({ freeformHoverEdge: edge });
  },

  startFreeformEdgeMove: () => {
    if (!get().freeformEditId) return;
    set({
      ...clearedSelection(),
      freeformEdgeMoveArmed: true,
      freeformPushPullArmed: false,
      freeformTool: null,
      pushpull: null,
      move: null,
      palette: null,
    });
  },

  cancelFreeformEdgeMove: () => {
    const s = get();
    if (!s.freeformEdgeMoveArmed) return;
    set({ freeformEdgeMoveArmed: false, ...(s.move?.target.kind === 'freeformEdge' ? { move: null, palette: null } : {}) });
  },

  pickFreeformEdge: (id, p, q, clientX, clientY) => {
    const s = get();
    const { a, b } = edgeRef(p, q);
    const ff = s.freeformEditId === id ? s.model.freeforms?.[id] : undefined;
    if (!ff || !isFreeformEdge(ff, a, b)) return;
    if (!s.freeformEdgeMoveArmed) {
      s.openPalette({ kind: 'freeformEdge', id, a, b }, clientX, clientY);
      return;
    }
    // The click on the edge is the base point: where the cursor met it, else its middle.
    const h = s.freeformHoverEdge;
    const base = h && h.a === a && h.b === b ? h.at : vec3.lerp(ff.vertices[a], ff.vertices[b], 0.5);
    s.startMoveFreeformEdge(id, a, b, { x: clientX, y: clientY }, base);
  },

  startMoveFreeformEdge: (id, p, q, at, base) => {
    const s = get();
    const { a, b } = edgeRef(p, q);
    const ff = s.freeformEditId === id ? s.model.freeforms?.[id] : undefined;
    if (!ff || !isFreeformEdge(ff, a, b)) return;
    if (edgeMoveFreedom(ff, a, b).dimension === 0) {
      s.setNotice(EDGE_MOVE_REASON_PINNED);
      return;
    }
    // The palette carries the distance field (MoveControls), so it opens on the edge when the click names a place.
    if (at) s.openPalette({ kind: 'freeformEdge', id, a, b }, at.x, at.y);
    set({
      move: {
        target: { kind: 'freeformEdge', id, a, b },
        base: base ? [base[0], base[1]] : null,
        base3: base ?? null,
        dx: 0,
        dy: 0,
        dz: 0,
        keyboard: false,
        snap3: null,
      },
      pushpull: null,
      split: null,
      draw: null,
      rotate: null,
      mirror: null,
      linkSourceId: null,
      freeformTool: null,
    });
  },

  setMoveBase3d: (input) => {
    const s = get();
    const move = freeformEdgeMoveOf(s);
    if (!move) return;
    const ff = s.model.freeforms?.[move.target.id];
    if (!ff || !isFreeformEdge(ff, move.target.a, move.target.b)) return;
    let base = input.snapPoint?.point;
    if (!base) {
      const p = ff.vertices[move.target.a];
      const q = ff.vertices[move.target.b];
      const len = vec3.distance(p, q);
      const dir = vec3.normalize(vec3.sub(q, p));
      const t = closestOnLineToRay(p, dir, input.ray);
      // A ray along the edge names no point of it: its middle.
      const along = t === null || !Number.isFinite(t) ? len / 2 : Math.min(len, Math.max(0, t));
      base = vec3.add(p, vec3.scale(dir, along));
    }
    set({ move: { ...move, base: [base[0], base[1]], base3: base, dx: 0, dy: 0, dz: 0, snap3: null } });
  },

  moveCursor3d: (input) => {
    const s = get();
    const move = freeformEdgeMoveOf(s);
    if (!move || !move.base3 || move.keyboard) return;
    const ff = s.model.freeforms?.[move.target.id];
    if (!ff || !isFreeformEdge(ff, move.target.a, move.target.b)) return;
    const r = resolveMove(ff, move, move.target.a, move.target.b, move.base3, input);
    if (!r) return;
    r.d = tidy(r.d);
    const was = move.snap3 ?? null;
    const sameSnap =
      was === r.snap ||
      (!!was && !!r.snap && was.kind === r.snap.kind && was.axis === r.snap.axis && (was.point === r.snap.point || (!!was.point && !!r.snap.point && sameVec(was.point, r.snap.point))));
    if (sameVec(freeformEdgeMoveDelta(move), r.d) && sameSnap) return;
    set({ move: { ...move, dx: r.d[0], dy: r.d[1], dz: r.d[2], snap3: r.snap, dir3: undefined } });
  },

  setMoveDistance3d: (value) => {
    const s = get();
    const move = freeformEdgeMoveOf(s);
    if (!move || !move.base3 || !Number.isFinite(value)) return;
    const ff = s.model.freeforms?.[move.target.id];
    if (!ff || !isFreeformEdge(ff, move.target.a, move.target.b)) return;
    const dir = freeformEdgeMoveDirection(ff, move, move.target.a, move.target.b);
    if (!dir) return;
    const d = tidy(vec3.scale(dir, value));
    set({ move: { ...move, dx: d[0], dy: d[1], dz: d[2], keyboard: true, snap3: null, dir3: dir } });
  },
});
