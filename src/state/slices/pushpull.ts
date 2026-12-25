/**
 * Push-pull slice (P0-T4): move an **edge** perpendicular to its own direction by
 * a signed distance, detaching collinear siblings with connector edges and
 * letting dependents follow (see core `pushPullEdge`) — or move one **wall
 * baseline run** perpendicular, stretching its neighbours (see
 * `pushPullWallSegment`). Every path routes through the shared `commit`
 * (which resolves glue + offsets, refuses an edit an opening no longer fits and
 * records history); the edge path also hands its jog connectors to the jog
 * slice. Until stage 12 (behaviour fix 4) the edge path set the model and
 * history itself. A refused commit leaves the command armed, for every target.
 *
 * Push to distance (pushpullRef.ts): a click on a snapped point sets the
 * reference (`pushPullClick`), the distance box on the canvas then holds D,
 * the distance from it; Escape steps back one rung (`stepBackPushPull`).
 */
import {
  pushPullEdge,
  pushPullWallSegment,
  pushPullTerrainBoundary,
  activeSnapCandidates,
  emptySelectionRefs,
  resolveSnap,
  editCrossesItself,
  type AlignSnap,
  type Id,
  type JogConnector,
} from '@core/index';
import { snapVisibilityOf } from '../snapVisibility';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { planTransformRefused } from './tiles';
import { pushedOutlineEdge } from './planRegions';
import { plantingAreaRing } from './plantingAreas';
import { SELF_CROSSING_NOTICE } from './draw';
import { commitReferencePushPull, referenceEdgeWorld } from './underlayEdit';
import type { Vec2 } from '@core/geometry/vec2';
import type { Vec3 } from '@core/geometry/vec3';
import { endGesture } from '../gesture';
import { commitFreeformPushPull, freeformFaceCentroid } from './freeformTool';
import { faceNormal } from '@core/freeform';
import { PUSHPULL_NUMBER_NOTICE, newPushPullRef, refDistance, withCursorDistance, type PushPullRef } from './pushpullRef';

export * from './pushpullRef';

/**
 * In-progress push-pull command. The edge moves perpendicular to its own
 * direction by `distance` (signed: positive = the edge's left normal). The
 * cursor drives the distance (its offset projected onto the normal) until the
 * user types a value, which sets `keyboard` and freezes cursor tracking. On
 * commit, collinear siblings are detached with connector edges and dependents
 * follow (see `pushPullEdge`).
 */
/**
 * What a push-pull command acts on: a loose model `edge` (offsets perpendicular,
 * detaching collinear siblings with connectors — see `pushPullEdge`) or a wall
 * `wallSegment` baseline run (translates the run perpendicular; neighbours
 * stretch — see `pushPullWallSegment`).
 */
export type PushPullTarget =
  | { kind: 'edge'; edgeId: Id }
  | { kind: 'wallSegment'; wallId: Id; segIndex: number }
  // A terrain boundary (or hole-rim) segment: a plain ring-vertex move.
  | { kind: 'terrainBoundary'; terrainId: Id; segIndex: number; hole?: number }
  // An edge of a plan region's outline: its two corners slide along their neighbours.
  | { kind: 'planRegion'; id: Id; segIndex: number }
  // An edge of ring `ring` of a planting area's outline, the same way.
  | { kind: 'plantingArea'; id: Id; ring: number; segIndex: number }
  // An edge of an underlay's boundary, the same way.
  | { kind: 'referenceEdge'; id: Id; ring: number; edge: number }
  // A face of the free form in edit (v119): it moves along its own normal, in 3D.
  | { kind: 'freeformFace'; id: Id; face: number };

export interface PushPullState {
  target: PushPullTarget;
  distance: number;
  keyboard: boolean;
  snap: AlignSnap | null; // the geometry the offset locked onto (cursor search), or null
  /** Push/Pull to Distance (its own command): a click on a snapped point sets the reference instead of applying. */
  toDistance?: boolean;
  /** Push to distance: the reference a click on a snapped point set (pushpullRef.ts). */
  ref?: PushPullRef;
  /** A face push/pull in 3D: the point the cursor is snapped to, or null. */
  snap3?: Vec3 | null;
  /** The distance box on the canvas holds keyboard focus. */
  focus?: boolean;
}

