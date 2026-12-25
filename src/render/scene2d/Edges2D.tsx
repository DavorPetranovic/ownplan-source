/**
 * Renders model edges as interactive 2D lines, organized by editing context.
 *
 * - The **active context** (top level) draws its at-rest linework **batched per
 *   pen bucket** (`BatchedAppearanceEdges`) — a handful of draw calls instead of
 *   two meshes per edge (the perf monitor measured the per-edge path at ~270
 *   draw calls ≈ 15fps pans on the demo project). Only edges that need per-edge
 *   state — selected, hovered, link-source, reassign candidates, a selected
 *   link's pair — mount an interactive `ActiveEdge`, drawn just above the batch
 *   as a highlight overlay. Plain clicks never needed per-edge meshes: hover-pick
 *   (PickOverlay → `updateHoverAt`) is geometric, and MarqueeOverlay's pointerup
 *   commits the hovered candidate ("click anywhere near it selects it").
 * - **Groups that are not open** batch the same way in the group's unit colour;
 *   click-select and double-click-open flow through the hover candidate
 *   (kind 'group') via MarqueeOverlay.
 * - An **open group's** own edges stay fully per-edge (`ActiveEdge`) — the set
 *   is small and every edge there is directly editable.
 * - When a group is open, everything outside it renders **dimmed + inert**
 *   (`BatchedDimmedEdges`) so the user edits one context at a time.
 * - **Reveal-hidden mode** falls back to fully per-edge rendering: it exists to
 *   show and pick individually-hidden edges (red), which the batch skips.
 */

import { useMemo } from 'react';
import { Line } from '@react-three/drei';
import type { ThreeEvent } from '@react-three/fiber';
import { type Edge, type SceneModel, type AppearanceView, type RenoContext, type Group, type Id, groupEdgeIds, groupEdgeIdsOnLevel, isGroupHidden, isRenoHidden, renoStyle, statusOf, edgeIdsOnLevel, hiddenLayerEdgeIds, eyeHiddenEdgeIds, terrainRegionEdgeIds, resolveAppearance, modelDashPattern, dashSegmentsAlongChain, tessellateEdgePoints, memberEdgeIds, drawsPlanSymbol } from '@core/index';
import { useStore } from '@state/store';
import { useTileLevelId, useTileView, useTileReveal } from '../tileContext';
import { useDisplayPrefs } from '@state/displayPrefs';
import { COLORS } from '../edgeStyle';
import { useRenoContext } from '../useRenoContext';
import { TransformedGroup } from './context';
import { BatchedAppearanceEdges, BatchedDimmedEdges, trueWeightLine } from './BatchedEdges';
import { usePlanZoom } from './usePlanZoom';
import { usePreselectedEdge } from './usePreselect';
import { usePlanCutOn } from './PlanCut2D';
import { groupedEdgeIdSet, hiddenTextBoxEdgeIds, solidProfileEdgeIds, textBoxOutlineEdgeIds, type StackItem } from '@core/index';
import { edgesUnderStairs, type StairCover } from '@core/index';
import { useStairCovers } from './stairCover2d';
import { useTextBoxFocus } from './useTextBoxFocus';
import { itemPlacement, stackHighlightZ, STACK_SUB, useAnnoStack, type StackPlacement } from './annoStack';

const Z = 0;

/** Reference / construction lines render in a bright pink so they never blend
 *  into the model linework or the background (v56). */
const CONSTRUCTION_COLOR = '#ff3ea5';

/** An edge's polyline (arc edges tessellated), lifted to render z. */
const edgePoints = (edge: Edge): [number, number, number][] =>
  tessellateEdgePoints(edge).map((p) => [p[0], p[1], Z] as [number, number, number]);

/**
 * An edge's chain expanded to the solid dash sub-segments of a model-mm
 * line-type `pattern` (drawn in `segments` mode); a solid/empty pattern returns
 * the chain's own segment pairs. The dash phase runs continuously along a
 * tessellated arc. Shared by the active-context and closed-group renderers so
 * line types render the same whether a group is open or closed (P7-T8).
 */
