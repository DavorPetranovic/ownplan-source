/**
 * Add vertex (split edge) and Divide (P0-T4). The new vertex is constrained to
 * the edge: its position is a `distance` from `fromEnd`, cursor-driven until a
 * distance is typed. The canvas shows two boxes on the edge, the distance to
 * its start and the distance to its end; typing in either sets the point from
 * that end, Tab moves between them, Enter commits and Escape cancels (the app
 * key handler routes the keys, so they work with no palette open). Divide
 * shows one box, the number of equal parts.
 * `commitSplit` cascades the cut across every link (`splitEdgeCascade`,
 * `divideEdgeCascade`); on an edge of an underlay's boundary it adds corners
 * to the crop. On an edge of the free form in edit it runs in the 3D view
 * (slices/freeformSplit.ts, `commitFreeformSplit`). The dormant `reassign` flow is kept here too (splits now
 * cascade automatically).
 * The state types live here (not in store.ts); a later target kind adds a case
 * to `SplitTarget`, to `splitTargetEdge` and to `commitSplit`.
 */
import { cloneData } from '@core/cloneData';
import {
  projectPointToEdge,
  pointAlongEdge,
  splitEdgeCascade,
  divideEdgeCascade,
  edgePathLength,
  edgeDividePoints,
  splitPointInside,
  divideCountValid,
  dividePartsFit,
  filletProfileVertex,
  resolveSnap,
  activeSnapCandidates,
  emptySelectionRefs,
  makeId,
  type AlignSnap,
  type Edge,
  type Id,
  type SceneModel,
  type SnapEdge,
  type SnapVisibility,
} from '@core/index';
import { snapVisibilityOf } from '../snapVisibility';
import type { ReassignState } from '../store';
import type { StoreSlice } from './types';
import { planTransformRefused } from './tiles';
import { commitReferenceDivide, commitReferenceSplit, referenceEdgeWorld } from './underlayEdit';
import { commitFreeformSplit, freeformSplitEnds } from './freeformSplit';
import { vec3 } from '@core/freeform';
import {
  newSplit,
  DIVIDE_COUNT_NOTICE,
  DIVIDE_SHORT_NOTICE,
  SPLIT_INSIDE_NOTICE,
  type SplitBox,
  type SplitEnd,
  type SplitState,
  type SplitTarget,
} from './splitState';

export * from './splitState';

/**
 * The edge a split runs along: a model edge (active frame), or an underlay
 * boundary edge as a straight world edge. Undefined when it is gone.
 */
export const splitTargetEdge = (model: SceneModel, t: SplitTarget): Edge | undefined => {
  if (t.kind === 'edge') return model.edges[t.edgeId];
  // A free form edge runs in 3D (slices/freeformSplit.ts): the plan draws nothing of it.
  if (t.kind === 'freeformEdge') return undefined;
  const e = referenceEdgeWorld(model, t.id, t.ring, t.edge);
  return e ? { id: '', start: e.a, end: e.b } : undefined;
};

/** The length (mm) of the edge a split runs along, 0 when it is gone. */
const splitTargetLength = (model: SceneModel, t: SplitTarget): number => {
  if (t.kind === 'freeformEdge') {
    const ends = freeformSplitEnds(model.freeforms?.[t.id], t.a, t.b);
    return ends ? vec3.distance(ends[0], ends[1]) : 0;
  }
  const edge = splitTargetEdge(model, t);
  return edge ? edgePathLength(edge) : 0;
};

