/**
 * Hover / pre-selection slice (transient "hover-pick"): tracks which viewport
 * has focus (`hoveredViewport`, gating the viewport-only Tab key), the live
 * plan cursor (`pointerWorld`, for the status bar's X/Y readout even on plain
 * hover), and the ranked candidate list under the cursor (`hover`,
 * `updateHoverAt` / `cycleHover` / `setHoverIndex` / `clearHover`).
 *
 * `commitPick` finalizes a hover pick into whatever gesture is pending
 * (solid-op operator, glue partner, link target, reassign) or, absent one of
 * those, into the ordinary selection/palette flow — so it lives here rather
 * than in `selection.ts`, even though it calls into selection/palette/link
 * actions via `get()` (cross-slice calls resolve regardless of file, per the
 * slices pattern in `types.ts`).
 */
import {
  DEFAULT_PLACEMENT,
  pickCandidatesAt,
  isRoofPlanView,
  partsPlanOf,
  elevationPickCandidates,
  topDatumPickCandidates,
  sameCandidate,
  isGroupHidden,
  isTerrainHidden,
  isLayerHidden,
  isRenoHidden,
  beamEndDragSet,
  type StructuralMember,
  isFreeOpening,
  edgeLayerId,
  coincidentEndpoints,
  anchorIsPoint,
  anchorKey,
  anchorLine,
  nearestWallSegmentIndex,
  createGlue,
  renoContext,
  withElementHides,
  renoHiddenCandidate,
  memberEdgeIds,
  sheetPickCandidatesAt,
  workingBlockedLayers,
  textNoteCandidatesAt,
  sortRanked,
  occludeRanked,
  UNDERLAY_LINE_RANK,
  underlayCandidatesAt,
  underlayRings,
  refWorldFromLocal,
  type Anchor,
  type Id,
  viewOf,
} from '@core/index';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { useDisplayPrefs } from '../displayPrefs';
import { planCutDrawnIds } from '../snapVisibility';
import { dxfHoverAt } from '@state/dxf/dxfPick';
import { textNoteBoxes } from '@state/textNoteBoxes';
import { textBoxFocusOf } from '../textBoxFocus';
import type { AppState, HoverState, SelectedRef, SelectedKind } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { shiftCarriedRefs } from '../selectionTable';
import { freeformDoubleClick3d } from './freeformTool';

/**
 * The tile each hover was computed in, keyed by its candidate list. A fresh
 * hover (a pointer move) builds a new list; Tab cycling, a pick from the list
 * and Escape keep the list and so keep the tile. `s.hover` itself is global,
 * so without this a hover made in one tile could be committed by an empty
 * click in another.
 */
const hoverTiles = new WeakMap<HoverState['candidates'], string | null>();

/** Record the tile (null: a canvas outside any tile) the current hover was computed in. */
export const markHoverTile = (hover: HoverState | null, tileId: string | null): void => {
  if (hover) hoverTiles.set(hover.candidates, tileId);
};

/**
 * Whether a click in `tileId` may commit `hover`: only in the tile the hover
 * came from. A hover of unknown origin is taken only by a canvas outside any
 * tile.
 */
export const hoverBelongsTo = (hover: HoverState | null, tileId: string | null): boolean => {
  if (!hover) return false;
  const origin = hoverTiles.get(hover.candidates);
  return origin === undefined ? tileId === null : origin === tileId;
};

/**
 * Whether the pointer leaving tile `tileId` for `related` ends `hover`: a
 * hover that tile made ends, unless the pointer moves onto the candidate list
 * (drawn outside the tile) to pick a row from it.
 */
export const hoverEndsOnTileLeave = (hover: HoverState | null, tileId: string, related: EventTarget | null): boolean => {
  if (!hoverBelongsTo(hover, tileId)) return false;
  const el = related as { closest?: (sel: string) => unknown } | null;
  return !el?.closest?.('.pick-list');
};

type HoverSlice = Pick<
  AppState,
  | 'hoveredViewport'
  | 'setHoveredViewport'
  | 'pointerWorld'
  | 'hover'
  | 'updateHoverAt'
  | 'updateSheetHoverAt'
  | 'cycleHover'
  | 'setHoverIndex'
  | 'clearHover'
  | 'commitPick'
  | 'commitPick3d'
>;

/**
 * The active candidate after a cursor move. A Tab or list choice stays while
 * that candidate is still under the cursor; otherwise the top-ranked one wins,
 * so a wide area (an underlay, a room) hovered on the way never sticks.
 */
export const keptChoice = (hover: HoverState | null, candidates: HoverState['candidates']): { index: number; chosen?: true } => {
  const active = hover?.chosen ? hover.candidates[hover.index] : undefined;
  const keep = active ? candidates.findIndex((c) => sameCandidate(c, active)) : -1;
  return keep >= 0 ? { index: keep, chosen: true } : { index: 0 };
};

/** A command is waiting for its second pick (a solid operation, a link, a reassign, a glue). */
export const awaitsPartnerPick = (
  s: Pick<AppState, 'solidOpDraft' | 'linkSourceId' | 'vertexLinkSource' | 'reassign' | 'glueSource' | 'datumLinkSource'>,
): boolean => !!(s.solidOpDraft || s.linkSourceId || s.vertexLinkSource || s.reassign || s.glueSource || s.datumLinkSource);

