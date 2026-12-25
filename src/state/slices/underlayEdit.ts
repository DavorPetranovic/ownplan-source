/**
 * An underlay's boundary edited by its parts, in the grammar of a fill's
 * outline: a corner moves with the shared Move (starting on the corner), an
 * edge moves (base point, then destination), pushes / pulls, or takes a new
 * corner (the split command); Delete vertex removes a corner. The boundary is
 * the crop (outer ring 0, then the holes), else the underlay's frame, which
 * the first edit turns into the crop (the drawing boundary's precedent).
 *
 * The commands run in world on the cursor; only the points an edit moves are
 * converted to the underlay's local frame (`refLocalFromWorld`), so the rest
 * of the crop stays exactly as stored. Each finished edit is one
 * `setReferenceClip`: one undo step, refused when a ring would cross itself.
 */
import {
  DEFAULT_PLACEMENT,
  refLocalFromWorld,
  refWorldFromLocal,
  removeBoundaryVertex,
  underlayRings,
  type Id,
  type Reference,
  type SceneModel,
  type SnapEdge,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import type { AppState, MoveTarget } from '../store';
import type { StoreSlice } from './types';
import { planTransformRefused } from './tiles';
import { refCommandSelection } from './refTransform';
import { pushedOutlineEdge, insertedOutlineVertex } from './planRegions';
import { newSplit } from './splitState';

/** Why a corner of an underlay's outer ring cannot go (the plan region's wording). */
export const UNDERLAY_KEEPS_CORNERS = 'An underlay keeps at least 3 corners.';

type Models = Pick<SceneModel, 'references'>;
type PartMove = Extract<MoveTarget, { kind: 'referenceVertex' | 'referenceEdge' }>;

/**
 * The rings an edit of an underlay starts from (local frame, outer first): its
 * crop, else its frame (`underlayRings`), which the edit then writes as the crop.
 */
export const seedClipRings = (ref: Reference, prepared?: Parameters<typeof underlayRings>[1]): Vec2[][] | null =>
  underlayRings(ref, prepared);

/** Underlay `id`'s boundary rings in its local frame (its DXF's bounds from the DXF store), or null. */
export const referenceRings = (model: Models, id: Id): Vec2[][] | null => {
  const ref = model.references[id];
  if (!ref) return null;
  const entry = useDxfDrawings.getState().entries[id];
  return seedClipRings(ref, entry?.status === 'ready' ? entry.prepared : undefined);
};

const placementOf = (model: Models, id: Id) => model.references[id]?.placement ?? DEFAULT_PLACEMENT;

/** Underlay `id`'s boundary rings in world, or null. */
export const referenceRingsWorld = (model: Models, id: Id): Vec2[][] | null => {
  const rings = referenceRings(model, id);
  const pl = placementOf(model, id);
  return rings ? rings.map((r) => r.map((p) => refWorldFromLocal(pl, p))) : null;
};

/** Edge `edge` of ring `ring` of underlay `id`, in world, or null. */
export const referenceEdgeWorld = (model: Models, id: Id, ring: number, edge: number): { a: Vec2; b: Vec2 } | null => {
  const r = referenceRingsWorld(model, id)?.[ring];
  if (!r || r.length < 3 || edge < 0 || edge >= r.length) return null;
  return { a: r[edge], b: r[(edge + 1) % r.length] };
};

/** The corner indices a part Move carries: the corner, or the edge's two ends. */
const movedIndices = (t: PartMove, n: number): number[] => (t.kind === 'referenceVertex' ? [t.index] : [t.edge, (t.edge + 1) % n]);

/**
 * The world rings with a part Move's corners shifted by (dx, dy): its ghost
 * while running, and what it commits. Null when the part is gone.
 */
export const referenceMovedRingsWorld = (model: Models, t: PartMove, dx: number, dy: number): Vec2[][] | null => {
  const rings = referenceRingsWorld(model, t.id);
  const r = rings?.[t.ring];
  if (!rings || !r || r.length < 3) return null;
  const moved = new Set(movedIndices(t, r.length));
  return rings.map((ring, ri) => (ri === t.ring ? ring.map((p, i): Vec2 => (moved.has(i) ? [p[0] + dx, p[1] + dy] : p)) : ring));
};

/**
 * Snap inputs of a part Move (see `moveSnapQuery`): the moved corners are the
 * anchors. A corner's own former position stays a target (its ghost); the
 * moving ring's edges that stay put are targets too. An edge's ends are
 * excluded, as a model edge's are.
 */
export const referenceMoveSnap = (model: Models, t: PartMove): { anchors: Vec2[]; extra: SnapEdge[]; selfExclude: Vec2[] } => {
  const r = referenceRingsWorld(model, t.id)?.[t.ring];
  if (!r || r.length < 3) return { anchors: [], extra: [], selfExclude: [] };
  const n = r.length;
  const moved = new Set(movedIndices(t, n));
  const anchors = [...moved].map((i) => r[i]);
  const extra: SnapEdge[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (!moved.has(i) && !moved.has(j)) extra.push({ start: r[i], end: r[j] });
  }
  if (t.kind === 'referenceVertex') {
    extra.push({ start: anchors[0], end: anchors[0] }); // the corner where it stood
    return { anchors, extra, selfExclude: [] };
  }
  return { anchors, extra, selfExclude: anchors };
};

/** Write local rings as the crop: one undo step. False when refused (a ring would cross itself). */
const commitRings = (get: () => AppState, id: Id, rings: Vec2[][]): boolean => {
  const before = get().model;
  get().setReferenceClip(id, { outer: rings[0], holes: rings.slice(1) });
  return get().model !== before;
};

/** Local rings with the given world points written at `ring`'s indices (the rest kept as stored). */
const withWorldPoints = (model: Models, id: Id, ring: number, pts: Map<number, Vec2>): Vec2[][] | null => {
  const rings = referenceRings(model, id);
  if (!rings?.[ring]) return null;
  const pl = placementOf(model, id);
  return rings.map((r, ri) => (ri === ring ? r.map((p, i) => (pts.has(i) ? refLocalFromWorld(pl, pts.get(i)!) : p)) : r));
};

/**
 * Commit a part Move by (dx, dy) world. False when refused (the command stays
 * armed); a part that is gone has nothing to commit and ends it.
 */
export const commitReferenceMove = (get: () => AppState, t: PartMove, dx: number, dy: number): boolean => {
  const r = referenceRingsWorld(get().model, t.id)?.[t.ring];
  if (!r || r.length < 3) return true;
  const pts = new Map(movedIndices(t, r.length).map((i): [number, Vec2] => [i, [r[i][0] + dx, r[i][1] + dy]]));
  const rings = withWorldPoints(get().model, t.id, t.ring, pts);
  return !rings || commitRings(get, t.id, rings);
};

/** Commit a Push/pull of a boundary edge by `distance` (world, + = its left normal). False when refused. */
export const commitReferencePushPull = (get: () => AppState, id: Id, ring: number, edge: number, distance: number): boolean => {
  const r = referenceRingsWorld(get().model, id)?.[ring];
  const pushed = r ? pushedOutlineEdge(r, edge, distance) : null;
  if (!r || !pushed) return true;
  const j = (edge + 1) % r.length;
  const rings = withWorldPoints(get().model, id, ring, new Map([[edge, pushed[edge]], [j, pushed[j]]]));
  return !rings || commitRings(get, id, rings);
};

/** Commit a new corner on a boundary edge at a world point (Add vertex). False when refused. */
export const commitReferenceSplit = (get: () => AppState, id: Id, ring: number, edge: number, world: Vec2): boolean => {
  const rings = referenceRings(get().model, id);
  const r = rings?.[ring];
  const next = r ? insertedOutlineVertex(r, edge, refLocalFromWorld(placementOf(get().model, id), world)) : null;
  return !rings || !next || commitRings(get, id, rings.map((x, ri) => (ri === ring ? next : x)));
};

/**
 * Commit new corners on a boundary edge at world points ordered from the
 * edge's start to its end (Divide): one crop edit. Each corner becomes the
 * vertex after the one before it. False when refused.
 */
export const commitReferenceDivide = (get: () => AppState, id: Id, ring: number, edge: number, world: Vec2[]): boolean => {
  const rings = referenceRings(get().model, id);
  let next: Vec2[] | null = rings?.[ring] ?? null;
  if (!rings || !next) return true;
  const pl = placementOf(get().model, id);
  for (let k = 0; k < world.length && next; k++) next = insertedOutlineVertex(next, edge + k, refLocalFromWorld(pl, world[k]));
  return !next || commitRings(get, id, rings.map((x, ri) => (ri === ring ? next! : x)));
};

/** The running part commands of underlay `id` stood down (its boundary changed under them). */
export const referencePartCommandsEnded = (s: Pick<AppState, 'move' | 'pushpull' | 'split'>, id: Id): Partial<AppState> => {
  const out: Partial<AppState> = {};
  const m = s.move?.target;
  if ((m?.kind === 'referenceVertex' || m?.kind === 'referenceEdge' || m?.kind === 'reference') && m.id === id) out.move = null;
  if (s.pushpull?.target.kind === 'referenceEdge' && s.pushpull.target.id === id) out.pushpull = null;
  if (s.split?.target.kind === 'referenceEdge' && s.split.target.id === id) out.split = null;
  return out;
};

type UnderlayEditSlice = Pick<
  AppState,
  | 'startMoveReferenceVertex'
  | 'startMoveReferenceEdge'
  | 'startPushPullReferenceEdge'
  | 'startSplitReferenceEdge'
  | 'deleteReferenceVertex'
>;

/** One pointer command at a time: what a part command stands down as it starts. */
const STAND_DOWN = {
  rotate: null,
  mirror: null,
  crop: null,
  setOrigin: null,
  rotateRef: null,
  draw: null,
  linkSourceId: null,
} as const;

export const createUnderlayEditSlice: StoreSlice<UnderlayEditSlice> = (set, get) => ({
  startMoveReferenceVertex: (id, ring, index) => {
    if (planTransformRefused(get())) return;
    const p = referenceRingsWorld(get().model, id)?.[ring]?.[index];
    if (!p) return;
    set({
      // The corner is its own base point: it follows the cursor and snaps there.
      move: { target: { kind: 'referenceVertex', id, ring, index }, base: [p[0], p[1]], dx: 0, dy: 0, keyboard: false },
      split: null,
      pushpull: null,
      ...STAND_DOWN,
      ...refCommandSelection(get(), id),
    });
  },

  startMoveReferenceEdge: (id, ring, edge) => {
    if (planTransformRefused(get())) return;
    if (!referenceEdgeWorld(get().model, id, ring, edge)) return;
    set({
      move: { target: { kind: 'referenceEdge', id, ring, edge }, base: null, dx: 0, dy: 0, keyboard: false },
      split: null,
      pushpull: null,
      ...STAND_DOWN,
      ...refCommandSelection(get(), id),
    });
  },

  startPushPullReferenceEdge: (id, ring, edge) => {
    if (planTransformRefused(get())) return;
    if (!referenceEdgeWorld(get().model, id, ring, edge)) return;
    set({
      pushpull: { target: { kind: 'referenceEdge', id, ring, edge }, distance: 0, keyboard: false, snap: null },
      move: null,
      split: null,
      ...STAND_DOWN,
      ...refCommandSelection(get(), id),
    });
  },

  startSplitReferenceEdge: (id, ring, edge) => {
    if (planTransformRefused(get())) return;
    if (!referenceEdgeWorld(get().model, id, ring, edge)) return;
    set({
      split: newSplit({ kind: 'referenceEdge', id, ring, edge }),
      move: null,
      pushpull: null,
      ...STAND_DOWN,
      ...refCommandSelection(get(), id),
    });
  },

  deleteReferenceVertex: (id, ring, index) => {
    const rings = referenceRings(get().model, id);
    const r = rings?.[ring];
    if (!rings || !r || index < 0 || index >= r.length) return false;
    let next: Vec2[][];
    if (ring === 0) {
      const outer = removeBoundaryVertex(r, index);
      if (!outer) {
        get().setNotice(UNDERLAY_KEEPS_CORNERS);
        return false;
      }
      next = [outer, ...rings.slice(1)];
    } else if (r.length > 3) next = rings.map((x, ri) => (ri === ring ? x.filter((_, i) => i !== index) : x));
    else next = rings.filter((_, ri) => ri !== ring); // a hole below 3 corners is dropped
    if (!commitRings(get, id, next)) return false;
    // The corner is gone: its palette closes, the underlay stays selected.
    const t = get().palette?.target;
    if (t?.kind === 'reference' && t.id === id && t.ring !== undefined) set({ palette: null });
    return true;
  },
});