/** Push to distance and the distance box: the actions beside the plain push/pull ones. */
export interface PushPullRefActions {
  /** The running push/pull becomes Push/Pull to Distance (the palette's second verb starts it this way). */
  markPushPullToDistance: () => void;
  /** A click on the snapped point sets the reference there (the box takes focus, D = 0). Nothing without a snap. */
  setPushPullRef: () => void;
  /** Type D, the unsigned distance from the reference on the cursor's side; a negative flips it. */
  setPushPullRefDistance: (d: number) => void;
  /** The distance box's typed value: D from the reference, else the signed distance. Null (an emptied box) hands it back to the cursor. */
  setPushPullBox: (value: number | null) => void;
  /** The distance box gained (`on`) or lost focus. */
  focusPushPullBox: (on?: boolean) => void;
  /** A click of a running push/pull: in Push/Pull to Distance, on a snap with no reference it sets the reference; else it applies. */
  pushPullClick: () => void;
  /** Escape: drop the reference, else cancel the push/pull. */
  stepBackPushPull: () => void;
}

type PushPullSlice = Pick<
  AppState,
  | 'pushpull'
  | 'startPushPull'
  | 'startPushPullWallSegment'
  | 'startPushPullTerrainBoundary'
  | 'pushPullCursor'
  | 'setPushPullDistance'
  | 'beginPushPullKeyboard'
  | 'commitPushPull'
  | 'cancelPushPull'
> &
  PushPullRefActions;

/** The endpoints of the push-pull target's line in the active frame (or null). */
const targetSegment = (
  s: Pick<AppState, 'pushpull' | 'model'>,
): { a: [number, number]; b: [number, number] } | null => {
  const t = s.pushpull?.target;
  if (!t) return null;
  if (t.kind === 'edge') {
    const e = s.model.edges[t.edgeId];
    return e ? { a: [e.start[0], e.start[1]], b: [e.end[0], e.end[1]] } : null;
  }
  if (t.kind === 'terrainBoundary') {
    const terr = s.model.terrains[t.terrainId];
    const ring = t.hole !== undefined ? terr?.holes?.[t.hole] : terr?.boundary;
    if (!ring || ring.length < 3) return null;
    const a = ring[t.segIndex % ring.length];
    const b = ring[(t.segIndex + 1) % ring.length];
    return { a: [a[0], a[1]], b: [b[0], b[1]] };
  }
  if (t.kind === 'planRegion') {
    const ring = s.model.planRegions?.[t.id]?.outline;
    if (!ring || ring.length < 3) return null;
    const a = ring[t.segIndex % ring.length];
    const b = ring[(t.segIndex + 1) % ring.length];
    return { a: [a[0], a[1]], b: [b[0], b[1]] };
  }
  if (t.kind === 'plantingArea') {
    const ring = plantingAreaRing(s.model, t.id, t.ring);
    const [a, b] = [ring[t.segIndex], ring[(t.segIndex + 1) % ring.length]];
    return a && b ? { a: [a[0], a[1]], b: [b[0], b[1]] } : null;
  }
  if (t.kind === 'referenceEdge') return referenceEdgeWorld(s.model, t.id, t.ring, t.edge);
  if (t.kind === 'freeformFace') return null; // a 3D target: `pushPullCursor3d` drives it
  const w = s.model.walls[t.wallId];
  const a = w?.baseline[t.segIndex];
  const b = w?.baseline[t.segIndex + 1];
  return a && b ? { a: [a[0], a[1]], b: [b[0], b[1]] } : null;
};

/**
 * The push direction of the running push/pull: its anchor (the target line's
 * middle in the active frame, z 0; a face's centroid in 3D) and unit normal.
 */