const edgeDashPoints = (edge: Edge, pattern: number[]): [number, number, number][] =>
  pattern.length >= 2
    ? dashSegmentsAlongChain(tessellateEdgePoints(edge), pattern).flatMap(
        ([f, t]) =>
          [
            [f[0], f[1], Z],
            [t[0], t[1], Z],
          ] as [number, number, number][],
      )
    : edgePoints(edge);

/** Fully interactive edge in the active editing context (top level or open group).
 *  `reno` is the active renovation filter (null inside an open group — D3).
 *  `z` lifts the edge above the batched at-rest linework when it's rendered as a
 *  highlight overlay (same geometry drawn by both — the offset avoids z-fights). */
const ActiveEdge = ({ edge, reno = null, z = 0 }: { edge: Edge; reno?: RenoContext | null; z?: number }) => {
  const model = useStore((s) => s.model);
  // Per-view hidden override (P4a): skip entirely, or ghost while revealing so
  // the edge can be picked and unhidden.
  const activeView = useTileView();
  const reveal = useTileReveal();
  const linkSourceId = useStore((s) => s.linkSourceId);
  const selectedEdgeIds = useStore((s) => s.selectedEdgeIds);
  const selectedLinkId = useStore((s) => s.selectedLinkId);
  const reassign = useStore((s) => s.reassign);
  const commitPick = useStore((s) => s.commitPick);
  const preselected = usePreselectedEdge(edge.id, edge.profileId);
  const lineWeightMode = useDisplayPrefs((s) => s.lineWeightMode);
  const planScale = useDisplayPrefs((s) => s.planScale);
  const zoom = usePlanZoom((s) => s.zoom);

  const selected = selectedEdgeIds.includes(edge.id);
  const isLinkSource = linkSourceId === edge.id;

  // Emphasise both edges of the currently selected link so the pair is visible.
  const selectedLink = selectedLinkId ? model.links[selectedLinkId] : undefined;
  const inSelectedLink =
    !!selectedLink &&
    (selectedLink.referenceEdgeId === edge.id || selectedLink.dependentEdgeId === edge.id);

  // During link reassignment the two split halves are the clickable candidates.
  const isCandidate = reassign != null && reassign.halfIds.includes(edge.id);

  // WYSIWYG base: the authored pen (colour + plotted weight + line type), P3-T5,
  // with the renovation filter folded in (status recolour / hide).
  // The line type's full multi-segment pattern is tessellated into real dash
  // sub-segments below (so dash-dot etc. render faithfully on screen, P7-T7).
  // A construction / reference line (v56) reads as a dashed muted datum, unless a
  // highlight state (below) overrides it.
  const isConstruction = !!(edge.profileId && model.profiles[edge.profileId]?.construction);
  const appearance = resolveAppearance(model, edge.id, activeView, reno);
  let color = appearance.color;
  // Selection / hover / link-source / reassign-candidate are a highlight pass on
  // top of the authored pen (role colours, not a replacement of the pen). A
  // candidate / pending-link edge gets a uniform dash affordance instead of its
  // own line type so the "in progress" state reads clearly.
  // The line type's dash lengths are paper-mm; scale them to model-mm by the
  // drawing scale (like the pen weight) so a `paper` line type's rhythm is
  // paper-true (P7-T25). The candidate/link affordance keeps a fixed model-mm dash.
  const pattern = isCandidate || isLinkSource ? [150, 100] : isConstruction ? [90, 60] : modelDashPattern(appearance.lineType, planScale);
  // Selection / hover recolour ONLY — the stroke keeps its true plotted weight
  // so the drawing stays a faithful representation while selected (dev-note bug:
  // the highlight used to bump the width to >=4px).
  if (selected || isLinkSource || isCandidate || inSelectedLink) {
    color = COLORS.selected;
  } else if (preselected) {
    color = COLORS.preselect;
  }
  // Reveal mode inverts the emphasis (dev-note): hidden elements stand out in
  // RED while everything still visible mutes to the dimmed-context grey.
  const ghost = appearance.hidden; // only reachable while revealing
  if (!selected && !preselected) {
    if (ghost) color = COLORS.danger;
    else if (isConstruction) color = CONSTRUCTION_COLOR; // dashed pink datum
    else if (reveal) color = COLORS.gridMajor;
  }

  // For a dashed line type, bake the dash rhythm into geometry (segments mode).
  // A ghosted (hidden, revealing) edge reads as a faint fixed dash.
  const ghostPattern = ghost ? [120, 80] : pattern;
  // Geometry identity must survive re-renders: drei's <Line> rebuilds (and
  // disposes) its underlying geometry whenever `points` changes identity, and a
  // zoom tick re-renders every edge (pen width tracks zoom via usePlanZoom).
  // Rebuilding every edge's geometry per tick is pure churn — zoom only needs
  // the lineWidth material uniform. Memo on the edge object (stable in the
  // store until that edge is edited) and the dash pattern's value key.
  // Hooks run before the hidden early-return below, unconditionally.
  const points = useMemo(() => edgePoints(edge), [edge]);
  const dashKey = ghostPattern.join();
  const visiblePoints = useMemo(
    () => edgeDashPoints(edge, dashKey ? dashKey.split(',').map(Number) : []),
    [edge, dashKey],
  );

  if (appearance.hidden && !reveal) return null;

  // Selection is decided by the pre-highlighted candidate, not by which element
  // received the click: clicking anywhere near here commits the hover pick.
  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    commitPick(e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
  };

  return (
    <group position={[0, 0, z]}>
      {/* Invisible wide line for easier hit-testing (always the full solid edge). */}
      <Line
        points={points}
        lineWidth={12}
        transparent
        opacity={0}
        onPointerDown={(e) => e.stopPropagation()} // claim the press so it isn't a marquee
        onClick={handleClick}
      />
      {/* At rest: true plotted weight at paper size in model units (scales with
          zoom like the geometry, P7-T20), or a flat 1px hairline in "Thin" display
          mode (P7-T21). Emphasis is a constant screen-px highlight so selection
          stays visible. */}
      <Line
        points={visiblePoints}
        segments={ghostPattern.length >= 2}
        color={color}
        {...(ghost || lineWeightMode === 'thin'
          ? { lineWidth: 1 }
          : isConstruction
            ? { lineWidth: 1.5 } // a datum, not model linework — fixed screen weight, no pen thickness
            : trueWeightLine(appearance.weight, planScale, zoom))}
      />
    </group>
  );
};

