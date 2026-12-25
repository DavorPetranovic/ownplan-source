/**
 * Move slice (P0-T4): the CAD-style move command over an edge, a shared vertex, a
 * whole group/selection, a wall baseline node, or a contour vertex. Pick a base
 * point, then the X/Y delta is cursor-driven (or typed); commit applies it via
 * shared-vertex topology (or an O(1) group transform edit). Every target snaps
 * against one comprehensive candidate set — any edge or vertex of any element
 * type, in any frame (`core/transformSelection.ts:activeSnapCandidates`) — so a
 * move locks onto geometry regardless of group membership or geometry type. The
 * per-target anchors/exclusions live in {@link moveSnapQuery}, shared with
 * `MoveOverlay` so the store and the indicator snap identically.
 */
import {
  translateEdgeShared,
  translateVertexShared,
  translateGroup,
  moveWallNode,
  resolveSnap,
  transformSelection,
  cloneAndTransform,
  activeSnapCandidates,
  emptySelectionRefs,
  stairAnchorPoint,
  structuralMovedBy,
  beamsWithEndMoved,
  isBeam,
  roomMovedBy,
  roofMovedBy,
  railingMovedBy,
  stairLocalPoint,
  shiftTagsOf,
  tagTargetPoint,
  isEmptySelection,
  editCrossesItself,
  DEFAULT_PLACEMENT,
  type SceneModel,
  type SnapEdge,
  type SnapVisibility,
  type AlignSnap,
  type SelectionRefs,
  type PastedRefs,
  type Id,
  keepHostedInPlace,
} from '@core/index';
import { snapVisibilityOf } from '../snapVisibility';
import type { AppState, MoveState } from '../store';
import type { StoreSlice } from './types';
import { plantVaryOf } from './planting';
import { commitPlantingAreaVertex, plantingAreaRestEdges, plantingAreaRing } from './plantingAreas';
import { planTransformRefused } from './tiles';
import { selectedFromPasted } from './clearTransient';
import { openingMovePlacement } from './openings';
import { cloneData } from '@core/cloneData';
import { SELF_CROSSING_NOTICE } from './draw';
import { commitReferenceMove, referenceMoveSnap } from './underlayEdit';
import { commitFreeformEdgeMove, freeformEdgeMoveEnd, lockFreeformEdgeMove } from './freeformEdge';

type Vec2 = [number, number];

/**
 * The snapping inputs for a running move, shared by the store (which applies the
 * correction) and the overlay (which marks the lock-on) so both snap identically.
 * Every target snaps against the one comprehensive {@link activeSnapCandidates}
 * set — any edge/vertex of any element type, in any frame, that the plan draws
 * (`vis`) — so the difference
 * between targets is only *which* point(s) move and what to exclude:
 *  - group / selection / stair / opening: the single grab point (the picked
 *    base). Nothing is excluded: the element where it stood before the move
 *    is a ghost to snap to (a corner of the slab back onto another of its own
 *    corners, a stair onto its own old tread line), like everything else.
 *  - edge / vertex / wallVertex / contourVertex: the dragged anchor(s); each
 *    anchor's own position is excluded so it never snaps onto itself.
 */
export interface MoveSnapQuery {
  candidates: SnapEdge[];
  anchors: Vec2[];
  selfExclude: Vec2[];
}