export const pushPullAxis = (s: Pick<AppState, 'pushpull' | 'model'>): { anchor: Vec3; normal: Vec3 } | null => {
  const t = s.pushpull?.target;
  if (t?.kind === 'freeformFace') {
    const ff = s.model.freeforms?.[t.id];
    return ff?.faces[t.face] ? { anchor: freeformFaceCentroid(ff, t.face), normal: faceNormal(ff, t.face) } : null;
  }
  const seg = targetSegment(s);
  if (!seg) return null;
  const len = Math.hypot(seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]);
  if (len === 0) return null;
  return {
    anchor: [(seg.a[0] + seg.b[0]) / 2, (seg.a[1] + seg.b[1]) / 2, 0],
    normal: [-(seg.b[1] - seg.a[1]) / len, (seg.b[0] - seg.a[0]) / len, 0],
  };
};

export const createPushPullSlice: StoreSlice<PushPullSlice> = (set, get, commit) => ({
  pushpull: null,

  startPushPull: (edgeId) =>
    planTransformRefused(get()) ||
    set({
      pushpull: { target: { kind: 'edge', edgeId }, distance: 0, keyboard: false, snap: null },
      move: null,
      split: null,
      draw: null,
      linkSourceId: null,
    }),

  startPushPullTerrainBoundary: (terrainId, segIndex, hole) =>
    planTransformRefused(get()) ||
    set({
      pushpull: {
        target: { kind: 'terrainBoundary', terrainId, segIndex, ...(hole !== undefined ? { hole } : {}) },
        distance: 0,
        keyboard: false,
        snap: null,
      },
      move: null,
      split: null,
      draw: null,
      linkSourceId: null,
    }),

  startPushPullWallSegment: (wallId, segIndex) =>
    planTransformRefused(get()) ||
    set({
      pushpull: { target: { kind: 'wallSegment', wallId, segIndex }, distance: 0, keyboard: false, snap: null },
      move: null,
      split: null,
      draw: null,
      linkSourceId: null,
    }),

  pushPullCursor: (point, snapWorld = 0, refCandidates = [], vis) => {
    const { pushpull, model, activeGroupId } = get();
    if (!pushpull || pushpull.keyboard || pushpull.target.kind === 'freeformFace') return;
    const seg = targetSegment(get());
    if (!seg) return;
    // Distance = cursor offset from the segment midpoint, projected onto its left
    // normal (so motion is constrained perpendicular to the run/edge).
    const dx = seg.b[0] - seg.a[0];
    const dy = seg.b[1] - seg.a[1];
    const len = Math.hypot(dx, dy);
    if (len === 0) return;
    const nx = -dy / len;
    const ny = dx / len;
    const mx = (seg.a[0] + seg.b[0]) / 2;
    const my = (seg.a[1] + seg.b[1]) / 2;
    let distance = (point[0] - mx) * nx + (point[1] - my) * ny;
    let snap: AlignSnap | null = null;
    // Snap to geometry **around the cursor** (any element type / reference) via the
    // shared resolver, locking the perpendicular offset to its depth — motion stays
    // perpendicular, but it only locks onto what the mouse is near (no projecting
    // search). The target's own element is excluded so it never aligns to itself.
    if (snapWorld > 0) {
      const t = pushpull.target;
      const exclude =
        t.kind === 'edge'
          ? { ...emptySelectionRefs(), edgeIds: [t.edgeId] }
          : t.kind === 'terrainBoundary'
            ? { ...emptySelectionRefs(), terrainIds: [t.terrainId] }
            : t.kind === 'planRegion' || t.kind === 'referenceEdge'
              ? emptySelectionRefs()
              : t.kind === 'plantingArea'
                ? { ...emptySelectionRefs(), plantingAreaIds: [t.id] }
                : { ...emptySelectionRefs(), wallIds: [t.wallId] };
      const candidates = activeSnapCandidates(model, activeGroupId, exclude, vis ?? snapVisibilityOf(get()));
      const hit = resolveSnap([...candidates, ...refCandidates], point, snapWorld, {
        constrainTo: { kind: 'normal', a: seg.a, b: seg.b },
      });
      if (hit && hit.distance !== null) {
        distance = hit.distance;
        snap = { point: hit.point, kind: hit.kind, guides: hit.guides };
      }
    }
    set({ pushpull: { ...withCursorDistance(pushpull, distance), snap } });
  },

  setPushPullDistance: (value) => {
    const { pushpull } = get();
    if (!pushpull) return;
    set({ pushpull: { ...pushpull, distance: value, keyboard: true, snap: null, ...(pushpull.snap3 ? { snap3: null } : {}) } });
  },

  beginPushPullKeyboard: () => {
    const { pushpull } = get();
    // The 3D snap goes too: a click on a marker left on screen would apply, not set the reference.
    if (pushpull && !pushpull.keyboard) set({ pushpull: { ...pushpull, keyboard: true, snap: null, ...(pushpull.snap3 ? { snap3: null } : {}) } });
  },

  commitPushPull: () => {
    // A slider or scrub preview lands first (stage 11): this replaces the model outside commit.
    endGesture(null, { close: true });
    const { pushpull, model } = get();
    if (!pushpull) return;
    if (!Number.isFinite(pushpull.distance)) {
      get().setNotice(PUSHPULL_NUMBER_NOTICE);
      return; // still armed
    }
    if (Math.abs(pushpull.distance) <= 1e-6) {
      set({ pushpull: null, palette: null });
      return;
    }
    const t = pushpull.target;
    if (t.kind === 'freeformFace') {
      commitFreeformPushPull(get, set, commit);
      return;
    }
    if (t.kind === 'terrainBoundary') {
      // A boundary-segment push is a plain ring-vertex move through the shared
      // commit (resolve + history); corners stay closed in the core helper.
      // An outline that would cross itself is refused, as the draw tool refuses it.
      const terrain = model.terrains[t.terrainId];
      if (terrain) {
        const ringOf = (x: typeof terrain) => (t.hole !== undefined ? x.holes?.[t.hole] : x.boundary) ?? [];
        const probe = { ...model, terrains: { [t.terrainId]: { ...terrain, boundary: [...terrain.boundary], holes: terrain.holes?.map((h) => [...h]) } } };
        pushPullTerrainBoundary(probe, t.terrainId, t.segIndex, pushpull.distance, t.hole);
        const xy = (p: Vec3): Vec2 => [p[0], p[1]];
        if (editCrossesItself(ringOf(terrain).map(xy), ringOf(probe.terrains[t.terrainId]).map(xy))) {
          get().setNotice(SELF_CROSSING_NOTICE);
          return; // still armed: push another distance
        }
      }
      commit((m) => pushPullTerrainBoundary(m, t.terrainId, t.segIndex, pushpull.distance, t.hole));
      set({ pushpull: null, palette: null });
      return;
    }
    if (t.kind === 'planRegion') {
      const r = model.planRegions?.[t.id];
      const outline = r ? pushedOutlineEdge(r.outline, t.segIndex, pushpull.distance) : null;
      if (outline) {
        get().updatePlanRegion(t.id, { outline });
        if (get().model === model) return; // refused: still armed, push another distance
      }
      set({ pushpull: null });
      return;
    }
    if (t.kind === 'plantingArea') {
      const ring = pushedOutlineEdge(plantingAreaRing(model, t.id, t.ring), t.segIndex, pushpull.distance);
      if (ring && !get().setPlantingAreaRing(t.id, t.ring, ring)) {
        get().setNotice(SELF_CROSSING_NOTICE);
        return; // still armed: push another distance
      }
      set({ pushpull: null });
      return;
    }
    if (t.kind === 'referenceEdge') {
      // One crop edit in the underlay's own frame; the underlay stays selected.
      if (!commitReferencePushPull(get, t.id, t.ring, t.edge, pushpull.distance)) return; // refused: still armed
      set({ pushpull: null, palette: null });
      return;
    }
    // A target that is gone (the model changed under the command) ends it: no distance would ever commit.
    if (t.kind === 'wallSegment' ? !model.walls[t.wallId] : !model.edges[t.edgeId]) {
      set({ pushpull: null, palette: null });
      return;
    }
    if (t.kind === 'wallSegment') {
      // A baseline-run push is a plain vertex move: the shared `commit` resolves
      // glue + offsets and records history. Keep the wall selected.
      commit((m) => pushPullWallSegment(m, t.wallId, t.segIndex, pushpull.distance));
      if (get().model === model) return; // refused: still armed, push another distance
      set({ pushpull: null, palette: null });
      return;
    }
    // pushPullEdge resolves internally and returns any jog connectors that need an
    // interactive parameter choice. Since stage 12 (behaviour fix 4) the edit goes
    // through the shared commit like every other edit: glue, the solver, member
    // reposition, wall hosts, opening reprojection (an opening that no longer fits
    // refuses the push-pull with a notice), the no-op check, link warnings, the
    // ChangeSet and the action log. Up to stage 11 it set the model and history
    // here directly and skipped all of that.
    let pending: JogConnector[] = [];
    const before = model;
    commit(
      (m) => {
        // pushPullEdge writes into the draft and returns a resolved copy built on it;
        // the draft takes the copy's fields so the transform returns the draft itself.
        const r = pushPullEdge(m, t.edgeId, pushpull.distance);
        pending = r.pending;
        const out = r.model as unknown as Record<string, unknown>;
        const draft = m as unknown as Record<string, unknown>;
        for (const k of Object.keys(out)) if (draft[k] !== out[k]) draft[k] = out[k];
        return m;
      },
      'Push/pull',
    );
    if (get().model === before) return; // refused: still armed, push another distance
    set({ pushpull: null, palette: null, selectedEdgeIds: [], jog: pending.length > 0 ? { items: pending, index: 0 } : null });
  },

  cancelPushPull: () => set({ pushpull: null }),

  markPushPullToDistance: () => {
    const pp = get().pushpull;
    if (pp && !pp.toDistance) set({ pushpull: { ...pp, toDistance: true } });
  },

  setPushPullRef: () => {
    const pp = get().pushpull;
    if (!pp || !pp.toDistance || pp.ref || !Number.isFinite(pp.distance)) return;
    const point: Vec3 | null =
      pp.target.kind === 'freeformFace' ? pp.snap3 ?? null : pp.snap ? [pp.snap.point[0], pp.snap.point[1], 0] : null;
    if (!point) return;
    // Inside a snap lock the distance already is the snap's depth along the push direction.
    set({ pushpull: { ...pp, ref: newPushPullRef(point, pp.distance), keyboard: false, focus: true } });
  },

  setPushPullRefDistance: (d) => {
    const pp = get().pushpull;
    if (!pp?.ref) return;
    set({ pushpull: { ...pp, distance: refDistance(pp.ref, d), keyboard: true, snap: null, snap3: null } });
  },

  setPushPullBox: (value) => {
    const pp = get().pushpull;
    if (!pp) return;
    if (value === null) set({ pushpull: { ...pp, keyboard: false } });
    else if (pp.ref) get().setPushPullRefDistance(value);
    else set({ pushpull: { ...pp, distance: value, keyboard: true, snap: null, snap3: null } });
  },

  focusPushPullBox: (on = true) => {
    const pp = get().pushpull;
    if (pp && !!pp.focus !== on) set({ pushpull: { ...pp, focus: on } });
  },

  pushPullClick: () => {
    const pp = get().pushpull;
    if (!pp) return;
    const snapped = pp.target.kind === 'freeformFace' ? !!pp.snap3 : !!pp.snap;
    if (pp.toDistance && snapped && !pp.ref && !pp.keyboard) get().setPushPullRef();
    else get().commitPushPull();
  },

  stepBackPushPull: () => {
    const pp = get().pushpull;
    if (!pp) return;
    if (!pp.ref) {
      get().cancelPushPull();
      return;
    }
    const { ref: _ref, ...rest } = pp;
    set({ pushpull: { ...rest, keyboard: false, focus: false } });
  },
});