/** One edge of a closed (non-open) group: click selects the group, double-click opens it.
 *  `overrideColor` recolours the whole unit (the group's renovation override). */
const GroupEdge = ({ edge, groupId, overrideColor }: { edge: Edge; groupId: string; overrideColor?: string }) => {
  const model = useStore((s) => s.model);
  const activeView = useTileView();
  const reveal = useTileReveal();
  const commitPick = useStore((s) => s.commitPick);
  const enterGroup = useStore((s) => s.enterGroup);
  const lineWeightMode = useDisplayPrefs((s) => s.lineWeightMode);
  const planScale = useDisplayPrefs((s) => s.planScale);
  const zoom = usePlanZoom((s) => s.zoom);

  // Selection / hover state is carried by the group's outline frame (Groups2D)
  // and the members' soft fill wash (Faces2D) — NOT by repainting the member
  // linework. A polyline-heavy group flashing all-green/cyan drowned out what
  // was actually being picked (dev-note bug); members keep the closed-group
  // unit colour at their true weights in every state. A renovation override
  // recolours the unit as a whole (members' own status is ignored — D3).
  const color = overrideColor ?? COLORS.plain;
  // Render each member at its TRUE resolved pen weight + line type (P7-T20), so a
  // group's linework looks identical whether it's open (ActiveEdge) or closed —
  // only the unit colour differs. Was a flat 2.5px before, which made widths jump
  // on open/close.
  const appearance = resolveAppearance(model, edge.id, activeView);
  // Dash lengths are paper-mm → model-mm by the drawing scale (P7-T25), so a
  // closed group's line types read identically to the open (ActiveEdge) path.
  const pattern = modelDashPattern(appearance.lineType, planScale);
  // Same geometry-identity memoisation as ActiveEdge: a zoom tick re-renders
  // every member for pen-width tracking and must not rebuild Line geometry.
  const points = useMemo(() => edgePoints(edge), [edge]);
  const dashKey = pattern.join();
  const visiblePoints = useMemo(
    () => edgeDashPoints(edge, dashKey ? dashKey.split(',').map(Number) : []),
    [edge, dashKey],
  );
  if (appearance.hidden && !reveal) return null;
  // Reveal mode: hidden members read red, the rest mute (matches ActiveEdge).
  const groupColor = appearance.hidden ? COLORS.danger : reveal ? COLORS.gridMajor : color;

  return (
    <group>
      <Line
        points={points}
        lineWidth={12}
        transparent
        opacity={0}
        onPointerDown={(e) => e.stopPropagation()} // claim the press so it isn't a marquee
        onClick={(e) => {
          e.stopPropagation();
          commitPick(e.nativeEvent.shiftKey, e.nativeEvent.clientX, e.nativeEvent.clientY);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          enterGroup(groupId);
        }}
      />
      <Line
        points={visiblePoints}
        segments={pattern.length >= 2}
        color={groupColor}
        {...(lineWeightMode === 'thin' ? { lineWidth: 1 } : trueWeightLine(appearance.weight, planScale, zoom))}
      />
    </group>
  );
};