export const moveSnapQuery = (
  model: SceneModel,
  move: MoveState,
  activeGroupId: Id | null,
  vis?: SnapVisibility,
): MoveSnapQuery => {
  const empty: MoveSnapQuery = { candidates: [], anchors: [], selfExclude: [] };
  const { target, base } = move;

  // An edge of a free form moves in the 3D view, with its own snap points (slices/freeformEdge.ts).
  if (target.kind === 'freeformEdge') return empty;

  if (target.kind === 'group') {
    // Whole-group move runs at top level (world frame). The group where it
    // stands is a snap target too (its ghost).
    if (!base) return empty;
    return { candidates: activeSnapCandidates(model, null, undefined, vis), anchors: [base], selfExclude: [] };
  }

  if (target.kind === 'selection') {
    if (!base) return empty;
    return { candidates: activeSnapCandidates(model, activeGroupId, undefined, vis), anchors: [base], selfExclude: [] };
  }

  if (target.kind === 'sectionLine') {
    // Rigid marker slide: both endpoints are the snap anchors (drop an end
    // exactly on a wall corner); their own positions are excluded so the
    // marker never snaps onto where it already is.
    const line = model.sectionLines[target.id];
    const anchors: Vec2[] = line ? [[line.a[0], line.a[1]], [line.b[0], line.b[1]]] : [];
    return { candidates: activeSnapCandidates(model, activeGroupId, undefined, vis), anchors, selfExclude: anchors };
  }

  if (
    target.kind === 'stair' ||
    target.kind === 'structural' ||
    target.kind === 'room' ||
    target.kind === 'roof' ||
    target.kind === 'railing' ||
    target.kind === 'reference'
  ) {
    // A picked base point, as a slab's Move takes; the stair / member where it stands is a ghost to snap to.
    if (!base) return empty;
    return { candidates: activeSnapCandidates(model, activeGroupId, undefined, vis), anchors: [base], selfExclude: [] };
  }

  if (target.kind === 'opening') {
    if (!base) return empty;
    return { candidates: activeSnapCandidates(model, activeGroupId, undefined, vis), anchors: [base], selfExclude: [] };
  }

  if (target.kind === 'stairAnchor') {
    // The anchor moves over a stair that stays put: the stair's own nodes are
    // the likeliest places for it, with everything else.
    const st = model.stairs?.[target.id];
    const anchors: Vec2[] = st ? [stairAnchorPoint(st)] : [];
    return { candidates: activeSnapCandidates(model, activeGroupId, undefined, vis), anchors, selfExclude: anchors };
  }

  if (target.kind === 'contourVertex') {
    const p = model.terrains[target.terrainId]?.contours[target.contourId]?.points[target.index];
    const anchors: Vec2[] = p ? [[p[0], p[1]]] : [];
    return { candidates: activeSnapCandidates(model, activeGroupId, undefined, vis), anchors, selfExclude: anchors };
  }

  if (target.kind === 'boundaryVertex') {
    const p = model.terrains[target.terrainId]?.boundary[target.index];
    const anchors: Vec2[] = p ? [[p[0], p[1]]] : [];
    return { candidates: activeSnapCandidates(model, activeGroupId, undefined, vis), anchors, selfExclude: anchors };
  }

  if (target.kind === 'planRegionVertex') {
    const own = model.planRegions?.[target.id];
    const p = own?.outline[target.index];
    const anchors: Vec2[] = p ? [[p[0], p[1]]] : [];
    // Region outlines are not general snap geometry, but a region node lands on
    // them: the other regions of its storey and its own edges that do not move.
    const outlines: SnapEdge[] = [];
    for (const r of Object.values(model.planRegions ?? {})) {
      if (!own || r.levelId !== own.levelId) continue;
      const n = r.outline.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        if (r.id === target.id && (i === target.index || j === target.index)) continue;
        outlines.push({ start: [r.outline[i][0], r.outline[i][1]], end: [r.outline[j][0], r.outline[j][1]] });
      }
    }
    return { candidates: [...activeSnapCandidates(model, activeGroupId, undefined, vis), ...outlines], anchors, selfExclude: anchors };
  }

  if (target.kind === 'plantingAreaVertex') {
    const p = plantingAreaRing(model, target.id, target.ring)[target.index];
    const anchors: Vec2[] = p ? [[p[0], p[1]]] : [];
    const rest = plantingAreaRestEdges(model, target.id, target.ring ?? 0, target.index);
    const others = activeSnapCandidates(model, activeGroupId, { ...emptySelectionRefs(), plantingAreaIds: [target.id] }, vis);
    return { candidates: [...others, ...rest], anchors, selfExclude: anchors };
  }

  if (target.kind === 'referenceVertex' || target.kind === 'referenceEdge') {
    // An underlay's boundary is not general snap geometry, but its own edges that
    // stay put are targets, as a plan region's are (and a corner's former place).
    const { anchors, extra, selfExclude } = referenceMoveSnap(model, target);
    return { candidates: [...activeSnapCandidates(model, activeGroupId, undefined, vis), ...extra], anchors, selfExclude };
  }

  if (target.kind === 'wallVertex') {
    const orig = model.walls[target.wallId]?.baseline[target.index];
    const anchors: Vec2[] = orig ? [[orig[0], orig[1]]] : [];
    return { candidates: activeSnapCandidates(model, activeGroupId, undefined, vis), anchors, selfExclude: anchors };
  }

  if (target.kind === 'beamEnd') {
    const x = model.structuralMembers?.[target.id];
    const anchors: Vec2[] = isBeam(x) ? [[x[target.end][0], x[target.end][1]]] : [];
    return { candidates: activeSnapCandidates(model, activeGroupId, undefined, vis), anchors, selfExclude: anchors };
  }

  // edge / vertex: snap the dragged endpoint(s), excluding their own positions.
  const anchors: Vec2[] =
    target.kind === 'vertex'
      ? [target.point]
      : (() => {
          const e = model.edges[target.edgeId];
          return e ? [[e.start[0], e.start[1]], [e.end[0], e.end[1]]] : [];
        })();
  return { candidates: activeSnapCandidates(model, activeGroupId, undefined, vis), anchors, selfExclude: anchors };
};

