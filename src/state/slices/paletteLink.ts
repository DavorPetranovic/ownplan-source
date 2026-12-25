/**
 * Palette + link + glue slice: the contextual action popup (`palette`), the
 * link-creation gesture (`beginLink`/`cancelLink` arm `linkSourceId`; the
 * second edge click in `commitPick` completes it via `createParallelLink` /
 * `createRigidLink`), the interactive glue gesture (`beginGlue*`/`cancelGlue`
 * arm `glueSource`; completion lives in `commitPick`), and link CRUD
 * (`flipLinkSide`, `setLinkDimOffset`, `breakLink`, `assignLinkParameter`).
 *
 * `solidOpDraft`'s default lives here too: it's the same two-click "arm, then
 * complete on the next canvas pick" gesture shape as glue/link (its actions
 * are in `solidOps.ts`, which only owns the CRUD, not this default).
 */
import { coincidentEndpoints, wallNodeScope, detectOffset, signedOffset, edgeMidpoint, makeId, isEmptySelection, linkVertexPoint, isDependentEdge, wouldCreateCycle, type OffsetSide } from '@core/index';
import type { AppState, PaletteTarget } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { unitOfTarget, unitSlotPatch } from '../selectionTable';

type PaletteLinkSlice = Pick<
  AppState,
  | 'palette'
  | 'linkSourceId'
  | 'linkMode'
  | 'glueSource'
  | 'glueSourceInferSeg'
  | 'solidOpDraft'
  | 'openPalette'
  | 'openSelectionPalette'
  | 'closePalette'
  | 'beginLink'
  | 'cancelLink'
  | 'vertexLinkSource'
  | 'beginVertexLink'
  | 'createVertexLink'
  | 'beginGlueEdge'
  | 'beginGlueVertex'
  | 'beginGlueWall'
  | 'beginGlueWallSegment'
  | 'beginGlueWallVertex'
  | 'cancelGlue'
  | 'createParallelLink'
  | 'createRigidLink'
  | 'flipLinkSide'
  | 'setLinkDimOffset'
  | 'breakLink'
  | 'assignLinkParameter'
  | 'setLinkDistance'
>;

/**
 * Consistency guards for a new edge link: one driver per edge, and the graph
 * must stay acyclic (a loop can never settle — the solver would terminate on
 * its pass cap with an arbitrary, order-dependent result). Returns false and
 * explains via the notice when the link must be refused.
 */
const guardNewLink = (get: () => AppState, referenceEdgeId: string, dependentEdgeId: string): boolean => {
  const model = get().model;
  if (isDependentEdge(model, dependentEdgeId)) {
    get().setNotice('That edge is already driven by a link — break the existing link first.');
    return false;
  }
  if (wouldCreateCycle(model, referenceEdgeId, [dependentEdgeId])) {
    get().setNotice('That link would form a loop — a chain must flow one way. Pick a different reference.');
    return false;
  }
  return true;
};