export interface SplitSlice {
  split: SplitState | null;
  reassign: ReassignState | null;
  /** Arm Add vertex on a model edge. */
  startSplit: (edgeId: Id) => void;
  /** Arm Divide on a model edge or an underlay boundary edge (2 parts to begin with). */
  startDivide: (target: SplitTarget) => void;
  splitCursor: (point: [number, number], snapWorld?: number, refCandidates?: SnapEdge[], vis?: SnapVisibility) => void;
  /** Type a distance into the box of the current reference end. */
  setSplitDistance: (value: number) => void;
  /** Type into the box of `end`: the point sits `value` mm from that end. Null (an emptied box) hands the point back to the cursor. */
  setSplitBox: (end: SplitEnd, value: number | null) => void;
  /** Tab: focus the next box (start, then end, then start; Divide has one). Shift+Tab goes back. */
  cycleSplitFocus: (dir?: 1 | -1) => void;
  /** A box gained (`on`) or lost focus. Losing it clears the focus only while the store still names that box. */
  focusSplitBox: (box: SplitBox, on?: boolean) => void;
  /** Divide: the typed number of parts (NaN while the box holds no number). */
  setDivideParts: (parts: number) => void;
  setSplitFromEnd: (fromEnd: SplitEnd) => void;
  beginSplitKeyboard: () => void;
  commitSplit: () => void;
  cancelSplit: () => void;
  reassignTo: (halfId: Id) => void; // assign current task's role to a half
  skipReassign: () => void; // keep the current assignment, advance
  cancelReassign: () => void; // finish reassignment early
  /** Round the straight profile corner at `point` with a tangent arc of `radius` (mm). */
  filletVertex: (point: [number, number], radius: number) => void;
  /** Fixed or parameter for a live fillet's radius (v52). */
  assignFilletParameter: (filletId: Id, parameterId: Id | null) => void;
}

/** Human-facing reason a fillet was rejected (shown via the transient notice). */
const FILLET_MESSAGE: Record<string, string> = {
  'not-found': 'Select a profile corner to fillet.',
  'straight-required': 'That corner already has a curved edge.',
  'radius-too-large': 'Radius too large for that corner — try a smaller one.',
  'not-corner': 'That corner is straight through — nothing to round.',
  degenerate: 'Enter a radius greater than zero.',
};