/** Overlay z for per-edge highlights drawn on top of the batched linework —
 *  above edges (0), below vertices (0.25). */
const HIGHLIGHT_Z = 0.02;

/**
 * A text box outline (v112) with no display order: at its note's height, over
 * the note's opaque background (Annotations2D, 0.288) and under its glyphs
 * (0.3), as print puts it after the note's fills. Its highlight just above.
 */
const TEXT_BOX_Z = 0.289;
const TEXT_BOX_HIGHLIGHT_Z = 0.2895;

/** A closed group's members as one batched set in the unit colour. Memoises its
 *  edge list so hover / selection re-renders of Edges2D never re-bucket. */
const ClosedGroupBatch = ({
  group,
  model,
  view,
  edgeIds,
  color,
  planScale,
  zoom,
  thin,
  covers,
}: {
  group: Group;
  model: SceneModel;
  view: AppearanceView | null;
  edgeIds: string[];
  color: string;
  planScale: number;
  zoom: number;
  thin: boolean;
  covers: StairCover[];
}) => {
  const idsKey = edgeIds.join();
  const edges = useMemo(
    () => edgesUnderStairs(model, edgeIds.map((id) => model.edges[id]).filter(Boolean) as Edge[], covers, group.transform),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idsKey stands in for edgeIds (array identity churns per render)
    [model, idsKey, covers, group.transform],
  );
  return (
    <TransformedGroup group={group}>
      <BatchedAppearanceEdges
        edges={edges}
        model={model}
        view={view}
        planScale={planScale}
        zoom={thin ? undefined : zoom}
        thin={thin}
        colorOverride={color}
      />
    </TransformedGroup>
  );
};