export const createPaletteLinkSlice: StoreSlice<PaletteLinkSlice> = (set, get, commit) => ({
  linkSourceId: null,
  linkMode: 'parallel',
  vertexLinkSource: null,
  glueSource: null,
  solidOpDraft: null,
  glueSourceInferSeg: false,
  palette: null,

  openPalette: (target: PaletteTarget, x, y) => {
    // A running Offset belongs to its own element's palette: picking anything
    // else ends it, so its preview does not outlive its controls.
    const running = get().offset;
    if (running) {
      const t = target as { id?: string; wallId?: string };
      if ((t.id ?? t.wallId) !== running.target.id) set({ offset: null });
    }
    // A wall node: the walls selected BEFORE this pick decide which of the wall
    // ends on the node a Move carries (none selected, or none on the node: all
    // of them). The scope lives on the palette target (the Move preview draws
    // it); the selection only changes when the user's own did not decide it.
    if (target.kind === 'wallVertex') {
      const s = get();
      let userWalls = s.currentSelectionRefs().wallIds;
      // The one wall an earlier node pick selected by itself is not a user choice.
      if (s.wallNodePickId && userWalls.length === 1 && userWalls[0] === s.wallNodePickId) userWalls = [];
      const scope = target.wallIds
        ? { wallId: target.wallId, index: target.index, wallIds: target.wallIds }
        : wallNodeScope(s.model, target.wallId, target.index, userWalls);
      if (!scope) return;
      const palette = { target: { kind: 'wallVertex' as const, ...scope }, x, y };
      if (scope.wallIds.some((id) => userWalls.includes(id))) {
        // The user's wall selection decided the scope: keep it as they made it.
        set({ palette });
        return;
      }
      // Nothing of the user's on the node: select the picked wall (its handles
      // stay visible, Delete acts on it alone) and tag it as the pick's own.
      set({ ...clearedSelection(), selectedWallId: scope.wallId, wallNodePickId: scope.wallId, palette });
      return;
    }
    // A unit kind (or a part of one: a wall run, a terrain contour) selects its
    // unit through the selection table; the specific part comes from the
    // palette target. Edges, a vertex and a drawing keep their own slots.
    const unit = unitOfTarget(target);
    if (unit) set({ ...clearedSelection(), ...unitSlotPatch(unit.kind, unit.id) });
    else if (target.kind === 'edge') set({ ...clearedSelection(), selectedEdgeIds: [target.id] });
    // A polyline selects as a whole: every edge of the open path is selected so
    // the shared Move / Rotate / Delete act on the connected run as one body.
    else if (target.kind === 'openPath')
      set({ ...clearedSelection(), selectedEdgeIds: [...(get().model.profiles[target.id]?.edgeIds ?? [])] });
    else if (target.kind === 'vertex') set({ ...clearedSelection(), selectedVertex: target.point });
    // A drawing selects like anything else (its own `selected*` slot); the
    // model selection stands down alongside. Its boundary edges/vertices keep
    // the owning drawing selected, like a wall segment keeps its wall.
    else if (target.kind === 'drawing' || target.kind === 'drawingEdge' || target.kind === 'drawingVertex')
      set({ ...clearedSelection(), selectedDrawing: { sheetId: target.sheetId, viewportId: target.id } });
    // 'selection' is opened via openSelectionPalette — the selection is already
    // set, so we keep it (no clear) and just show the palette below.
    set({ palette: { target, x, y } });
  },

  // Show the selection action palette (Move / Rotate) at (x, y), but only when
  // something is actually selected. Used after a marquee box-select or a text
  // click — the selection state is already set; this never alters it.
  openSelectionPalette: (x, y) => {
    if (isEmptySelection(get().currentSelectionRefs())) return;
    set({ palette: { target: { kind: 'selection' }, x, y } });
  },
  closePalette: () => set({ palette: null }),

  beginLink: (edgeId, mode = 'parallel') =>
    set({ linkSourceId: edgeId, linkMode: mode, palette: null }),
  cancelLink: () => set({ linkSourceId: null, linkMode: 'parallel', vertexLinkSource: null }),

  // Arm the vertex ← edge gesture (v50): the picked corner is the DRIVEN side;
  // the next edge click becomes the reference.
  beginVertexLink: (point) => {
    // A model vertex is shared by coincident edge endpoints; anchor it via one.
    const ends = coincidentEndpoints(get().model, point);
    if (ends.length === 0) return;
    set({ vertexLinkSource: ends[0], linkSourceId: null, palette: null });
  },

  createVertexLink: (referenceEdgeId) => {
    const { model, vertexLinkSource: src } = get();
    if (!src) return;
    const ref = model.edges[referenceEdgeId];
    const depEdge = model.edges[src.edgeId];
    if (!ref || !depEdge) return;
    const corner = src.field === 'start' ? depEdge.start : depEdge.end;
    // The reference must not touch the corner — driving a corner from an edge
    // that moves with it can never settle.
    const mates = coincidentEndpoints(model, corner);
    if (mates.some((e) => e.edgeId === referenceEdgeId)) {
      get().setNotice('Pick a reference edge that does not meet this corner.');
      return;
    }
    // One driver per corner (same one-per-slot rule as edge links).
    const taken = Object.values(model.links).some((l) => {
      if (l.type !== 'vertexOffset') return false;
      const p = linkVertexPoint(model, l);
      return !!p && Math.hypot(p[0] - corner[0], p[1] - corner[1]) < 1e-6;
    });
    if (taken) {
      get().setNotice('This corner is already driven by a link.');
      return;
    }
    // The corner drags every coincident edge, so a loop through ANY of them
    // could never settle.
    if (wouldCreateCycle(model, referenceEdgeId, mates.map((e) => e.edgeId))) {
      get().setNotice('That link would form a loop — a chain must flow one way. Pick a different reference.');
      return;
    }

    // Seed with the corner's CURRENT offset from the reference so nothing moves.
    const signed = signedOffset({ start: ref.start, end: ref.end }, corner);
    const id = makeId('link');
    commit((m) => {
      m.links[id] = {
        id,
        type: 'vertexOffset',
        referenceEdgeId,
        dependentEdgeId: src.edgeId,
        dependentEnd: src.field,
        distance: Math.abs(signed),
        side: (signed >= 0 ? 'left' : 'right') as OffsetSide,
      };
      return m;
    });
    set({ selectedLinkId: id, selectedEdgeIds: [], vertexLinkSource: null, palette: null });
  },

  beginGlueEdge: (edgeId) =>
    set({ glueSource: { kind: 'edge', edgeId }, glueSourceInferSeg: false, palette: null }),
  beginGlueVertex: (point) => {
    // A model vertex is shared by coincident edge endpoints; anchor it via one.
    const ends = coincidentEndpoints(get().model, point);
    if (ends.length === 0) return;
    set({
      glueSource: { kind: 'vertex', edgeId: ends[0].edgeId, field: ends[0].field },
      glueSourceInferSeg: false,
      palette: null,
    });
  },
  // Whole-wall glue: segment unknown yet, inferred from the partner at completion.
  beginGlueWall: (wallId) =>
    set({ glueSource: { kind: 'wall', wallId, segIndex: 0 }, glueSourceInferSeg: true, palette: null }),
  // Explicit-run glue: trust the picked segment (no inference).
  beginGlueWallSegment: (wallId, segIndex) =>
    set({ glueSource: { kind: 'wall', wallId, segIndex }, glueSourceInferSeg: false, palette: null }),
  beginGlueWallVertex: (wallId, index) =>
    set({ glueSource: { kind: 'wallVertex', wallId, index }, glueSourceInferSeg: false, palette: null }),
  cancelGlue: () => set({ glueSource: null, glueSourceInferSeg: false }),

  createParallelLink: (referenceEdgeId, dependentEdgeId) => {
    const { model } = get();
    const ref = model.edges[referenceEdgeId];
    const dep = model.edges[dependentEdgeId];
    if (!ref || !dep || referenceEdgeId === dependentEdgeId) return;
    if (!guardNewLink(get, referenceEdgeId, dependentEdgeId)) return;

    const { distance, side } = detectOffset(ref, dep);
    const id = makeId('link');
    commit((m) => {
      m.links[id] = {
        id,
        type: 'parallelOffset',
        referenceEdgeId,
        dependentEdgeId,
        distance,
        side,
      };
      return m;
    });
    set({ selectedLinkId: id, selectedEdgeIds: [], linkSourceId: null, linkMode: 'parallel', palette: null });
  },

  createRigidLink: (referenceEdgeId, dependentEdgeId) => {
    const { model } = get();
    const ref = model.edges[referenceEdgeId];
    const dep = model.edges[dependentEdgeId];
    if (!ref || !dep || referenceEdgeId === dependentEdgeId) return;
    if (!guardNewLink(get, referenceEdgeId, dependentEdgeId)) return;

    // Capture the current offset between the two edges' midpoints; the
    // dependent then follows the reference rigidly (keeping its own angle).
    const rm = edgeMidpoint(ref);
    const dm = edgeMidpoint(dep);
    const offset: [number, number] = [dm[0] - rm[0], dm[1] - rm[1]];
    const id = makeId('link');
    commit((m) => {
      m.links[id] = {
        id,
        type: 'rigidOffset',
        referenceEdgeId,
        dependentEdgeId,
        offset,
      };
      return m;
    });
    set({ selectedLinkId: id, selectedEdgeIds: [], linkSourceId: null, linkMode: 'parallel', palette: null });
  },

  flipLinkSide: (linkId) =>
    commit((m) => {
      const link = m.links[linkId];
      // Only parallel-offset links have a side to flip; rigid links keep their
      // own orientation, so flipping is a no-op for them.
      if (link?.type === 'parallelOffset') link.side = (link.side === 'left' ? 'right' : 'left') as OffsetSide;
      return m;
    }),

  setLinkDimOffset: (linkId, offset) =>
    // Display-only: where the dimension marker sits relative to the geometry.
    // Goes through commit so it's a single undoable step (the solver re-run is a
    // geometric no-op since dimOffset never feeds resolution).
    commit((m) => {
      const link = m.links[linkId];
      if (link) link.dimOffset = offset;
      return m;
    }),

  breakLink: (linkId) => {
    commit((m) => {
      // Dependent edge keeps its current position; just remove the relationship.
      delete m.links[linkId];
      return m;
    });
    if (get().selectedLinkId === linkId) set({ selectedLinkId: null });
  },

  assignLinkParameter: (linkId, parameterId) =>
    commit((m) => {
      const link = m.links[linkId];
      if (!link) return m;
      if (parameterId) {
        link.distanceParameterId = parameterId;
      } else {
        delete link.distanceParameterId;
      }
      return m;
    }),

  setLinkDistance: (linkId, distance) =>
    commit((m) => {
      const link = m.links[linkId];
      // Only meaningful while the link is in its "Fixed" state — a bound
      // variable or parameter would silently win over the written value, so
      // the UI hides this input then and we refuse here as a backstop.
      if (!link || link.distanceVariable || link.distanceParameterId) return m;
      const n = Math.max(0, distance);
      if (link.type === 'rigidOffset') {
        // A rigid link stores an offset VECTOR; a scalar edit rescales it to
        // the new length keeping direction. Zero-length has no direction to
        // keep (same rule as effectiveRigidOffset), so leave it untouched.
        const [ox, oy] = link.offset;
        const len = Math.hypot(ox, oy);
        if (len > 1e-9) link.offset = [(ox / len) * n, (oy / len) * n];
      } else {
        link.distance = n;
      }
      return m;
    }),
});