export const createSplitSlice: StoreSlice<SplitSlice> = (set, get, commit) => ({
  split: null,
  reassign: null,

  startSplit: (edgeId) =>
    planTransformRefused(get()) ||
    set({
      split: newSplit({ kind: 'edge', edgeId }),
      move: null,
      draw: null,
      linkSourceId: null,
    }),

  startDivide: (target) => {
    if (target.kind === 'edge') {
      if (!get().model.edges[target.edgeId]) return;
      get().startSplit(target.edgeId);
    } else if (target.kind === 'freeformEdge') get().startSplitFreeformEdge(target.id, target.a, target.b);
    else get().startSplitReferenceEdge(target.id, target.ring, target.edge);
    const { split } = get();
    if (split) set({ split: { ...split, parts: 2 } });
  },

  splitCursor: (point, snapWorld = 0, refCandidates = [], vis) => {
    const { split, model, activeGroupId } = get();
    if (!split || split.keyboard || split.parts !== undefined) return;
    const edge = splitTargetEdge(model, split.target);
    if (!edge) return;
    const proj = projectPointToEdge(edge, point);
    let fromStart = proj.distanceFromStart;
    let snap: AlignSnap | null = null;
    // Snap the **cursor** to nearby geometry exactly like the measure tool (so the
    // glyph lands on the hovered vertex/edge/reference under the mouse), then project
    // that snapped point onto the target edge for the constrained new-vertex position.
    // A guide connects the hovered geometry to where the vertex lands on the edge.
    // The edge's own loop is excluded so it can't snap to its own ends.
    if (snapWorld > 0) {
      const exclude = { ...emptySelectionRefs(), edgeIds: split.target.kind === 'edge' ? [split.target.edgeId] : [] };
      const candidates = activeSnapCandidates(model, activeGroupId, exclude, vis ?? snapVisibilityOf(get()));
      const hit = resolveSnap([...candidates, ...refCandidates], point, snapWorld);
      if (hit) {
        const onEdge = projectPointToEdge(edge, hit.point);
        fromStart = onEdge.distanceFromStart;
        // Draw a guide to the edge only when the hovered geometry is off the edge.
        const off = Math.hypot(hit.point[0] - onEdge.point[0], hit.point[1] - onEdge.point[1]) > 1e-3;
        snap = {
          point: hit.point,
          kind: hit.kind,
          guides: off ? [{ from: hit.point, to: onEdge.point }] : [],
        };
      }
    }
    // Keep the stored distance measured from the chosen reference end.
    const distance = split.fromEnd === 'start' ? fromStart : proj.length - fromStart;
    set({ split: { ...split, distance, snap } });
  },

  setSplitDistance: (value) => {
    const { split } = get();
    if (!split) return;
    set({ split: { ...split, distance: value, keyboard: true, snap: null } });
  },

  setSplitBox: (end, value) => {
    const { split } = get();
    if (!split || split.parts !== undefined) return;
    if (value === null) {
      set({ split: { ...split, keyboard: false } });
      return;
    }
    set({ split: { ...split, fromEnd: end, distance: value, keyboard: true, snap: null } });
  },

  cycleSplitFocus: (dir = 1) => {
    const { split } = get();
    if (!split) return;
    let focus: SplitBox;
    if (split.parts !== undefined) focus = 'parts';
    else if (split.focus === null || split.focus === 'parts') focus = dir === 1 ? 'start' : 'end';
    else focus = split.focus === 'start' ? 'end' : 'start';
    set({ split: { ...split, focus, keyboard: true, snap: null } });
  },

  focusSplitBox: (box, on = true) => {
    const { split } = get();
    if (!split) return;
    if (on) {
      if (split.focus !== box || !split.keyboard) set({ split: { ...split, focus: box, keyboard: true, snap: null } });
    } else if (split.focus === box) set({ split: { ...split, focus: null } });
  },

  setDivideParts: (parts) => {
    const { split } = get();
    if (!split || split.parts === undefined) return;
    set({ split: { ...split, parts, keyboard: true } });
  },

  setSplitFromEnd: (fromEnd) => {
    const { split, model } = get();
    if (!split || split.fromEnd === fromEnd) return;
    // Switch the reference end but keep the new point in the same place.
    const length = splitTargetLength(model, split.target);
    set({ split: { ...split, fromEnd, distance: Math.max(0, length - split.distance) } });
  },

  beginSplitKeyboard: () => {
    const { split } = get();
    if (split && !split.keyboard) set({ split: { ...split, keyboard: true, snap: null } });
  },

  commitSplit: () => {
    const { split, model } = get();
    if (!split) return;
    const t = split.target;
    if (t.kind === 'freeformEdge') {
      commitFreeformSplit(get, set, commit);
      return;
    }
    const edge = splitTargetEdge(model, t);
    if (!edge) {
      set({ split: null });
      return;
    }

    if (split.parts !== undefined) {
      // Divide: N - 1 vertices at equal lengths, one undo step.
      if (!divideCountValid(split.parts)) {
        get().setNotice(DIVIDE_COUNT_NOTICE);
        return; // still armed
      }
      // Each part stays longer than the gap Add vertex keeps from an end.
      if (!dividePartsFit(edgePathLength(edge), split.parts)) {
        get().setNotice(DIVIDE_SHORT_NOTICE);
        return; // still armed
      }
      if (t.kind === 'referenceEdge') {
        if (!commitReferenceDivide(get, t.id, t.ring, t.edge, edgeDividePoints(edge, split.parts))) return;
        set({ split: null, palette: null });
        return;
      }
      const parts = split.parts;
      commit((m) => {
        divideEdgeCascade(m, t.edgeId, parts);
        return m;
      }, 'edge.divide');
      set({ split: null, palette: null, reassign: null, selectedEdgeIds: [] });
      return;
    }

    // The vertex lands inside the edge, clear of both ends (an end would make a zero-length edge).
    if (!splitPointInside(edgePathLength(edge), split.distance)) {
      get().setNotice(SPLIT_INSIDE_NOTICE);
      return; // still armed
    }
    const point = pointAlongEdge(edge, split.distance, split.fromEnd);
    if (t.kind === 'referenceEdge') {
      // One crop edit in the underlay's own frame; the underlay stays selected.
      if (!commitReferenceSplit(get, t.id, t.ring, t.edge, point)) return; // refused: still armed
      set({ split: null, palette: null });
      return;
    }

    // Split the edge and cascade the cut across every link: dependents are
    // split and re-linked automatically, with the corner-overhang case
    // leaving the short half unlinked (see splitEdgeCascade).
    commit((m) => {
      splitEdgeCascade(m, t.edgeId, point);
      return m;
    });
    set({ split: null, palette: null, reassign: null, selectedEdgeIds: [] });
  },

  cancelSplit: () => set({ split: null }),

  reassignTo: (halfId) => {
    const { reassign } = get();
    if (!reassign) return;
    if (!reassign.halfIds.includes(halfId)) return; // only the two halves are valid
    const task = reassign.tasks[reassign.index];
    if (task) {
      commit((m) => {
        const link = m.links[task.linkId];
        if (link) {
          if (task.role === 'reference') link.referenceEdgeId = halfId;
          else link.dependentEdgeId = halfId;
        }
        return m;
      });
    }
    const next = reassign.index + 1;
    set({ reassign: next < reassign.tasks.length ? { ...reassign, index: next } : null });
  },

  skipReassign: () => {
    const { reassign } = get();
    if (!reassign) return;
    const next = reassign.index + 1;
    set({ reassign: next < reassign.tasks.length ? { ...reassign, index: next } : null });
  },

  cancelReassign: () => set({ reassign: null }),

  filletVertex: (point, radius) => {
    const { model } = get();
    // A vertex can belong to several profiles (e.g. a shared corner). Probe on a
    // clone to find the first profile with a straight corner there, so a rejected
    // gesture never records a useless undo step (commit always pushes history).
    const eps = 1e-4;
    let hitProfileId: string | null = null;
    let lastReason = 'not-found';
    for (const profile of Object.values(model.profiles)) {
      const probe = filletProfileVertex(cloneData(model), profile.id, point, radius, eps);
      if (probe.ok) {
        hitProfileId = profile.id;
        break;
      }
      // Prefer a specific reason (radius-too-large, straight-required) over the
      // generic not-found when some profile at least has a corner there.
      if (probe.reason && probe.reason !== 'not-found') lastReason = probe.reason;
    }
    if (!hitProfileId) {
      get().setNotice(FILLET_MESSAGE[lastReason] ?? 'Couldn’t round that corner.');
      return;
    }
    commit((m) => {
      const r = filletProfileVertex(m, hitProfileId!, point, radius, eps);
      // Mint a constructive fillet link so the rounded corner stays live: its
      // radius can be driven (variable/parameter/fixed) and it re-derives
      // tangent when the neighbour walls move. end1/end2 mirror the splice
      // (incoming shares its END with arc.start, outgoing its START).
      if (r.ok && r.arcEdgeId && r.incomingId && r.outgoingId) {
        const fid = makeId('fillet');
        (m.filletLinks ??= {})[fid] = {
          id: fid,
          type: 'fillet',
          arcEdgeId: r.arcEdgeId,
          edge1Id: r.incomingId,
          end1: 'end',
          edge2Id: r.outgoingId,
          end2: 'start',
          radius,
        };
      }
      return m;
    });
    set({ palette: null, selectedVertex: null });
  },

  // Fixed or parameter for a fillet radius (mirrors assignLinkParameter). A
  // variable, when bound, wins over both; picking a parameter here doesn't
  // clear a variable, so callers unbind first (see the Radius dropdown).
  assignFilletParameter: (filletId, parameterId) => {
    commit((m) => {
      const link = m.filletLinks?.[filletId];
      if (!link) return m;
      if (parameterId) link.radiusParameterId = parameterId;
      else delete link.radiusParameterId;
      return m;
    });
  },
});