/**
 * A click on the handle of a selected beam's end: the end's palette, unless a
 * waiting command or Tab names another element there. Shift takes the beam out
 * of the selection, as a click on its body does.
 */
export const clickBeamHandle = (s: AppState, id: Id, end: 'start' | 'end', shift: boolean, x: number, y: number): void => {
  if (awaitsPartnerPick(s) || (s.hover?.index ?? 0) > 0) s.commitPick(shift, x, y);
  else if (shift) s.toggleInSelection({ kind: 'structural', id }, { x, y });
  else s.openPalette({ kind: 'beamEnd', id, end }, x, y);
};

export const createHoverSlice: StoreSlice<HoverSlice> = (set, get, commit) => ({
  hoveredViewport: null,
  setHoveredViewport: (v) => {
    if (get().hoveredViewport !== v) set({ hoveredViewport: v });
    // Drop the live cursor readout once the pointer leaves the 2D plan so the
    // status bar falls back to "X — Y —" rather than freezing on the last spot.
    if (v !== '2d' && get().pointerWorld) set({ pointerWorld: null });
  },
  pointerWorld: null,
  hover: null,

  updateHoverAt: (pointLocal, radiusWorld, screen, at) => {
    // Track the live cursor for the status bar on every move, regardless of
    // whether anything is under it (so plain hover reads out X/Y too).
    set({ pointerWorld: pointLocal });
    // The align-dimension picker owns the cursor (AlignDimOverlay highlights
    // its own reference edge) — the generic hover stands down entirely.
    if (get().alignDim) {
      if (get().hover) set({ hover: null });
      return;
    }
    const { model, activeGroupId, activeTerrainId, hover, hiddenLayerIds, revealHiddenInView, activeRenovationFilterId } = get();
    // The hovered tile's own storey and view (S6) when it is not the live one.
    const activeLevelId = at?.levelId ?? get().activeLevelId;
    const activeViewId = at ? at.viewId : get().activeViewId;

    // Object-editor elevation (v57): pick projected members + datum lines through
    // the SAME hover machine, so Tab / highlight / commit-pick all work as in the
    // plan. The cursor already arrives in elevation coords ([inPlaneH, worldZ]).
    // The plane is the hovered tile's own (an object editor shows Top, Front
    // and Left at once), else the shared one.
    const { spaces, activeSpaceId } = get();
    const plane = at ? at.plane ?? 'top' : get().objectSketchPlane;
    if (spaces?.[activeSpaceId]?.object && plane !== 'top') {
      const ranked = elevationPickCandidates(model, plane, pointLocal, radiusWorld);
      if (ranked.length === 0) {
        if (hover) set({ hover: null });
        return;
      }
      const candidates = ranked.map((r) => r.candidate);
      set({ hover: { candidates, ...keptChoice(hover, candidates), screen, listVisible: false } });
      return;
    }

    // Object Editor member focus (v60): while a member is isolated, only ITS OWN
    // entities are pick/hover candidates — edges, vertices, links (incl.
    // fillets) and open paths that are entirely its own, plus its own face.
    // Everything else (siblings, revolve legs, groups, …) is display-only, so
    // Tab-cycling and clicks can't wander onto a dimmed neighbour.
    const { objectMemberFocus } = get();
    const focusedEdgeIds = objectMemberFocus ? new Set(memberEdgeIds(model, objectMemberFocus.memberId)) : null;

    // A roof plan (v87) picks what it draws: no rooms, stairs, members or openings.
    const roofPlan = isRoofPlanView(activeViewId ? model.views[activeViewId] : null);
    // A reflected ceiling plan or a footing plan (v99) picks its ceilings or footings.
    const partsPlan = partsPlanOf(activeViewId ? model.views[activeViewId] : null);
    // The plan cut (v73) draws what stands in the storey's view range, whichever
    // storey it belongs to: a placed solid it draws here is picked here (Dev
    // Note 9f6660f6), the same set the snaps read (snapVisibility).
    const drawnIds =
      activeGroupId === null && activeTerrainId === null && activeLevelId && !roofPlan && useDisplayPrefs.getState().planCut
        ? planCutDrawnIds(model, activeLevelId, activeViewId ? model.views[activeViewId]?.cutHeight : undefined, hiddenLayerIds ?? {})
        : undefined;
    // The renovation filter only applies in the top-level model context (it is
    // suspended while a group/terrain is open for editing, like the level filter).
    const renoCtx =
      activeGroupId === null && activeTerrainId === null
        ? withElementHides(renoContext(model, activeRenovationFilterId), model.renovationStyles, get().hiddenElementIds)
        : null;

    // Locked layers (DM-20) are drawn but cannot be selected or edited, so the
    // same filter skips them along with the hidden ones.
    const blockedLayerIds = workingBlockedLayers(model, hiddenLayerIds, get().workingLayerPresetId);
    // Skipped before picking, so a hidden beam or column does not shadow a visible beam's end.
    const hiddenElementIds = get().hiddenElementIds;
    const structuralHidden = (x: StructuralMember): boolean =>
      isLayerHidden(x.layerId, blockedLayerIds) || !!hiddenElementIds?.[x.id] || isRenoHidden(x, renoCtx);
    // An unframed text box (v112) picks its outline only while it is selected.
    const textBoxFocus = textBoxFocusOf(get());
    const ranked = pickCandidatesAt(model, pointLocal, radiusWorld, activeGroupId, activeTerrainId, activeLevelId, { roofPlan, partsPlan, viewId: activeViewId, drawnIds, textBoxFocus, freeformEditId: get().freeformEditId, structuralHidden });
    // An object editor's Top view: its datums pick like lines (X / Y datums) or
    // by the outline of their quad (Z datums), alongside the member geometry.
    if (spaces?.[activeSpaceId]?.object && !objectMemberFocus) {
      const datums = topDatumPickCandidates(model, pointLocal, radiusWorld);
      if (datums.length > 0) {
        ranked.push(...datums);
        ranked.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.dist - b.dist));
      }
    }
    // Underlays live at top level, where the active frame == world, and are
    // picked with the world cursor. Suppressed inside a group or terrain context
    // (only its internals are pickable).
    if (activeGroupId === null && activeTerrainId === null) {
      const worldPt = get().activeToWorld(pointLocal);
      const dxf = useDxfDrawings.getState();
      for (const ref of Object.values(model.references)) {
        if (get().hiddenElementIds?.[ref.id]) continue;
        const entry = dxf.entries[ref.id];
        const prepared = entry?.status === 'ready' ? entry.prepared : undefined;
        const placement = ref.placement ?? DEFAULT_PLACEMENT;
        // A DXF's nearest visible line (a vector PDF page picks by its sheet, not its lines).
        if (prepared && ref.kind === 'dxf') {
          const hidden = new Set(dxf.hiddenDxfLayers[ref.id] ?? []);
          const hit = dxfHoverAt(prepared, placement, worldPt, radiusWorld, hidden, ref.clip);
          if (hit)
            ranked.push({ candidate: { kind: 'reference', refId: ref.id, index: hit.index, layer: hit.layer }, rank: UNDERLAY_LINE_RANK, dist: hit.dist });
        }
        // Its boundary (crop or frame): corners and edges like a fill's outline, the
        // underlay itself on the boundary or anywhere inside, behind everything else.
        const rings = underlayRings(ref, prepared);
        if (rings) ranked.push(...underlayCandidatesAt(ref.id, rings.map((r) => r.map((p) => refWorldFromLocal(placement, p))), worldPt, radiusWorld));
      }
      // Text notes (top level, like their renderer): picked inside the glyph box
      // the renderer measured, so a note over a wall joins the Tab list (dd63ce3b).
      // A text box (v112, a fill's rank) goes in first, so drawn over a wall or a
      // solid it keeps the click on a tie, as the note draws above them.
      for (const r of textNoteCandidatesAt(model, pointLocal, textNoteBoxes, activeLevelId, activeViewId)) {
        const a = model.annotations[(r.candidate as { id: Id }).id];
        if (a?.kind === 'text' && a.boxProfileId) ranked.unshift(r);
        else ranked.push(r);
      }
      sortRanked(model, ranked);
      // A display order (v106): what an area in front covers drops behind it in the Tab list.
      const occluded = occludeRanked(model, ranked);
      if (occluded !== ranked) ranked.splice(0, ranked.length, ...occluded);
    }

    // An element on a hidden layer is not rendered, so it must not be
    // hover-pickable either. At top level that can be a `group` or a `terrain`
    // candidate (top-level edges/faces carry no layer; you can't hover inside
    // a hidden group's/terrain's context).
    // Per-view hidden overrides: an edge (or a whole polyline) hidden in the
    // active view is not drawn, so it must not be pickable — unless the
    // "show hidden" reveal mode is on (that's how it gets unhidden).
    const viewByEntity = activeViewId ? viewOf(get(), activeViewId)?.overrides?.byEntity : undefined;
    const hiddenInView = (id: Id): boolean =>
      !revealHiddenInView && !!viewByEntity?.[id]?.hidden;
    const unhidden = ranked.filter((r) => {
      const c = r.candidate;
      // Focused member's entities only (see focusedEdgeIds above); other kinds
      // (revolve legs, groups, walls, terrains, …) never belong to a member and
      // are display-only while focused.
      if (focusedEdgeIds) {
        if (c.kind === 'edge') return focusedEdgeIds.has(c.id);
        if (c.kind === 'openPath') return (model.profiles[c.id]?.edgeIds ?? []).some((id) => focusedEdgeIds.has(id));
        if (c.kind === 'vertex') return coincidentEndpoints(model, c.point).some((e) => focusedEdgeIds.has(e.edgeId));
        if (c.kind === 'link') {
          const link = model.links[c.id];
          return !!link && (focusedEdgeIds.has(link.referenceEdgeId) || focusedEdgeIds.has(link.dependentEdgeId));
        }
        if (c.kind === 'face' || c.kind === 'filledRegion') return c.id === objectMemberFocus!.memberId;
        return false;
      }
      // A beam end is no partner for a waiting command: the edge or body there is.
      if (c.kind === 'beamEnd' && awaitsPartnerPick(get())) return false;
      // Hidden by the active renovation filter → not drawn, so not pickable.
      if (renoHiddenCandidate(model, renoCtx, c)) return false;
      if (c.kind === 'group' && model.groups[c.id])
        return !isGroupHidden(model.groups[c.id], blockedLayerIds);
      if (c.kind === 'terrain' && model.terrains[c.id])
        return !isTerrainHidden(model.terrains[c.id], blockedLayerIds);
      if (c.kind === 'dimension' || c.kind === 'siteMark' || c.kind === 'text') {
        const a = model.annotations[c.id];
        return !(a && 'layerId' in a && a.layerId && blockedLayerIds[a.layerId]);
      }
      // Per-element layers: an edge/whole-polyline/solid/filled-region/wall on a
      // hidden layer is not drawn, so it must not be hover-pickable either
      // (mirrors the render passes; works for group members too).
      if (c.kind === 'edge')
        return !hiddenInView(c.id) && !isLayerHidden(edgeLayerId(model, c.id), blockedLayerIds);
      if (c.kind === 'openPath') {
        if (isLayerHidden(model.profiles[c.id]?.layerId, blockedLayerIds)) return false;
        const ids = model.profiles[c.id]?.edgeIds ?? [];
        return ids.length === 0 || !ids.every(hiddenInView);
      }
      if (c.kind === 'face') return !isLayerHidden(model.extrusions[c.id]?.layerId, blockedLayerIds);
      if (c.kind === 'revolve') return !isLayerHidden(model.revolves[c.id]?.layerId, blockedLayerIds);
      if (c.kind === 'importedModel') return !isLayerHidden(model.importedModels[c.id]?.layerId, blockedLayerIds);
      if (c.kind === 'sweep')
        return !isLayerHidden(model.sweeps[c.id]?.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id];
      if (c.kind === 'loft')
        return !isLayerHidden(model.lofts[c.id]?.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id];
      if (c.kind === 'filledRegion') return !isLayerHidden(model.filledRegions[c.id]?.layerId, blockedLayerIds);
      if (c.kind === 'wall') return !isLayerHidden(model.walls[c.id]?.layerId, blockedLayerIds);
      if (c.kind === 'wallSegment') return !isLayerHidden(model.walls[c.wallId]?.layerId, blockedLayerIds);
      if (c.kind === 'wallVertex')
        return c.wallIds.some((id) => !isLayerHidden(model.walls[id]?.layerId, blockedLayerIds));
      // A stair on a hidden layer, or hidden with the Navigator eye, is not drawn (Stairs2D).
      if (c.kind === 'stair') {
        const st = model.stairs?.[c.id];
        return !!st && !isLayerHidden(st.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id];
      }
      // A beam or column on a hidden layer, hidden with the Navigator eye, or
      // hidden by the renovation filter is not drawn (Structural2D).
      if (c.kind === 'structural' || c.kind === 'beamEnd') {
        const x = model.structuralMembers?.[c.id];
        return !!x && !structuralHidden(x);
      }
      // A room on a hidden layer, hidden with the Navigator eye, or hidden by
      // the renovation filter is not drawn (Rooms2D).
      if (c.kind === 'room') {
        const r = model.rooms?.[c.id];
        return !!r && !isLayerHidden(r.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id] && !isRenoHidden(r, renoCtx);
      }
      // A railing on a hidden layer, hidden with the Navigator eye, or hidden
      // by the renovation filter is not drawn (Railings2D).
      if (c.kind === 'railing') {
        const r = model.railings?.[c.id];
        return !!r && !isLayerHidden(r.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id] && !isRenoHidden(r, renoCtx);
      }
      // A free form on a hidden layer, hidden with the Navigator eye, or hidden by the renovation filter is not drawn.
      if (c.kind === 'freeform' || c.kind === 'freeformFace' || c.kind === 'freeformEdge') {
        const f = model.freeforms?.[c.id];
        return !!f && !isLayerHidden(f.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id] && !isRenoHidden(f, renoCtx);
      }
      if (c.kind === 'plant') {
        const p = model.plants?.[c.id];
        return !!p && !isLayerHidden(p.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id] && !isRenoHidden(p, renoCtx);
      }
      if (c.kind === 'plantingArea') {
        const a = model.plantingAreas?.[c.id];
        return !!a && !isLayerHidden(a.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id] && !isRenoHidden(a, renoCtx);
      }
      if (c.kind === 'lamp') {
        const l = model.lamps?.[c.id];
        return !!l && !isLayerHidden(l.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id] && !isRenoHidden(l, renoCtx);
      }
      // A roof on a hidden layer, or hidden with the Navigator eye, is not drawn (Roofs2D).
      if (c.kind === 'roof') {
        const r = model.roofs?.[c.id];
        return !!r && !isLayerHidden(r.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id];
      }
      if (c.kind === 'opening') {
        const o = model.openings?.[c.id];
        if (!o) return false;
        // A free door or window (v118) is drawn by its own layer, eye and status (FreeOpenings2D).
        if (isFreeOpening(o))
          return !isLayerHidden(o.layerId, blockedLayerIds) && !get().hiddenElementIds?.[c.id] && !isRenoHidden(o, renoCtx);
        return !isLayerHidden(model.walls[o.wallId]?.layerId, blockedLayerIds);
      }
      // Plan regions draw only with the plan cut display on (PlanCut2D).
      if (c.kind === 'planRegion') return useDisplayPrefs.getState().planCut;
      return true;
    });
    // A vertex is an end of the edges under the cursor: with every one of them
    // hidden it draws no handle (Vertices2D), so it goes with them.
    const edgeEnds = unhidden.flatMap((r) => {
      const e = r.candidate.kind === 'edge' ? model.edges[r.candidate.id] : undefined;
      return e ? [e.start, e.end] : [];
    });
    const visible = unhidden.filter((r) => {
      const c = r.candidate;
      return c.kind !== 'vertex' || edgeEnds.some((p) => p[0] === c.point[0] && p[1] === c.point[1]);
    });
    if (visible.length === 0) {
      if (hover) set({ hover: null });
      return;
    }
    const candidates = visible.map((r) => r.candidate);
    // A fresh hover from cursor movement always starts with the list closed.
    set({ hover: { candidates, ...keptChoice(hover, candidates), screen, listVisible: false } });
  },

  // Sheet-overlay hover (P-layouts): the same hover machine fed from paper
  // space — drawings, their boundary segments and corners rank like the
  // fill-region family, so Tab / the list / commitPick behave as in the plan.
  updateSheetHoverAt: (pagePt, tol, screen) => {
    const { model, activeSheetId, hover } = get();
    const sheet = activeSheetId ? model.sheets[activeSheetId] : null;
    if (!sheet) {
      if (hover) set({ hover: null });
      return;
    }
    const ranked = sheetPickCandidatesAt(model, sheet, pagePt, tol);
    if (ranked.length === 0) {
      if (hover) set({ hover: null });
      return;
    }
    const candidates = ranked.map((r) => r.candidate);
    set({ hover: { candidates, ...keptChoice(hover, candidates), screen, listVisible: false } });
  },

  cycleHover: () => {
    const { hover } = get();
    if (!hover || hover.candidates.length === 0) return;
    // First Tab reveals the list on the current pick — even a lone candidate, so
    // its details (e.g. a DXF element's layer name) are visible. Further Tabs
    // advance the active index, which only means anything with ≥2 candidates.
    if (!hover.listVisible) {
      set({ hover: { ...hover, listVisible: true, chosen: true } });
      return;
    }
    if (hover.candidates.length < 2) return;
    set({ hover: { ...hover, index: (hover.index + 1) % hover.candidates.length, chosen: true } });
  },

  setHoverIndex: (index) => {
    const { hover } = get();
    if (!hover || index < 0 || index >= hover.candidates.length) return;
    set({ hover: { ...hover, index, chosen: true } });
  },

  clearHover: () => {
    if (get().hover) set({ hover: null });
  },

  commitPick3d: (candidate, shiftKey, clientX, clientY) => {
    // The second click of a double-click on a free form opens its edit mode.
    if (freeformDoubleClick3d(get(), candidate, shiftKey, clientX, clientY)) return;
    set({ hover: { candidates: [candidate], index: 0, screen: [clientX, clientY], listVisible: false } });
    get().commitPick(shiftKey, clientX, clientY);
  },

  commitPick: (shiftKey, clientX, clientY) => {
    const { hover, linkSourceId, linkMode, vertexLinkSource, reassign, glueSource, solidOpDraft, glueSourceInferSeg, datumLinkSource } = get();
    const c = hover?.candidates[hover.index];
    if (!c) return;
    set({ hover: null }); // dismiss the candidate list once a pick is made

    // Object-editor elevation picks (v57).
    if (c.kind === 'elevMember') {
      // A datum "Link to member" gesture is armed: link this member's face to it.
      if (datumLinkSource) {
        get().linkMemberToDatum(c.id, c.face, datumLinkSource);
        return;
      }
      if (c.memberKind === 'revolve') {
        get().selectRevolve(c.id);
        get().openSelectionPalette(clientX, clientY);
      } else {
        get().openPalette({ kind: 'face', id: c.id }, clientX, clientY);
      }
      return;
    }
    if (c.kind === 'datum') {
      if (datumLinkSource) return; // the gesture wants a member, not another datum
      get().selectPlane(c.id);
      get().openPalette({ kind: 'datum', id: c.id }, clientX, clientY);
      return;
    }

    // Region combine (G34): a Union / Subtract / Intersect awaits the second
    // operand. A fill (or a slab, by its face) of the armed kind completes it;
    // anything else keeps the command armed.
    const regionCombine = get().regionCombine;
    if (regionCombine) {
      const want = regionCombine.kind === 'filledRegion' ? 'filledRegion' : 'face';
      const all = hover?.candidates ?? [c];
      const hit = c.kind === want ? c : all.find((x) => x.kind === want && 'id' in x && x.id !== regionCombine.firstId);
      if (hit && 'id' in hit && hit.id !== regionCombine.firstId) {
        get().applyRegionCombine(regionCombine.kind, regionCombine.op, regionCombine.firstId, [hit.id]);
      } else {
        get().setNotice(`Pick another ${regionCombine.kind === 'filledRegion' ? 'fill' : 'slab'} (Esc cancels).`);
      }
      return;
    }

    // (Align-dimension picks are owned by AlignDimOverlay — its capture plane
    // sits above everything while `alignDim` is armed, and the generic hover
    // stands down in updateHoverAt, so no candidate reaches here.)

    // Solid-op authoring: a pending draft awaits an operator pick. Any solid
    // operand counts (a face = an extrusion, a wall, a revolve, a sweep, a loft,
    // a beam or column (structural), or a terrain, v76). This branch runs before
    // the structural palette branch, so a member click while armed opens nothing.
    // A terrain is a large surface that sits under most picks, so on a default
    // pick (no Tab cycling) a non-terrain operand in the candidate list wins over
    // a terrain; a terrain the user Tabbed to is taken as chosen. A pick of a
    // non-operand (an outline, contour, vertex) resolves from the operands under
    // the cursor, non-terrain first. A pick of a non-terrain target itself (or
    // nothing usable) keeps the draft armed and opens no palette.
    if (solidOpDraft) {
      const targetId = solidOpDraft.targetId;
      type Operand = { id: Id; terrain: boolean };
      const operandOf = (x: NonNullable<typeof hover>['candidates'][number]): Operand | null =>
        x.kind === 'face' || x.kind === 'wall' || x.kind === 'revolve' || x.kind === 'sweep' || x.kind === 'loft' ||
        x.kind === 'structural' || x.kind === 'terrain'
          ? { id: x.id, terrain: x.kind === 'terrain' }
          : null;
      const picked = operandOf(c);
      const cycled = (hover?.index ?? 0) !== 0;
      const all = (hover?.candidates ?? []).map(operandOf).filter((o): o is Operand => o !== null);
      const others = all.filter((o) => o.id !== targetId);
      const notTarget = (o: Operand | undefined): Id | null => (o && o.id !== targetId ? o.id : null);
      let operatorId: Id | null = null;
      if (picked && (!picked.terrain || cycled)) operatorId = notTarget(picked);
      else if (picked) operatorId = others.find((o) => !o.terrain)?.id ?? notTarget(picked);
      else operatorId = notTarget(all.find((o) => !o.terrain) ?? all.find((o) => o.terrain));
      if (!operatorId) {
        get().setNotice(
          picked || all.length > 0
            ? 'Pick a solid or terrain other than the target (Esc cancels).'
            : 'Pick a solid or terrain to cut with (Esc cancels).',
        );
        return;
      }
      const created = get().addSolidOp(solidOpDraft.operation, targetId, [operatorId], solidOpDraft.extrude);
      // A rejected pick (addSolidOp set a notice) keeps the draft so another solid can be tried.
      if (created) set({ solidOpDraft: null });
      return;
    }

    // Interactive glue: a pending source awaits its partner. Resolve the pick to
    // a compatible anchor (edge/wall = line; vertex = point) and couple them.
    if (glueSource) {
      let target: Anchor | null = null;
      // A whole-wall pick infers its run from the partner; an explicit segment
      // pick carries the chosen run, so it is trusted (no inference).
      let inferDstSeg = false;
      if (c.kind === 'edge') target = { kind: 'edge', edgeId: c.id };
      else if (c.kind === 'wall') {
        target = { kind: 'wall', wallId: c.id, segIndex: 0 };
        inferDstSeg = true;
      } else if (c.kind === 'wallSegment') target = { kind: 'wall', wallId: c.wallId, segIndex: c.segIndex };
      else if (c.kind === 'wallVertex') target = { kind: 'wallVertex', wallId: c.wallId, index: c.index };
      else if (c.kind === 'vertex') {
        const ends = coincidentEndpoints(get().model, c.point);
        if (ends.length) target = { kind: 'vertex', edgeId: ends[0].edgeId, field: ends[0].field };
      }
      if (
        target &&
        anchorIsPoint(target) === anchorIsPoint(glueSource) &&
        anchorKey(target) !== anchorKey(glueSource)
      ) {
        // Bind an *inferred* wall anchor to the baseline run nearest its partner's
        // line, so a multi-segment wall glues on the relevant run (not always seg
        // 0). An explicitly-picked run keeps its captured `segIndex`.
        const model = get().model;
        let src: Anchor = glueSource;
        let dst: Anchor = target;
        if (src.kind === 'wall' && glueSourceInferSeg) {
          const ref = anchorLine(model, dst);
          if (ref) src = { ...src, segIndex: nearestWallSegmentIndex(model, src.wallId, ref) };
        }
        if (dst.kind === 'wall' && inferDstSeg) {
          const ref = anchorLine(model, src);
          if (ref) dst = { ...dst, segIndex: nearestWallSegmentIndex(model, dst.wallId, ref) };
        }
        commit((m) => {
          createGlue(m, src, dst);
          return m;
        });
        set({ glueSource: null, glueSourceInferSeg: false, palette: null });
        return;
      }
      // Incompatible / unresolved pick (e.g. a click on a region's fill resolves
      // to a `face`, not its edge): leave the glue armed for another try but say
      // so — silently swallowing the click (and falling through to open some
      // other palette) reads as "glue not linking". Escape cancels.
      const point = anchorIsPoint(glueSource);
      get().setNotice(
        point
          ? 'Click a vertex to glue to — or press Esc to cancel.'
          : 'Click the edge or wall to glue to (on its line, not inside a fill) — or press Esc to cancel.',
      );
      return;
    }

    if (c.kind === 'edge') {
      // Edge honours the active modes, mirroring the old ActiveEdge click.
      if (reassign) {
        get().reassignTo(c.id);
        return;
      }
      if (linkSourceId && linkSourceId !== c.id) {
        if (linkMode === 'rigid') get().createRigidLink(linkSourceId, c.id);
        else get().createParallelLink(linkSourceId, c.id);
        return;
      }
      // Vertex ← edge gesture (v50): the armed corner takes this edge as its
      // reference.
      if (vertexLinkSource) {
        get().createVertexLink(c.id);
        return;
      }
      if (shiftKey) {
        get().toggleInSelection({ kind: 'edge', id: c.id }, { x: clientX, y: clientY });
        return;
      }
      get().openPalette({ kind: 'edge', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'openPath') {
      // A link / reassign / glue gesture is targeting an *edge*; a whole-path
      // pick isn't one, so leave the pending op intact (Tab reaches a segment).
      if (reassign || linkSourceId || vertexLinkSource || glueSource) return;
      // A standalone polyline acts as one unit: a click selects every edge of
      // the path (so move / rotate / delete treat it as a connected whole), and
      // Shift toggles the whole path in/out of the selection (all-or-nothing),
      // carrying any other selected objects forward like `toggleInSelection`.
      const s = get();
      const pathEdges = s.model.profiles[c.id]?.edgeIds ?? [];
      if (shiftKey) {
        const edges = new Set(s.selectedEdgeIds);
        const objects: SelectedRef[] = [...s.multiSelection];
        const has = (kind: SelectedKind, id: Id) => objects.some((r) => r.kind === kind && r.id === id);
        const carry = (kind: SelectedKind, id: Id | null) => {
          if (id && !has(kind, id)) objects.push({ kind, id });
        };
        for (const r of shiftCarriedRefs(s)) carry(r.kind, r.id);
        const allIn = pathEdges.length > 0 && pathEdges.every((id) => edges.has(id));
        for (const id of pathEdges) (allIn ? edges.delete(id) : edges.add(id));
        // Keep the action palette alive while Shift-building (same as
        // toggleInSelection): reopen it at the click while non-empty.
        const nonEmpty = edges.size > 0 || objects.length > 0;
        set({
          ...clearedSelection(),
          selectedEdgeIds: [...edges],
          multiSelection: objects,
          palette: nonEmpty ? { target: { kind: 'selection' }, x: clientX, y: clientY } : null,
        });
        return;
      }
      get().openPalette({ kind: 'openPath', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'vertex') {
      get().openPalette({ kind: 'vertex', point: c.point }, clientX, clientY);
      return;
    }
    if (c.kind === 'link') {
      get().openPalette({ kind: 'link', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'face') {
      if (shiftKey) {
        get().toggleInSelection({ kind: 'extrusion', id: c.id }, { x: clientX, y: clientY });
        return;
      }
      get().openPalette({ kind: 'face', id: c.id }, clientX, clientY);
      return;
    }
    // Shift adds a placed element to the selection (or takes it out), as it does
    // a wall or a solid; Move, Rotate, Mirror, Copy and Delete then carry it.
    if (
      shiftKey &&
      (c.kind === 'revolve' || c.kind === 'importedModel' || c.kind === 'stair' || c.kind === 'structural' ||
        c.kind === 'room' || c.kind === 'roof' || c.kind === 'railing' || c.kind === 'opening' || c.kind === 'freeform' || c.kind === 'plant' || c.kind === 'plantingArea' || c.kind === 'lamp')
    ) {
      get().toggleInSelection({ kind: c.kind, id: c.id }, { x: clientX, y: clientY });
      return;
    }
    if (c.kind === 'revolve') {
      // A plain click selects it and opens the generic selection palette (Move / Rotate / …).
      get().selectRevolve(c.id);
      get().openSelectionPalette(clientX, clientY);
      return;
    }
    if (c.kind === 'importedModel') {
      // Same single-select treatment as revolve.
      get().selectImportedModel(c.id);
      get().openSelectionPalette(clientX, clientY);
      return;
    }
    if (c.kind === 'sweep' || c.kind === 'loft') {
      // Not a multi-select kind: Shift falls through to a plain select.
      get().openPalette({ kind: c.kind, id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'filledRegion') {
      if (shiftKey) {
        get().toggleInSelection({ kind: 'filledRegion', id: c.id }, { x: clientX, y: clientY });
        return;
      }
      get().openPalette({ kind: 'filledRegion', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'wall') {
      if (shiftKey) {
        get().toggleInSelection({ kind: 'wall', id: c.id }, { x: clientX, y: clientY });
        return;
      }
      get().openPalette({ kind: 'wall', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'wallVertex') {
      // A wall node: its palette (Move / Add / Glue / Delete). openPalette reads
      // the wall selection first, so a Move carries only the selected walls on
      // the node (all of them when none is selected). Shift adds the wall to
      // the selection, like a shift-click on its run.
      if (shiftKey) {
        get().toggleInSelection({ kind: 'wall', id: c.wallId }, { x: clientX, y: clientY });
        return;
      }
      get().openPalette({ kind: 'wallVertex', wallId: c.wallId, index: c.index }, clientX, clientY);
      return;
    }
    if (c.kind === 'wallSegment') {
      // Shift extends selection at the whole-wall granularity (a run is not a
      // standalone selectable unit); a plain click opens the run's palette.
      if (shiftKey) {
        get().toggleInSelection({ kind: 'wall', id: c.wallId }, { x: clientX, y: clientY });
        return;
      }
      get().openPalette({ kind: 'wallSegment', wallId: c.wallId, segIndex: c.segIndex }, clientX, clientY);
      return;
    }
    // Layout-sheet picks: the drawing / boundary-edge / boundary-vertex
    // palettes (which also set `selectedDrawing`).
    if (c.kind === 'drawing') {
      get().openPalette({ kind: 'drawing', sheetId: c.sheetId, id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'drawingEdge') {
      get().openPalette({ kind: 'drawingEdge', sheetId: c.sheetId, id: c.id, index: c.index }, clientX, clientY);
      return;
    }
    if (c.kind === 'drawingVertex') {
      get().openPalette({ kind: 'drawingVertex', sheetId: c.sheetId, id: c.id, index: c.index }, clientX, clientY);
      return;
    }
    if (c.kind === 'stair') {
      get().openPalette({ kind: 'stair', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'beamEnd') {
      // Shift adds the beam to the selection, as a wall node adds its wall.
      if (shiftKey) get().toggleInSelection({ kind: 'structural', id: c.id }, { x: clientX, y: clientY });
      else {
        // Of the beams joined there, the one the user has selected leads: Alt moves that one alone.
        const picked = new Set(get().currentSelectionRefs().structuralIds ?? []);
        const lead = beamEndDragSet(get().model, c.id, c.end).find((e) => picked.has(e.id)) ?? c;
        get().openPalette({ kind: 'beamEnd', id: lead.id, end: lead.end }, clientX, clientY);
      }
      return;
    }
    if (c.kind === 'structural') {
      get().openPalette({ kind: 'structural', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'room') {
      get().openPalette({ kind: 'room', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'roof') {
      get().openPalette({ kind: 'roof', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'railing') {
      get().openPalette({ kind: 'railing', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'freeformFace') {
      // A face of the free form in edit: push/pull while that tool is armed, else its palette.
      get().pickFreeformFace(c.id, c.face, clientX, clientY);
      return;
    }
    if (c.kind === 'freeformEdge') {
      // An edge of the free form in edit: its move while the Move Edge tool is armed, else its palette.
      get().pickFreeformEdge(c.id, c.a, c.b, clientX, clientY);
      return;
    }
    if (c.kind === 'freeform') {
      // A plain click selects it and opens its palette (Edit / Move / Rotate / Mirror / Delete).
      get().openPalette({ kind: 'freeform', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'plant' || c.kind === 'lamp') {
      get().openPalette({ kind: c.kind, id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'plantingArea') {
      get().openPalette({ ...c }, clientX, clientY);
      return;
    }
    if (c.kind === 'opening') {
      get().openPalette({ kind: 'opening', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'planRegion') {
      // Not a multi-select kind: Shift falls through to a plain select.
      get().openPalette(
        {
          kind: 'planRegion',
          id: c.id,
          ...(c.edge !== undefined ? { edge: c.edge } : {}),
          ...(c.vertex !== undefined ? { vertex: c.vertex } : {}),
        },
        clientX,
        clientY,
      );
      return;
    }
    if (c.kind === 'reference') {
      // A DXF line, the boundary or the inside selects the whole underlay (values in
      // Properties, verbs on its palette); a boundary edge or corner opens its own
      // palette, the underlay staying selected (a plan region's pattern). Not a
      // multi-select kind: Shift falls through to a plain select.
      const part = c.ring === undefined ? {} : c.vertex !== undefined ? { ring: c.ring, vertex: c.vertex } : c.edge !== undefined ? { ring: c.ring, edge: c.edge } : {};
      get().openPalette({ kind: 'reference', id: c.refId, ...part }, clientX, clientY);
      return;
    }
    if (c.kind === 'terrain') {
      if (shiftKey) {
        get().toggleInSelection({ kind: 'terrain', id: c.id }, { x: clientX, y: clientY });
        return;
      }
      get().openPalette({ kind: 'terrain', id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'contour') {
      get().openPalette({ kind: 'contour', terrainId: c.terrainId, id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'contourVertex') {
      get().openPalette(
        { kind: 'contourVertex', terrainId: c.terrainId, contourId: c.contourId, index: c.index },
        clientX,
        clientY,
      );
      return;
    }
    if (c.kind === 'spot') {
      get().openPalette({ kind: 'spot', terrainId: c.terrainId, id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'region') {
      get().openPalette({ kind: 'region', terrainId: c.terrainId, id: c.id }, clientX, clientY);
      return;
    }
    if (c.kind === 'boundaryPoint') {
      get().openPalette({ kind: 'boundaryPoint', terrainId: c.terrainId, index: c.index }, clientX, clientY);
      return;
    }
    if (c.kind === 'boundaryEdge') {
      get().openPalette(
        { kind: 'boundaryEdge', terrainId: c.terrainId, index: c.index, ...(c.hole !== undefined ? { hole: c.hole } : {}) },
        clientX,
        clientY,
      );
      return;
    }
    if (c.kind === 'dimension' || c.kind === 'text' || c.kind === 'siteMark') {
      // Annotations select as a unit (like a text note): Shift extends the
      // multi-kind selection, a plain click selects + opens the action palette.
      if (shiftKey) {
        get().toggleInSelection({ kind: 'annotation', id: c.id }, { x: clientX, y: clientY });
        return;
      }
      get().selectAnnotation(c.id);
      get().openSelectionPalette(clientX, clientY);
      return;
    }
    // group
    if (shiftKey) {
      get().toggleInSelection({ kind: 'group', id: c.id }, { x: clientX, y: clientY });
      return;
    }
    get().openPalette({ kind: 'group', id: c.id }, clientX, clientY);
  },
});