export const Edges2D = () => {
  const model = useStore((s) => s.model);
  const activeGroupId = useStore((s) => s.activeGroupId);
  const activeTerrainId = useStore((s) => s.activeTerrainId);
  const activeLevelId = useTileLevelId();
  const hiddenLayerIds = useStore((s) => s.hiddenLayerIds);
  const reveal = useTileReveal();
  const activeView = useTileView();
  // Per-edge state that promotes an edge out of the batch into an ActiveEdge
  // overlay. Each is a stable primitive/array so re-renders track real changes.
  const selectedEdgeIds = useStore((s) => s.selectedEdgeIds);
  const linkSourceId = useStore((s) => s.linkSourceId);
  const selectedLinkId = useStore((s) => s.selectedLinkId);
  const reassign = useStore((s) => s.reassign);
  // The hovered candidate as a primitive key ('' / 'e:<edgeId>' / 'p:<profileId>'),
  // so pointer moves that keep the same candidate don't re-render this tree.
  const hoverKey = useStore((s) => {
    const c = s.hover ? s.hover.candidates[s.hover.index] ?? null : null;
    return c?.kind === 'edge' ? `e:${c.id}` : c?.kind === 'openPath' ? `p:${c.id}` : '';
  });
  const lineWeightMode = useDisplayPrefs((s) => s.lineWeightMode);
  const planScale = useDisplayPrefs((s) => s.planScale);
  const zoom = usePlanZoom((s) => s.zoom);
  // Object Editor member focus (v60): the focused member's own edges keep the
  // normal active-context batch (still fully editable); every other top-level
  // edge drops into the dimmed batch, same look as a closed group's linework.
  const objectMemberFocus = useStore((s) => s.objectMemberFocus);
  // An unframed text box (v112): its outline leaves the resting linework and
  // draws as active edges only while the note or a part of it is selected.
  const textBoxFocus = useTextBoxFocus();
  const unframedBoxEdges = useMemo(() => hiddenTextBoxEdgeIds(model), [model]);
  const offBoxEdges = useMemo(() => hiddenTextBoxEdgeIds(model, textBoxFocus), [model, textBoxFocus]);
  // Every text box outline edge, framed or not: it draws at its note's height.
  const boxEdgeIds = useMemo(() => textBoxOutlineEdgeIds(model), [model]);

  // The model is the active context only at top level with no terrain open; while
  // a terrain is entered, all model geometry dims (you edit one context at a time).
  const modelActive = activeGroupId === null && activeTerrainId === null;
  // Renovation filter: top-level context only (suspended inside open contexts, D3).
  const reno = useRenoContext(!modelActive);

  const groups = Object.values(model.groups);
  // Edges whose owning element (solid / polyline / filled region) sits on a
  // hidden layer — dropped from both the top-level and the grouped linework, so a
  // per-element layer toggle hides members too. Empty when nothing is hidden.
  // The Navigator eye's element hides (UI-97) drop their linework the same way.
  const hiddenEdges = useMemo(() => {
    const set = hiddenLayerEdgeIds(model, hiddenLayerIds);
    for (const id of eyeHiddenEdgeIds(model, reno)) set.add(id);
    return set;
  }, [model, hiddenLayerIds, reno]);
  // Construction / reference-line edges (v56) render per-edge (dashed) rather than
  // in the solid batch, so they read as datums. Few in number, so no perf concern.
  const constructionIds = useMemo(() => {
    const ids = new Set<Id>();
    for (const p of Object.values(model.profiles))
      if (p.type === 'openPath' && p.construction) for (const e of p.edgeIds) ids.add(e);
    return ids;
  }, [model]);
  // Stable identity while the model doesn't change, so the batch never
  // re-buckets on hover / selection / zoom churn.
  const topLevel = useMemo(() => {
    // Stage 17: one set per groups/defs/members tables (an edge move keeps it).
    const groupedIds = groupedEdgeIdSet(model);
    const levelEdges = modelActive ? edgeIdsOnLevel(model, activeLevelId) : null;
    // The OPEN terrain's region outline edges are drawn by its interactive
    // RegionShape (the editing context) — drop them from the generic linework
    // so they aren't double-drawn dimmed underneath.
    const openTerrainRegionEdges = new Set<Id>();
    const openTerrain = activeTerrainId ? model.terrains[activeTerrainId] : null;
    if (openTerrain)
      for (const r of Object.values(openTerrain.regions ?? {}))
        for (const eid of terrainRegionEdgeIds(model, r)) openTerrainRegionEdges.add(eid);
    return Object.values(model.edges).filter(
      (e) =>
        !groupedIds.has(e.id) &&
        !hiddenEdges.has(e.id) &&
        !openTerrainRegionEdges.has(e.id) &&
        !constructionIds.has(e.id) &&
        !offBoxEdges.has(e.id) &&
        (!levelEdges || levelEdges.has(e.id)),
    );
  }, [model, modelActive, activeLevelId, activeTerrainId, hiddenEdges, constructionIds, offBoxEdges]);

  // The focused member's own edge ids (extrusion / filled-region / open path),
  // null when no member is focused. `memberEdgeIds` already covers all three.
  const focusedEdgeIds = useMemo(
    () => (objectMemberFocus ? new Set(memberEdgeIds(model, objectMemberFocus.memberId)) : null),
    [model, objectMemberFocus],
  );

  // Top-level construction edges (excluded from the batch above) — always drawn
  // per-edge so their dashed datum style shows. Same level / hidden filtering.
  const topLevelConstruction = useMemo(() => {
    if (!modelActive) return [] as Edge[];
    const levelEdges = edgeIdsOnLevel(model, activeLevelId);
    const grouped = groupedEdgeIdSet(model);
    return [...constructionIds]
      .filter((id) => !grouped.has(id) && !hiddenEdges.has(id) && (!levelEdges || levelEdges.has(id)))
      .map((id) => model.edges[id])
      .filter(Boolean) as Edge[];
  }, [model, modelActive, activeLevelId, hiddenEdges, constructionIds]);

  // Edges promoted to a per-edge ActiveEdge overlay (highlight / interaction
  // states the flat batch can't show). The batch still draws them underneath;
  // the overlay covers them at HIGHLIGHT_Z.
  const specialIds = useMemo(() => {
    const ids = new Set<string>(selectedEdgeIds);
    if (linkSourceId) ids.add(linkSourceId);
    if (reassign) for (const id of reassign.halfIds) ids.add(id);
    const link = selectedLinkId ? model.links[selectedLinkId] : undefined;
    if (link) {
      ids.add(link.referenceEdgeId);
      ids.add(link.dependentEdgeId);
    }
    if (hoverKey.startsWith('e:')) ids.add(hoverKey.slice(2));
    else if (hoverKey.startsWith('p:'))
      for (const id of model.profiles[hoverKey.slice(2)]?.edgeIds ?? []) ids.add(id);
    return ids;
  }, [selectedEdgeIds, linkSourceId, reassign, selectedLinkId, hoverKey, model]);

  const thin = lineWeightMode === 'thin';

  // Plan cut (v73): a solid's outline edges stand down at rest (the cut draws
  // the real plan); highlight overlays (selected, hovered, links) still draw,
  // and picking is geometric, so editing is unaffected.
  const planCut = usePlanCutOn();
  const solidEdges = useMemo(
    () => (planCut ? solidProfileEdgeIds(model, (ex) => !!renoStyle(statusOf(ex), reno)) : null),
    [planCut, model, reno],
  );
  // At rest a stair hides the outlines of the floor under it; a highlighted edge still draws whole.
  const covers = useStairCovers(modelActive && !reveal);
  const restTopLevel = useMemo(
    () => edgesUnderStairs(model, topLevel.filter((e) => !solidEdges?.has(e.id) && !unframedBoxEdges.has(e.id)), covers),
    [model, topLevel, solidEdges, unframedBoxEdges, covers],
  );
  // The outline of an unframed box in hand: active edges (the highlighted ones draw below anyway).
  const liveBoxEdges = useMemo(
    () => (unframedBoxEdges.size ? topLevel.filter((e) => unframedBoxEdges.has(e.id) && !specialIds.has(e.id)) : []),
    [topLevel, unframedBoxEdges, specialIds],
  );

  // A display order (v106): the outlines of stacked polylines, filled regions
  // and text boxes (v112) leave the plain batch and draw per stack slot, at their place.
  const stack = useAnnoStack();
  const stacked = useMemo(() => {
    if (!stack) return null;
    const itemOf = new Map<Id, StackItem>();
    for (const it of stack.values()) {
      const pids =
        it.ref.kind === 'polyline'
          ? [it.ref.id]
          : it.ref.kind === 'region'
            ? (() => {
                const r = model.filledRegions[it.ref.id];
                return r ? [r.outerProfileId, ...r.holeProfileIds] : [];
              })()
            : it.ref.kind === 'text'
              ? (() => {
                  const a = model.annotations[it.ref.id];
                  return a?.kind === 'text' && a.boxProfileId ? [a.boxProfileId] : [];
                })()
              : [];
      for (const pid of pids) for (const eid of model.profiles[pid]?.edgeIds ?? []) itemOf.set(eid, it);
    }
    const slots = new Map<string, { place: StackPlacement; edges: Edge[] }>();
    const rest: Edge[] = [];
    for (const e of restTopLevel) {
      const it = itemOf.get(e.id);
      if (!it) {
        rest.push(e);
        continue;
      }
      const key = `${it.tier}:${it.slot}`;
      let s = slots.get(key);
      if (!s) slots.set(key, (s = { place: itemPlacement(it, STACK_SUB.top), edges: [] }));
      s.edges.push(e);
    }
    return { itemOf, rest, slots: [...slots.entries()] };
  }, [stack, restTopLevel, model]);
  // No display order: the framed text box outlines leave the plain batch for their notes' height.
  const plainBoxes = useMemo(() => {
    if (stack || !boxEdgeIds.size) return null;
    const rest: Edge[] = [];
    const boxes: Edge[] = [];
    for (const e of restTopLevel) (boxEdgeIds.has(e.id) ? boxes : rest).push(e);
    return { rest, boxes };
  }, [stack, boxEdgeIds, restTopLevel]);
  // A stacked outline's highlight draws just over its own tier, or its own line would hide it;
  // a text box outline's over its note's background.
  const highlightZ = (id: Id): number => {
    const it = stacked?.itemOf.get(id);
    if (it) return stackHighlightZ(it.tier);
    return !stacked && boxEdgeIds.has(id) ? TEXT_BOX_HIGHLIGHT_Z : HIGHLIGHT_Z;
  };

  return (
    <>
      {/* Top-level (ungrouped) edges: batched at-rest linework + per-edge
          highlight overlays at top level; dimmed inside a context. Reveal mode
          needs every edge individually (hidden ones draw red + pickable). */}
      {modelActive ? (
        reveal ? (
          topLevel.map((e) => <ActiveEdge key={e.id} edge={e} reno={reno} />)
        ) : focusedEdgeIds ? (
          <>
            <BatchedDimmedEdges edges={topLevel.filter((e) => !focusedEdgeIds.has(e.id))} />
            <BatchedAppearanceEdges
              edges={topLevel.filter((e) => focusedEdgeIds.has(e.id))}
              model={model}
              view={activeView}
              planScale={planScale}
              reno={reno}
              zoom={thin ? undefined : zoom}
              thin={thin}
            />
            {topLevel
              .filter((e) => focusedEdgeIds.has(e.id) && specialIds.has(e.id))
              .map((e) => (
                <ActiveEdge key={e.id} edge={e} reno={reno} z={HIGHLIGHT_Z} />
              ))}
          </>
        ) : (
          <>
            <BatchedAppearanceEdges
              edges={stacked ? stacked.rest : plainBoxes ? plainBoxes.rest : restTopLevel}
              model={model}
              view={activeView}
              planScale={planScale}
              reno={reno}
              zoom={thin ? undefined : zoom}
              thin={thin}
            />
            {plainBoxes && plainBoxes.boxes.length > 0 && (
              <group position={[0, 0, TEXT_BOX_Z]}>
                <BatchedAppearanceEdges
                  edges={plainBoxes.boxes}
                  model={model}
                  view={activeView}
                  planScale={planScale}
                  reno={reno}
                  zoom={thin ? undefined : zoom}
                  thin={thin}
                />
              </group>
            )}
            {stacked?.slots.map(([key, s]) => (
              <group key={key} position={[0, 0, s.place.z]}>
                <BatchedAppearanceEdges
                  edges={s.edges}
                  model={model}
                  view={activeView}
                  planScale={planScale}
                  reno={reno}
                  zoom={thin ? undefined : zoom}
                  thin={thin}
                  renderOrder={s.place.renderOrder}
                />
              </group>
            ))}
            {topLevel
              .filter((e) => specialIds.has(e.id))
              .map((e) => (
                <ActiveEdge key={e.id} edge={e} reno={reno} z={highlightZ(e.id)} />
              ))}
            {liveBoxEdges.map((e) => (
              <ActiveEdge key={e.id} edge={e} reno={reno} z={highlightZ(e.id)} />
            ))}
          </>
        )
      ) : (
        <BatchedDimmedEdges edges={restTopLevel} />
      )}

      {/* Construction / reference lines: always per-edge so their dashed datum
          style renders (they're excluded from the solid batch above). */}
      {modelActive && topLevelConstruction.map((e) => <ActiveEdge key={e.id} edge={e} reno={reno} />)}

      {/* Each group's edges, wrapped in the group transform. Hidden-layer groups
          are skipped entirely (not rendered, not pickable); so are groups whose
          renovation status the active filter hides. */}
      {groups.map((g) => {
        if (isGroupHidden(g, hiddenLayerIds)) return null;
        if (isRenoHidden(g, reno)) return null;
        // A status override recolours the closed unit's linework as a whole.
        const renoColor = renoStyle(statusOf(g), reno)?.color;
        const isOpen = g.id === activeGroupId;
        // A closed object with its own plan symbol draws that instead (PlanSymbols2D, v90).
        if (!isOpen && drawsPlanSymbol(g)) return null;
        // Per-storey plan filter (top level only): a closed group shows on its
        // home storey, plus any storey where a multi-storey member (an 'all'-scope
        // polyline) lives — and there only those members render. Inside the open
        // group / a dimmed context the filter is off (you edit one context).
        let edgeIds: string[];
        if (isOpen || !modelActive) {
          edgeIds = groupEdgeIds(model, g.id);
        } else {
          edgeIds = groupEdgeIdsOnLevel(model, g.id, activeLevelId);
          if (edgeIds.length === 0) return null; // group not shown on this storey
        }
        // Drop members on a hidden layer (a member can carry its own layer,
        // independent of the group). If that empties the group, render nothing.
        if (hiddenEdges.size > 0) {
          edgeIds = edgeIds.filter((id) => !hiddenEdges.has(id));
          if (edgeIds.length === 0) return null;
        }
        // Closed group at top level: one batched set in the unit colour — select
        // and open flow through the hover candidate (MarqueeOverlay), so no
        // per-edge meshes. Reveal mode keeps per-edge GroupEdge (red hidden).
        if (!isOpen && modelActive && !reveal) {
          if (solidEdges && !renoColor) {
            edgeIds = edgeIds.filter((id) => !solidEdges.has(id));
            if (edgeIds.length === 0) return null;
          }
          return (
            <ClosedGroupBatch
              key={g.id}
              group={g}
              model={model}
              view={activeView}
              edgeIds={edgeIds}
              color={renoColor ?? COLORS.plain}
              planScale={planScale}
              zoom={zoom}
              thin={thin}
              covers={covers}
            />
          );
        }
        const edges = edgeIds.map((id) => model.edges[id]).filter(Boolean) as Edge[];
        return (
          <TransformedGroup key={g.id} group={g}>
            {isOpen
              ? edges.map((e) => <ActiveEdge key={e.id} edge={e} />)
              : modelActive
                ? edges.map((e) => <GroupEdge key={e.id} edge={e} groupId={g.id} overrideColor={renoColor} />)
                : <BatchedDimmedEdges edges={edges} />}
          </TransformedGroup>
        );
      })}
    </>
  );
};