/** The chosen snap for a running move: the (dx, dy) correction + the snap lock
 * (point/kind/guides) for the shared marker. */
export interface MoveSnapResult {
  cx: number;
  cy: number;
  snap: AlignSnap;
}

/**
 * The snap for a running move: each anchor (shifted by the live delta) is resolved
 * through the shared `resolveSnap` as a plain **mouse-proximity** snap — it lands
 * on a vertex/edge within `tolerance` of where the anchor sits, with no
 * off-to-the-side alignment inference (axis locking, below, replaces that). The
 * gentlest snap across all anchors wins. Returns the correction + the lock (for the
 * marker), or null. Shared by the store (applies it) and the overlay (renders it).
 */
export const moveSnapResult = (
  q: MoveSnapQuery,
  dx: number,
  dy: number,
  tolerance: number,
): MoveSnapResult | null => {
  if (tolerance <= 0) return null;
  let best: (MoveSnapResult & { d: number }) | null = null;
  for (const a of q.anchors) {
    const moved: Vec2 = [a[0] + dx, a[1] + dy];
    const hit = resolveSnap(q.candidates, moved, tolerance, { exclude: q.selfExclude });
    if (!hit) continue;
    const cx = hit.point[0] - moved[0];
    const cy = hit.point[1] - moved[1];
    const d = Math.hypot(cx, cy);
    if (!best || d < best.d) best = { cx, cy, snap: { point: hit.point, kind: hit.kind, guides: hit.guides }, d };
  }
  return best ? { cx: best.cx, cy: best.cy, snap: best.snap } : null;
};

type MoveSlice = Pick<
  AppState,
  | 'move'
  | 'startMove'
  | 'startMoveVertex'
  | 'startSelectionMove'
  | 'startMoveStair'
  | 'startMoveStructural'
  | 'startMoveBeamEnd'
  | 'startMoveRoom'
  | 'startMoveReference'
  | 'startMoveRoof'
  | 'startMoveRailing'
  | 'startMoveStairAnchor'
  | 'startMoveOpening'
  | 'setMoveBase'
  | 'moveCursor'
  | 'setMoveDelta'
  | 'toggleMoveAxisLock'
  | 'commitMove'
  | 'cancelMove'
>;

export const createMoveSlice: StoreSlice<MoveSlice> = (set, get, commit) => ({
  move: null,

  startMove: (edgeId) =>
    planTransformRefused(get()) ||
    set({
      move: { target: { kind: 'edge', edgeId }, base: null, dx: 0, dy: 0, keyboard: false },
    }),

  startMoveVertex: (point) =>
    planTransformRefused(get()) ||
    set({
      // The vertex is its own base point: it follows the cursor and snaps there.
      move: { target: { kind: 'vertex', point }, base: [point[0], point[1]], dx: 0, dy: 0, keyboard: false },
    }),

  startMoveStair: (id) => {
    if (planTransformRefused(get())) return;
    if (!get().model.stairs?.[id]) return;
    // As every element's Move: pick a base point, then the destination.
    set({ move: { target: { kind: 'stair', id }, base: null, dx: 0, dy: 0, keyboard: false }, rotate: null, mirror: null });
  },

  startMoveStructural: (id) => {
    if (planTransformRefused(get())) return;
    if (!get().model.structuralMembers?.[id]) return;
    set({ move: { target: { kind: 'structural', id }, base: null, dx: 0, dy: 0, keyboard: false }, rotate: null, mirror: null });
  },

  startMoveBeamEnd: (id, end) => {
    if (planTransformRefused(get())) return;
    const x = get().model.structuralMembers?.[id];
    if (!isBeam(x)) return;
    // The end is its own base point, as a wall node is: it follows the cursor and snaps there.
    set({
      move: { target: { kind: 'beamEnd', id, end }, base: [x[end][0], x[end][1]], dx: 0, dy: 0, keyboard: false },
      rotate: null,
      mirror: null,
      split: null,
      pushpull: null,
      draw: null,
      linkSourceId: null,
    });
  },

  startMoveRoom: (id) => {
    if (planTransformRefused(get())) return;
    if (!get().model.rooms?.[id]) return;
    set({ move: { target: { kind: 'room', id }, base: null, dx: 0, dy: 0, keyboard: false }, rotate: null, mirror: null });
  },

  startMoveReference: (id) => {
    if (planTransformRefused(get())) return;
    if (!get().model.references[id]) return;
    set({
      move: { target: { kind: 'reference', id }, base: null, dx: 0, dy: 0, keyboard: false },
      rotate: null,
      mirror: null,
      // One pointer command at a time: stand down the underlay's own commands.
      crop: null,
      setOrigin: null,
      rotateRef: null,
    });
  },

  startMoveRoof: (id) => {
    if (planTransformRefused(get())) return;
    if (!get().model.roofs?.[id]) return;
    set({ move: { target: { kind: 'roof', id }, base: null, dx: 0, dy: 0, keyboard: false }, rotate: null, mirror: null, roofGablePick: null });
  },

  startMoveRailing: (id) => {
    if (planTransformRefused(get())) return;
    const r = get().model.railings?.[id];
    if (!r) return;
    if (r.host) {
      get().setNotice(`This railing follows its ${r.host.kind}: move the ${r.host.kind} instead.`);
      return;
    }
    set({ move: { target: { kind: 'railing', id }, base: null, dx: 0, dy: 0, keyboard: false }, rotate: null, mirror: null });
  },

  startMoveOpening: (id) => {
    if (planTransformRefused(get())) return;
    if (!get().model.openings?.[id]) return;
    set({ move: { target: { kind: 'opening', id }, base: null, dx: 0, dy: 0, keyboard: false }, rotate: null, mirror: null });
  },

  startMoveStairAnchor: (id) => {
    if (planTransformRefused(get())) return;
    const st = get().model.stairs?.[id];
    if (!st) return;
    set({ move: { target: { kind: 'stairAnchor', id }, base: stairAnchorPoint(st), dx: 0, dy: 0, keyboard: false }, rotate: null, mirror: null });
  },

  startSelectionMove: (refs?: SelectionRefs, copy = false, multi = false) => {
    if (planTransformRefused(get())) return;
    const r = refs ?? get().currentSelectionRefs();
    if (isEmptySelection(r)) return;
    const p = get().palette;
    set({
      move: {
        target: { kind: 'selection', refs: r },
        base: null,
        dx: 0,
        dy: 0,
        keyboard: false,
        copy: copy || multi, // "+ Multi" is a repeated "+ Copy"
        multi,
        multiCount: 0,
      },
      rotate: null,
      mirror: null,
      // A roof's edge pick stands down, as the roof's own Move did.
      roofGablePick: null,
      // Switch to the unified selection palette (keep its position) so the shared
      // Move HUD takes over regardless of which palette launched the command.
      palette: p ? { target: { kind: 'selection' }, x: p.x, y: p.y } : null,
    });
  },

  setMoveBase: (point) => {
    const { move } = get();
    // An edge of a free form takes its base point in the 3D view (`setMoveBase3d`).
    if (!move || move.target.kind === 'freeformEdge') return;
    set({ move: { ...move, base: point, dx: 0, dy: 0 } });
  },

  moveCursor: (point, constrain = false, snapWorld = 0, refCandidates = [], vis) => {
    const { move, model, activeGroupId } = get();
    // A 3D target: `moveCursor3d` drives it.
    if (!move || !move.base || move.keyboard || move.target.kind === 'freeformEdge') return;
    const base = move.base;
    let dx = point[0] - base[0];
    let dy = point[1] - base[1];
    const lock = move.axisLock ?? null;
    let snap: MoveState['snap'] = null;

    if (lock) {
      // Persistent arrow-key axis lock: motion is held to the locked axis. Snapping
      // still runs, but as **mouse-proximity projection** — the cursor snaps to the
      // nearest vertex/edge around the *pointer* (not the on-axis landing point),
      // then only the locked-axis component is kept. So pointing near any reference
      // aligns the locked coordinate with it, focused where the mouse is (this is
      // what the old off-to-the-side projection did, minus the far-off matches).
      if (lock === 'x') dy = 0;
      else dx = 0;
      if (snapWorld > 0) {
        const q = moveSnapQuery(model, move, activeGroupId, vis ?? snapVisibilityOf(get()));
        const candidates = refCandidates.length ? [...q.candidates, ...refCandidates] : q.candidates;
        const hit = resolveSnap(candidates, point, snapWorld, { exclude: q.selfExclude });
        if (hit) {
          // Align the locked coordinate to the snapped reference; draw a guide from
          // it perpendicular to the locked axis so the alignment reads on the plan.
          if (lock === 'x') {
            dx = hit.point[0] - base[0];
            snap = { point: hit.point, kind: hit.kind, guides: [{ from: hit.point, to: [hit.point[0], base[1]] }] };
          } else {
            dy = hit.point[1] - base[1];
            snap = { point: hit.point, kind: hit.kind, guides: [{ from: hit.point, to: [base[0], hit.point[1]] }] };
          }
        }
      }
    } else {
      // Shift constrains motion to the closest axis (zero the smaller component).
      if (constrain) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      // Snap the moving anchor(s) onto nearby geometry (plain mouse-proximity snap —
      // a vertex/edge within `snapWorld` of where the anchor lands; no off-to-the-side
      // alignment inference). Candidates are the comprehensive model set (any
      // edge/vertex of any element type, any frame — see `moveSnapQuery`) plus any
      // reference candidates the overlay gathered (trace + DXF, around the cursor).
      if (snapWorld > 0) {
        const q = moveSnapQuery(model, move, activeGroupId, vis ?? snapVisibilityOf(get()));
        const query = refCandidates.length ? { ...q, candidates: [...q.candidates, ...refCandidates] } : q;
        const best = moveSnapResult(query, dx, dy, snapWorld);
        if (best) {
          dx += best.cx;
          dy += best.cy;
          snap = best.snap;
        }
      }
    }

    set({ move: { ...move, dx, dy, snap } });
  },

  setMoveDelta: (axis, value) => {
    const { move } = get();
    // An edge of a free form takes one typed distance (`setMoveDistance3d`).
    if (!move || move.target.kind === 'freeformEdge') return;
    // A distance typed across the locked axis frees the lock: the number wins.
    const axisLock = move.axisLock && move.axisLock !== axis && value !== 0 ? null : move.axisLock;
    set({
      move: { ...move, axisLock, keyboard: true, snap: null, [axis === 'x' ? 'dx' : 'dy']: value, [axis === 'x' ? 'typedX' : 'typedY']: true },
    });
  },

  toggleMoveAxisLock: (axis) => {
    const { move } = get();
    if (!move) return;
    // Tapping the already-locked axis frees it; a different axis switches the lock.
    const next = move.axisLock === axis ? null : axis;
    if (move.target.kind === 'freeformEdge') {
      set({ move: lockFreeformEdgeMove(get().model.freeforms?.[move.target.id], move, axis) });
      return;
    }
    // In the plan a distance typed along the locked axis stays, and the other
    // axis goes to zero at once, so Enter right after the arrow is on the axis.
    const typedX = !!move.typedX && next !== 'y';
    const typedY = !!move.typedY && next !== 'x';
    set({
      move: {
        ...move,
        axisLock: next,
        keyboard: typedX || typedY,
        typedX,
        typedY,
        snap: null,
        dx: next === 'y' ? 0 : move.dx,
        dy: next === 'x' ? 0 : move.dy,
      },
    });
  },

  commitMove: (opts) => {
    const { move } = get();
    if (move?.target.kind === 'freeformEdge') {
      // A 3D move (it may be all Z): its own commit, which keeps the edge's palette.
      commitFreeformEdgeMove(get, set, commit);
      return;
    }
    if (!move || !move.base) return;
    const { target, dx, dy } = move;
    const detach = opts?.detach ?? move.detach ?? false;

    // "+ Multi": stamp a clone at the live delta from the fixed base (the copy
    // lands where the cursor is) and stay armed for more. Not cumulative — the base
    // never moves, so each click/Enter drops a copy at the current cursor position;
    // Esc (cancelMove) finishes. Each stamp is its own undo step.
    if (move.multi && target.kind === 'selection') {
      if (dx !== 0 || dy !== 0) {
        commit((m) => {
          cloneAndTransform(m, target.refs, { kind: 'translate', dx, dy }, get().activeLevelId, get().activeGroupId, plantVaryOf(get()));
          return m;
        });
        // A typed distance ends with its copy: the cursor places the next one.
        set({ move: { ...move, keyboard: false, typedX: false, typedY: false, snap: null, multiCount: (move.multiCount ?? 0) + 1 } });
      }
      return;
    }

    // A "+ Copy" selection move drops a moved duplicate and selects it (below); it
    // also arms the post-copy array (SketchUp *n / /n) with the exact offset used.
    let selectClone: Partial<AppState> | null = null;
    let armArray: AppState['copyArray'] = null;
    if (dx !== 0 || dy !== 0) {
      if (target.kind === 'edge') {
        commit((m) => translateEdgeShared(m, target.edgeId, dx, dy));
      } else if (target.kind === 'vertex') {
        commit((m) => translateVertexShared(m, target.point, dx, dy));
      } else if (target.kind === 'contourVertex') {
        // Reposition a single contour vertex in plan (keeps its elevation).
        commit((m) => {
          const p = m.terrains[target.terrainId]?.contours[target.contourId]?.points[target.index];
          if (p) {
            p[0] += dx;
            p[1] += dy;
          }
          return m;
        });
      } else if (target.kind === 'boundaryVertex') {
        // Reposition a boundary vertex in plan (keeps its elevation); the mesh
        // re-triangulates from the new outline on render. An outline that would
        // cross itself is refused, as the draw tool refuses it.
        const ring = (get().model.terrains[target.terrainId]?.boundary ?? []).map((p): Vec2 => [p[0], p[1]]);
        if (editCrossesItself(ring, ring.map((p, i): Vec2 => (i === target.index ? [p[0] + dx, p[1] + dy] : p)))) {
          get().setNotice(SELF_CROSSING_NOTICE);
          return; // still armed: pick another destination
        }
        commit((m) => {
          const p = m.terrains[target.terrainId]?.boundary[target.index];
          if (p) {
            p[0] += dx;
            p[1] += dy;
          }
          return m;
        });
      } else if (target.kind === 'planRegionVertex') {
        const p = get().model.planRegions?.[target.id]?.outline[target.index];
        if (p) {
          const before = get().model;
          get().movePlanRegionVertex(target.id, target.index, [p[0] + dx, p[1] + dy]);
          if (get().model === before) return; // refused: still armed, pick another destination
        }
      } else if (target.kind === 'plantingAreaVertex') {
        if (!commitPlantingAreaVertex(get(), target.id, target.ring ?? 0, target.index, dx, dy)) {
          get().setNotice(SELF_CROSSING_NOTICE);
          return; // still armed: pick another destination
        }
      } else if (target.kind === 'referenceVertex' || target.kind === 'referenceEdge') {
        // One crop edit in the underlay's own frame (its frame becomes the crop on the first edit).
        if (!commitReferenceMove(get, target, dx, dy)) return; // refused: still armed, pick another destination
      } else if (target.kind === 'wallVertex') {
        // Move the wall node: every wall end on it (within 1 mm) of the walls
        // in scope (`wallIds`, the selection at pick time; absent = all) moves
        // too, so joined walls stay joined; Alt detaches this wall's end. The
        // bodies re-derive on render.
        commit((m) => {
          moveWallNode(m, target.wallId, target.index, dx, dy, detach, target.wallIds);
          return m;
        });
      } else if (target.kind === 'stair') {
        commit((m) => {
          const st = m.stairs?.[target.id];
          if (st) st.position = [st.position[0] + dx, st.position[1] + dy];
          shiftTagsOf(m, target, dx, dy);
          return m;
        }, 'stair.move');
      } else if (target.kind === 'structural') {
        commit((m) => {
          const x = m.structuralMembers?.[target.id];
          if (x) m.structuralMembers![target.id] = structuralMovedBy(x, [dx, dy]);
          shiftTagsOf(m, target, dx, dy);
          return m;
        }, 'structural.move');
      } else if (target.kind === 'beamEnd') {
        const moved = beamsWithEndMoved(get().model, target.id, target.end, dx, dy, detach);
        if (!moved) {
          get().setNotice('A beam needs two different ends.');
          return; // still armed: pick another destination
        }
        commit((m) => {
          for (const x of moved) {
            const t = { kind: 'structural' as const, id: x.id };
            const from = tagTargetPoint(m, t);
            m.structuralMembers![x.id] = cloneData(x);
            const to = tagTargetPoint(m, t);
            if (from && to) shiftTagsOf(m, t, to[0] - from[0], to[1] - from[1]);
          }
          return m;
        }, 'beam.end');
      } else if (target.kind === 'room') {
        commit((m) => {
          const r = m.rooms?.[target.id];
          if (r) m.rooms![target.id] = roomMovedBy(r, dx, dy);
          shiftTagsOf(m, target, dx, dy);
          return m;
        }, 'room.move');
      } else if (target.kind === 'reference') {
        // One undoable placement edit; scale, rotation and crop ride along.
        const p = get().model.references[target.id]?.placement ?? DEFAULT_PLACEMENT;
        get().setReferencePlacement(target.id, { x: p.x + dx, y: p.y + dy });
      } else if (target.kind === 'roof') {
        commit((m) => {
          const r = m.roofs?.[target.id];
          if (r) m.roofs![target.id] = roofMovedBy(r, [dx, dy]);
          shiftTagsOf(m, target, dx, dy);
          return m;
        }, 'roof.move');
      } else if (target.kind === 'railing') {
        commit((m) => {
          const r = m.railings?.[target.id];
          if (r) m.railings![target.id] = railingMovedBy(r, [dx, dy]);
          return m;
        }, 'railing.move');
      } else if (target.kind === 'opening') {
        // A door / window stays in a wall: over another wall it goes there,
        // else it slides along its own run by the move's part along it. A
        // free one (v118) moves by the delta and stays free.
        const placed = openingMovePlacement(get(), target.id, dx, dy);
        if (!placed) return;
        if (placed.reason !== null) {
          get().setNotice(`No room for the ${placed.opening.kind} there: ${placed.reason}.`);
          return; // still armed: pick another destination
        }
        commit((m) => {
          const o = m.openings?.[target.id];
          const from = tagTargetPoint(m, target);
          if (o) m.openings![target.id] = cloneData(placed.opening);
          const to = tagTargetPoint(m, target);
          if (from && to) shiftTagsOf(m, target, to[0] - from[0], to[1] - from[1]);
          return m;
        }, 'opening.move');
      } else if (target.kind === 'stairAnchor') {
        commit((m) => {
          const st = m.stairs?.[target.id];
          if (!st) return m;
          const a = stairAnchorPoint(st);
          // To the micron: the turn into the stair's frame leaves float dust on an exact snap.
          const raw = stairLocalPoint(st, [a[0] + dx, a[1] + dy]);
          const local: Vec2 = [Math.round(raw[0] * 1000) / 1000, Math.round(raw[1] * 1000) / 1000];
          // Back on the middle of the first riser is the default: stored as absent.
          if (Math.hypot(local[0], local[1]) < 1e-6) delete st.anchor;
          else st.anchor = local;
          return m;
        }, 'stair.anchor');
      } else if (target.kind === 'sectionLine') {
        // Rigid marker slide: both endpoints shift; the section view re-cuts
        // from the new plane on the next render, its annotations stay in place.
        commit((m) => {
          const line = m.sectionLines[target.id];
          if (line) {
            const before = { ...line };
            line.a = [line.a[0] + dx, line.a[1] + dy];
            line.b = [line.b[0] + dx, line.b[1] + dy];
            keepHostedInPlace(m, line.id, before, line);
          }
          return m;
        });
      } else if (target.kind === 'group') {
        // Whole-group move: a single O(1) transform edit; member geometry and
        // its internal links are untouched (no per-edge propagation needed).
        commit((m) => translateGroup(m, target.groupId, dx, dy));
      } else if (move.copy) {
        // "+ Copy": clone the selection in place, then move the clone (originals stay).
        let pasted!: PastedRefs;
        commit((m) => {
          pasted = cloneAndTransform(m, target.refs, { kind: 'translate', dx, dy }, get().activeLevelId, get().activeGroupId, plantVaryOf(get()));
          return m;
        });
        selectClone = selectedFromPasted(pasted);
        armArray = { kind: 'move', refs: target.refs, copyIds: pasted, op: { kind: 'translate', dx, dy }, input: null };
      } else {
        // Whole-selection move: slide every member rigidly as one body.
        commit((m) => transformSelection(m, target.refs, { kind: 'translate', dx, dy }));
      }
    } else if (move.copy && target.kind === 'selection') {
      // Zero-delta "+ Copy" is a legitimate duplicate-in-place (dev-note bug: a
      // 0,0 move-copy silently produced nothing). Clone without moving and select
      // the clone; the array is NOT armed (offset-0 stamps would just stack).
      let pasted!: PastedRefs;
      commit((m) => {
        pasted = cloneAndTransform(m, target.refs, { kind: 'translate', dx: 0, dy: 0 }, get().activeLevelId, get().activeGroupId, plantVaryOf(get()));
        return m;
      });
      selectClone = selectedFromPasted(pasted);
    }
    set({ move: null, palette: null, selectedVertex: null, ...(selectClone ?? {}), copyArray: armArray });
  },

  cancelMove: () => {
    const s = get();
    set(s.move?.target.kind === 'freeformEdge' ? freeformEdgeMoveEnd(s) : { move: null });
  },
});
