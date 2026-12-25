/**
 * Entity picking: given a cursor point, find every pickable element within a
 * snap radius and order them **most-specific-first** so a hover can highlight a
 * deterministic best guess and Tab can cycle from precise/small toward large.
 *
 * This is the pure, UI-agnostic core of the SketchUp-style "hover-pick" feature
 * The query respects editing-context roles
 * exactly like the renderers:
 *
 * - **Top level** (`activeGroupId === null`): ungrouped edges/vertices are
 *   `edge`/`vertex` candidates and ungrouped solids are `face` candidates; a
 *   closed group collapses to a single `group` candidate (its member faces +
 *   edges, baked to world).
 * - **Inside a group**: that group's member edges/vertices/faces are the
 *   candidates; everything else is excluded (rendered dimmed/inert).
 *
 * All geometry is compared in the **active editing frame**: `point` must already
 * be `worldToActive(cursor)`; grouped geometry is stored local, so it matches
 * directly, while a closed group's geometry is baked through its transform (at
 * top level the active frame is world).
 */

import { type SceneModel, type Id, type Edge, type Annotation, type LevelVisible, type StructuralMember, LEVEL_0_ID, isFreeOpening } from './types';
import { wallThickness, profileRing, projectPointToEdge, linkDimSegment, edgeIdsOnLevel, isShownOnLevel, buildLevelIndex, filledRegionRings, isTerrainHidden, isLayerHidden, hiddenLayerEdgeIds, isTextOnLevel, revolveSectionEdgeIdSet } from './model';
import { isArc, arcBounds, tessellateEdgePoints } from './geometry/arc';
// Type-only the other way round (renovation.ts imports `type PickCandidate`),
// so this value import creates no runtime cycle.
import { type RenoContext, isRenoHidden, renoHiddenProfileIds } from './renovation';
import { dimensionEndpoints, dimensionLineSegment, extrusionCentroid } from './annotation/measure';
import { annoShownInView, hostOf } from './annotation/viewHost';
import { siteMarkAnchor, siteMarkOnLevel, GRID_BUBBLE_MM, PIT_SIZE, DOWNPIPE_SIZE } from './site/siteMarks';
import { isKitAnno, kitAnnoOnLevel } from './annotation/annoKit';
import { resolvedWallPolys, pointInPolys, NODE_TOL } from './wall/junctions';
import { groupEdgeIds, groupedEdgeIdSet, groupEdgeIdsOnLevel, groupExtrusionIds, groupRevolveIds, groupFilledRegionIds, defMemberIds, isGroupHidden } from './group';
import { revolveFootprint } from './mesh/revolve';
import { importedFootprint } from './mesh/imported';
import { sweepFootprint, loftFootprint } from './mesh/sweepFootprint';
import { freeformPlanHit } from './mesh/freeform';
import { plantHit } from './planting/plan';
import { lampHit } from './lamp/plan';
import { plantingAreaHit } from './planting/areas';
import { plantingAreaM2 } from './planting/scatter';
import { applyTransform } from './geometry/transform';
import { type Vec2 } from './geometry/vec2';
import { pointInPolygon } from './geometry/pointInPolygon';
import { resolveStair } from './stairs/resolve';
import { stairStoreyRole } from './stairs/style';
import { resolveRoof } from './roofs/resolve';
import { roofPlanRing, roofsOnLevel } from './roofs/tool';
import { roofsForRoofPlan } from './roofs/roofPlan2d';
import { beamEndDragSet, structuralHit, structuralMembersOf, structuralOnStorey, structuralPlan } from './structural';
import { pointInRoom, roomLevelId, roomTagPoint, roomsOf } from './rooms';
import { railingHitDistance, railingOnStorey, railingsOf } from './railings';
import { openingsOfWall, openingQuad, doorSwings } from './wall/openings';
import { buildGrid, boundsOfSegment, type Grid } from './spatial/grid';
import { inAabb, segmentHitsBox, ringInRect } from './geometry/boxRule';
import { unitsInRect, type RectUnits } from './marqueeUnits';
import { annoStackOn, stackPosOf, stackRefPaintsArea } from './view/annoStack';
import { hiddenTextBoxEdgeIds, noteFrameBoundary, textBoxRing, type TextBoxFocus } from './text/textBox';

/**
 * Per-model edge spatial index (P1-T2), memoized by model identity. `commit()`
 * produces a new model object per edit, so the WeakMap key changes and the index
 * rebuilds lazily on the next query; between edits (every hover `pointermove`)
 * the same model object reuses the cached grid — replacing the old O(n)
 * `Object.values(edges)` scan with a near-cells query.
 */
const edgeIndexCache = new WeakMap<SceneModel, Grid<Id>>();

const edgeIndex = (m: SceneModel): Grid<Id> => {
  let g = edgeIndexCache.get(m);
  if (!g) {
    const items = Object.values(m.edges).map((e) => ({
      value: e.id,
      bounds: isArc(e.sweep) ? arcAabb(e) : boundsOfSegment(e.start, e.end),
    }));
    g = buildGrid(items);
    edgeIndexCache.set(m, g);
  }
  return g;
};

/**
 * A cheap "is this edge in the active editing context?" predicate (not an O(n)
 * Set of every edge): inside a group only its members count; at top level any
 * edge not in some group counts. The "grouped" set spans only grouped edges.
 */
const makeInContext = (m: SceneModel, activeGroupId: Id | null): ((id: Id) => boolean) => {
  if (activeGroupId !== null) {
    const ids = new Set(groupEdgeIds(m, activeGroupId));
    return (id) => ids.has(id);
  }
  const grouped = groupedEdgeIdSet(m);
  return (id) => !grouped.has(id);
};

/** An arc edge's AABB in the spatial-grid `Bounds` shape (bulge included). */
const arcAabb = (e: Edge): { minX: number; minY: number; maxX: number; maxY: number } => {
  const { min, max } = arcBounds(e.start, e.end, e.sweep!);
  return { minX: min[0], minY: min[1], maxX: max[0], maxY: max[1] };
};

/**
 * Marquee (box) selection via the spatial index (P1-T3): every active-context
 * edge whose segment intersects the axis-aligned box [min, max]. The grid
 * narrows to overlapping cells, then a precise segment-box test confirms each —
 * identical to the old O(n) `contextEdgeIds().filter`, but local.
 */
export const edgesInRect = (
  m: SceneModel,
  min: Vec2,
  max: Vec2,
  activeGroupId: Id | null,
  activeLevelId: Id | null = null,
  textBoxFocus: TextBoxFocus | null = null,
): Id[] => {
  const inContext = makeInContext(m, activeGroupId);
  // Per-level filter (P2-T5): at top level, box-select only the active storey.
  const levelEdges = activeGroupId === null && activeLevelId ? edgeIdsOnLevel(m, activeLevelId) : null;
  // An unframed text box outline (v112) is drawn, so boxed, only while it is in hand.
  const offBoxes = hiddenTextBoxEdgeIds(m, textBoxFocus);
  const rect = { minX: min[0], minY: min[1], maxX: max[0], maxY: max[1] };
  return edgeIndex(m)
    .query(rect)
    .filter((id) => {
      if (!inContext(id)) return false;
      if (levelEdges && !levelEdges.has(id)) return false;
      if (offBoxes.has(id)) return false;
      const e = m.edges[id];
      return e ? edgeInRect(e, min, max, 'crossing') : false;
    });
};

/**
 * How a marquee decides what counts as "inside" the box:
 *  - `crossing` — any object the box overlaps or crosses (touch select).
 *  - `window` — only objects whose geometry is *entirely* within the box.
 * The plan marquee maps drag direction to these (left→right = window,
 * right→left = crossing), mirroring AutoCAD.
 */
export type RectMode = 'crossing' | 'window';

/**
 * Every entity kind a plan marquee can box-select, grouped by kind. The
 * `RectUnits` lists (stairs, roofs, doors and windows, ...) are filled by
 * `unitsInRect` at the top level and may be absent on a hand-built value.
 */
export interface RectSelection extends RectUnits {
  edgeIds: Id[];
  groupIds: Id[];
  wallIds: Id[];
  extrusionIds: Id[];
  terrainIds: Id[];
  annotationIds: Id[];
}

/**
 * An edge under the active box rule, following the true curve of an arc edge:
 * its tessellated chain must be fully enclosed (window) / touched (crossing).
 * `transform` maps each chain point to world (a group's member edges).
 */
const edgeInRect = (
  e: Edge,
  min: Vec2,
  max: Vec2,
  mode: RectMode,
  transform?: (p: Vec2) => Vec2,
): boolean => {
  let pts = isArc(e.sweep) ? tessellateEdgePoints(e) : [e.start, e.end];
  if (transform) pts = pts.map(transform);
  if (mode === 'window') return pts.every((p) => inAabb(p, min, max));
  for (let i = 0; i + 1 < pts.length; i++) {
    if (segmentHitsBox(pts[i], pts[i + 1], min, max)) return true;
  }
  return false;
};

/** The world anchor a marquee tests an annotation against (its on-plan position). */
const annotationAnchor = (m: SceneModel, a: Annotation): Vec2 | null => {
  switch (a.kind) {
    case 'text':
    case 'tag':
    case 'schedule':
    case 'keynote':
    case 'legend':
    case 'revisionCloud':
    case 'elementTag':
    case 'spotLevel':
    case 'levelMarker':
      return [a.position[0], a.position[1]];
    case 'angleDim':
      return [a.vertex[0], a.vertex[1]];
    case 'levelDim':
      return a.points.length ? [a.h, a.points[0].v] : null;
    case 'area':
      return a.position ? [a.position[0], a.position[1]] : extrusionCentroid(m, a.extrusionId);
    case 'dimension': {
      const ends = dimensionEndpoints(m, a);
      return ends ? [(ends.a[0] + ends.b[0]) / 2, (ends.a[1] + ends.b[1]) / 2] : null;
    }
    case 'siteMark':
      return siteMarkAnchor(a);
  }
};

/**
 * Multi-kind marquee (box) selection: every selectable entity in the active
 * context whose geometry satisfies the box rule, grouped by kind. The same
 * world-geometry the hover-pick uses (`pickCandidatesAt`) drives the test, so a
 * box selects exactly the things a click could reach. At the top level groups,
 * walls, terrains, solids (faces) and text are box-selectable as whole units and
 * the per-storey filter applies; inside a group only that group's member edges
 * are eligible (matching the editing context). Groups and terrains on a hidden
 * layer (`hiddenLayerIds`) are excluded — a box can't select what isn't drawn.
 */
export const entitiesInRect = (
  m: SceneModel,
  min: Vec2,
  max: Vec2,
  mode: RectMode,
  activeGroupId: Id | null,
  activeLevelId: Id | null = null,
  hiddenLayerIds: Record<Id, boolean> = {},
  reno: RenoContext | null = null,
  viewId: Id | null = null,
  textBoxFocus: TextBoxFocus | null = null,
): RectSelection => {
  const out: RectSelection = {
    edgeIds: [],
    groupIds: [],
    wallIds: [],
    extrusionIds: [],
    terrainIds: [],
    annotationIds: [],
  };
  const topLevel = activeGroupId === null;
  const inContext = makeInContext(m, activeGroupId);
  const levelEdges = topLevel && activeLevelId ? edgeIdsOnLevel(m, activeLevelId) : null;
  const levelIndex = buildLevelIndex(m);
  const showsOn = (el: LevelVisible | undefined): boolean =>
    !topLevel || activeLevelId === null || (el != null && isShownOnLevel(el, activeLevelId, levelIndex));
  // Renovation-hidden elements are not drawn, so a box can't select them. Like
  // the level filter, this only applies in the top-level context.
  const renoCtx = topLevel ? reno : null;
  const renoHiddenProfiles = renoHiddenProfileIds(m, renoCtx);
  // Edges whose owning element (solid / polyline / filled region) is layer-hidden
  // are not drawn, so a box can't select them (top-level or group member alike).
  const hiddenEdges = hiddenLayerEdgeIds(m, hiddenLayerIds);
  // An unframed text box outline (v112) is drawn, so boxed, only while it is in hand.
  const offBoxes = hiddenTextBoxEdgeIds(m, textBoxFocus);

  // Edges (active context): the spatial index narrows to overlapping cells.
  const rect = { minX: min[0], minY: min[1], maxX: max[0], maxY: max[1] };
  for (const id of edgeIndex(m).query(rect)) {
    if (!inContext(id)) continue;
    if (levelEdges && !levelEdges.has(id)) continue;
    if (hiddenEdges.has(id) || offBoxes.has(id)) continue; // element on a hidden layer, or an unframed box
    const e = m.edges[id];
    if (!e) continue;
    if (renoHiddenProfiles && e.profileId && renoHiddenProfiles.has(e.profileId)) continue;
    if (edgeInRect(e, min, max, mode)) out.edgeIds.push(id);
  }

  if (!topLevel) return out; // grouped geometry: only member edges are box-selectable

  // Groups collapse to a single unit, tested against member edges baked to world.
  for (const g of Object.values(m.groups)) {
    if (isGroupHidden(g, hiddenLayerIds)) continue; // hidden → not drawn, not selectable
    if (isRenoHidden(g, renoCtx)) continue;
    const visEdgeIds = levelEdges
      ? groupEdgeIdsOnLevel(m, g.id, activeLevelId!)
      : groupEdgeIds(m, g.id);
    if (visEdgeIds.length === 0) continue;
    const memberHit = (id: Id): boolean => {
      const e = m.edges[id];
      if (!e) return false;
      return edgeInRect(e, min, max, mode, (p) => applyTransform(g.transform, p));
    };
    // window: the whole group must fall inside the box; crossing: any member.
    const hit = mode === 'window' ? visEdgeIds.every(memberHit) : visEdgeIds.some(memberHit);
    if (hit) out.groupIds.push(g.id);
  }

  // Top-level solids (faces), tested against their outer profile ring (world).
  for (const exId of topLevelExtrusionIds(m)) {
    if (!showsOn(m.extrusions[exId])) continue;
    if (isRenoHidden(m.extrusions[exId], renoCtx)) continue;
    if (isLayerHidden(m.extrusions[exId]?.layerId, hiddenLayerIds)) continue;
    const { outer } = extrusionRings(m, exId);
    if (outer.length >= 3 && ringInRect(outer, min, max, mode)) out.extrusionIds.push(exId);
  }

  // Walls, tested against their derived band outline.
  for (const w of Object.values(m.walls)) {
    if (!showsOn(w)) continue;
    if (isRenoHidden(w, renoCtx)) continue;
    if (isLayerHidden(w.layerId, hiddenLayerIds)) continue;
    // Every resolved piece (a wall cut at an X crossing has several): a window
    // needs all of them inside, a crossing box any one.
    const pieces = resolvedWallPolys(m, w.id).filter((p) => p.outer.length >= 3);
    if (pieces.length === 0) continue;
    const hit =
      mode === 'window'
        ? pieces.every((p) => ringInRect(p.outer, min, max, mode))
        : pieces.some((p) => ringInRect(p.outer, min, max, mode));
    if (hit) out.wallIds.push(w.id);
  }

  // Terrains, tested against their boundary ring (plan XY).
  for (const t of Object.values(m.terrains)) {
    if (isTerrainHidden(t, hiddenLayerIds)) continue; // hidden → not drawn, not selectable
    if (!showsOn(t)) continue;
    if (isRenoHidden(t, renoCtx)) continue;
    const ring = t.boundary.map((p) => [p[0], p[1]] as Vec2);
    if (ring.length >= 3 && ringInRect(ring, min, max, mode)) out.terrainIds.push(t.id);
  }

  // Annotations are point-anchored, so both rules reduce to "anchor in box".
  // Text notes respect their storey visibility (isTextOnLevel) like the render,
  // kit annotations, site marks and spot levels their own storey; other kinds
  // anchor to geometry that already carries its own level. An annotation on a
  // hidden layer is not drawn, so a box can't select it either.
  for (const a of Object.values(m.annotations)) {
    if (hostOf(a)) continue; // lives in a section or elevation view
    if (!annoShownInView(a, viewId)) continue; // bound to another plan view
    if (a.kind === 'text' && activeLevelId && !isTextOnLevel(a, activeLevelId, levelIndex)) continue;
    if (isKitAnno(a) && activeLevelId && !kitAnnoOnLevel(a, activeLevelId)) continue;
    if (a.kind === 'siteMark' && activeLevelId && !siteMarkOnLevel(a, activeLevelId)) continue;
    if (a.kind === 'spotLevel' && activeLevelId && a.levelId && a.levelId !== activeLevelId) continue;
    if ('layerId' in a && isLayerHidden(a.layerId, hiddenLayerIds)) continue;
    if (isRenoHidden(a, renoCtx)) continue;
    // A text box (v112) is tested by its outline, as a fill is.
    const box = a.kind === 'text' ? textBoxRing(m, a) : undefined;
    if (box) {
      if (ringInRect(box, min, max, mode)) out.annotationIds.push(a.id);
      continue;
    }
    const p = annotationAnchor(m, a);
    if (p && inAabb(p, min, max)) out.annotationIds.push(a.id);
  }

  // Lathe solids, imported models, fills, doors and windows, stairs, beams and
  // columns, rooms, roofs, railings and free forms (core/marqueeUnits.ts).
  return { ...out, ...unitsInRect(m, min, max, mode, { activeLevelId, hiddenLayerIds, reno: renoCtx }) };
};

/** A single pickable element under (or near) the cursor. */
export type PickCandidate =
  | { kind: 'vertex'; point: Vec2 }
  | { kind: 'edge'; id: Id }
  | { kind: 'openPath'; id: Id } // a standalone polyline selected as a whole (id = openPath profile id)
  | { kind: 'link'; id: Id }
  | { kind: 'face'; id: Id } // id = extrusion id (a solid selected by its face)
  | { kind: 'revolve'; id: Id } // a lathe solid selected by its plan footprint
  | { kind: 'importedModel'; id: Id } // an imported 3D model selected by its plan footprint (v61)
  | { kind: 'sweep'; id: Id } // a swept solid selected by its plan footprint (rail widened by the section)
  | { kind: 'loft'; id: Id } // a lofted solid selected by its plan footprint (hull of its sections)
  | { kind: 'freeform'; id: Id } // a free form (v119) selected as a unit: by its plan footprint, or by its body in 3D
  // One face of the free form being edited in place (3D only): `id` is the free form, `face` indexes its faces.
  | { kind: 'freeformFace'; id: Id; face: number }
  // One edge of the free form being edited in place (3D only): `a` < `b` index its vertices.
  | { kind: 'freeformEdge'; id: Id; a: number; b: number }
  | { kind: 'plant'; id: Id } // a plant (v124): by its trunk, crown outline or crown in plan, or by its body in 3D
  // A planting area (v124): by its outline (the corner `vertex`, the `edge` of
  // ring `ring`, or the area itself) or inside it; in 3D by its ground skin.
  | { kind: 'plantingArea'; id: Id; ring?: number; edge?: number; vertex?: number }
  | { kind: 'lamp'; id: Id } // a lamp (v126): by its symbol in plan, or its small body in 3D
  | { kind: 'filledRegion'; id: Id } // a 2D filled region selected by its fill/outline
  | { kind: 'wall'; id: Id } // a wall selected by its derived body (id = wall id)
  | { kind: 'wallSegment'; wallId: Id; segIndex: number } // one baseline run of a wall
  // A wall node: the shared end point of `wallIds` (one candidate per node);
  // `wallId` / `index` name the first wall end on it.
  | { kind: 'wallVertex'; wallId: Id; index: number; wallIds: Id[] }
  | { kind: 'group'; id: Id }
  | { kind: 'terrain'; id: Id } // a site mesh selected by its boundary/surface
  | { kind: 'boundaryPoint'; terrainId: Id; index: number } // a terrain boundary vertex
  | { kind: 'boundaryEdge'; terrainId: Id; index: number; hole?: number } // a segment of the boundary outline (or of hole rim `hole`)
  | { kind: 'contour'; terrainId: Id; id: Id } // a contour polyline on a terrain
  | { kind: 'contourVertex'; terrainId: Id; contourId: Id; index: number } // a vertex of a contour
  | { kind: 'spot'; terrainId: Id; id: Id } // a spot height on a terrain
  | { kind: 'region'; terrainId: Id; id: Id } // a material region on a terrain (picked by its outline)
  | { kind: 'dimension'; id: Id } // an associative dimension annotation, picked by its offset line
  | { kind: 'siteMark'; id: Id } // a site mark (v104): gradient, pit, downpipe, pipe or grid line, picked on its linework
  // A text note, picked inside its rendered glyph box. Merged in by the store
  // (`textNoteCandidatesAt`), since the box is measured by the renderer.
  | { kind: 'text'; id: Id }
  // A plan region (v73), picked by its outline, else its interior as a last
  // resort. On the outline it is three candidates: the corner under the cursor
  // (`vertex`), the nearest edge (`edge`) and the region itself (neither).
  | { kind: 'planRegion'; id: Id; edge?: number; vertex?: number }
  | { kind: 'stair'; id: Id } // a placed stair (v67), picked inside its plan footprint
  | { kind: 'structural'; id: Id } // a beam or column (v82), picked inside its plan outline or on its edge
  | { kind: 'beamEnd'; id: Id; end: 'start' | 'end' } // an end of a beam's reference line (one candidate per shared end)
  | { kind: 'room'; id: Id } // a room (v85), picked on its tag, else inside its outline as a last resort
  | { kind: 'roof'; id: Id } // a roof (v83), picked on or inside the outline its plan draws
  | { kind: 'railing'; id: Id } // a railing (v95), picked on or near its rail
  | { kind: 'opening'; id: Id } // a door / window, picked inside its rectangle in the wall band
  // An underlay (a PDF page, an image, a DXF). `index` >= 0 names a DXF
  // polyline (into the reference's prepared.polylines; the layer travels along
  // so the UI labels it without a store lookup); -1 is the underlay itself, or
  // a part of its boundary: `ring` (0 the outer, then the holes) with `edge` or
  // `vertex`, as a plan region's outline. Merged in by the store
  // (`underlayCandidatesAt`), not produced by `pickCandidatesAt`.
  | { kind: 'reference'; refId: Id; index: number; layer: string; ring?: number; edge?: number; vertex?: number }
  // Object-editor elevation picks (v57): a member projected into a Front/Side
  // elevation (its `face` tracks which half the cursor is over, for face links) and
  // a reference-plane datum line. Produced from `buildElevationScene`, not
  // `pickCandidatesAt`. `sameCandidate` compares by `id` so the tracked `face`
  // refreshes on move without breaking Tab.
  | { kind: 'elevMember'; id: Id; memberKind: 'extrusion' | 'revolve'; face: 'top' | 'bottom' }
  | { kind: 'datum'; id: Id }
  // Layout-sheet picks (P-layouts): a placed drawing (viewport) by its boundary
  // interior, one segment of its boundary polygon, or one of its corners.
  // Produced by `sheetPickCandidatesAt` (layout/drawings.ts), not `pickCandidatesAt`.
  | { kind: 'drawing'; sheetId: Id; id: Id }
  | { kind: 'drawingEdge'; sheetId: Id; id: Id; index: number }
  | { kind: 'drawingVertex'; sheetId: Id; id: Id; index: number };

/** A candidate plus its sort keys: lower `rank` = more specific; ties by `dist`. */
export interface RankedCandidate {
  candidate: PickCandidate;
  rank: number;
  dist: number;
}

/** Most-specific-first priority. Tab steps from precise/small toward large. */
const RANK: Record<PickCandidate['kind'], number> = {
  vertex: 0,
  spot: 0, // a spot height is a point: as specific as a vertex
  boundaryPoint: 0, // a boundary vertex is a point too
  contourVertex: 0, // a contour vertex is a point too (beats the contour line)
  // A standalone polyline is picked **whole-first** (like a wall): clicking any
  // segment selects the connected path, and Tab drills into a single `edge`. So
  // it out-ranks its own edges — the whole path is the no-Tab default — but a
  // vertex (a shared corner) is still more specific so it can be grabbed.
  openPath: 1,
  edge: 2,
  contour: 2, // a contour is a line: as specific as an edge
  boundaryEdge: 2, // a boundary outline segment is a line too
  region: 2, // a region is picked by its outline: line-like, so empty-area clicks still exit
  link: 3,
  face: 4,
  revolve: 4, // a lathe body's footprint is a large area: as broad as a face
  importedModel: 4, // an imported model's footprint is a large area: as broad as a face
  sweep: 4, // a swept body's footprint is a large area: as broad as a face
  loft: 4, // a lofted body's footprint is a large area: as broad as a face
  freeform: 4, // a free form's footprint is a large area: as broad as a face
  freeformFace: 4, // a face of the free form in edit (3D only)
  freeformEdge: 2, // an edge of the free form in edit (3D only): a line, as specific as an edge
  plant: 3, // a plant's trunk and crown outline are line-like; inside its crown it ranks with the faces
  lamp: 1, // a small symbol that hangs over everything: only a corner is more specific
  plantingArea: 3, // its outline is line-like; inside it ranks behind all that stands on it
  filledRegion: 4, // a 2D poché area is a large area: as broad as a face
  wall: 4, // a wall body is a large area: as broad as a face
  // A wall is picked **broad-first**, unlike a solid (edge-first): the body is
  // the resting default and Tab drills into a baseline run. So a `wallSegment`
  // shares the wall's rank rather than out-ranking it like an edge would — the
  // whole wall, pinned at dist 0 inside its band, stays the no-Tab pick.
  wallSegment: 4,
  // A wall node is a point: the default pick when the cursor is right on it
  // (within half the snap radius). Further out, up to the band corners, it is
  // pushed at WALL_NODE_TAB_RANK instead: behind the wall and its run, so it
  // never steals the wall's click but Tab reaches it.
  wallVertex: 0,
  terrain: 4, // the surface is a large area: as broad as a face
  // A dimension is a thin, offset line-annotation: rank it with links (line-like)
  // so it out-ranks broad areas but yields to precise edges/vertices under it.
  dimension: 3,
  // A site mark (v104) is line-like or a small symbol: ranked with dimensions.
  siteMark: 3,
  // A text note draws above every plan element and a click on it has always
  // selected it, so it is the resting pick under the cursor; Tab reaches the
  // wall / solid / edge beneath it (Dev Note dd63ce3b).
  text: 0,
  // A plan region's outline is a thin screen-only line: line-like, so near it
  // the region out-ranks the broad bodies (walls, solids) it crosses but yields
  // to edges / vertices. Its interior is pushed at PLAN_REGION_INTERIOR_RANK.
  planRegion: 3,
  // A stair sits on a slab or the terrain and is smaller than either, so inside
  // its footprint it is the resting pick ahead of those broad areas (a click on a
  // stair has always opened the stair); Tab reaches the slab beneath.
  stair: 3,
  // A beam or column is a slim body over slabs and under walls' reach: like a
  // stair it is the resting pick inside its outline ahead of the broad areas,
  // and Tab reaches what lies beneath.
  structural: 3,
  // A beam end is a point, like a wall node, and follows its rule: the default
  // pick right on it, else one Tab behind (WALL_NODE_TAB_RANK).
  beamEnd: 0,
  // A railing is a thin line on a stair or a slab edge: line-like, ahead of
  // the stair and the slab it stands on; edges and vertices still win.
  railing: 2.5,
  // A roof covers the whole house. Its outline often lies on a wall's outer
  // face (a gable verge, an eave with no overhang), so near the outline it
  // ranks behind wall and solid bodies and ahead of groups; inside it is pushed
  // at ROOF_INTERIOR_RANK, so a click inside takes the roof only over empty plan.
  roof: 4.5,
  // A door / window sits inside its wall and is smaller: the resting pick over
  // the wall body; Tab reaches the wall and its run.
  opening: 3,
  // A room tag is text on the plan: like a text note it is the resting pick
  // under the cursor. Inside the outline, away from the tag, a room is pushed
  // at ROOM_INTERIOR_RANK.
  room: 1,
  group: 5,
  reference: 6, // UNDERLAY_LINE_RANK: a DXF line ranks behind every model element
  datum: 2, // an elevation datum is a line: as specific as an edge
  elevMember: 4, // a projected member is a large area: as broad as a face
  // Sheet drawings mirror the fill-region family: corner (point) → boundary
  // segment (line) → the drawing itself (area).
  drawingVertex: 0,
  drawingEdge: 2,
  drawing: 4,
};

/**
 * Rank of a plan region picked by its **interior** (the cursor inside, off the
 * outline): below everything else, even DXF underlays, so a region only takes
 * the click when nothing else is under the cursor (and Tab still reaches it).
 */
export const PLAN_REGION_INTERIOR_RANK = 7;

/**
 * Rank of an underlay (a picture, a PDF page, a DXF) picked anywhere inside its
 * boundary: behind everything, plan-region interiors included, so a click over
 * a traced underlay selects it only where nothing else is under the cursor.
 */
export const UNDERLAY_IMAGE_RANK = 7.5;

/**
 * Rank of a DXF underlay line: behind every model element (groups and roof
 * interiors included), ahead of the room, plan-region and underlay interiors.
 */
export const UNDERLAY_LINE_RANK = RANK.reference;

/**
 * Ranks of an underlay's boundary parts, most specific first: a corner, an
 * edge, then the underlay picked by its boundary. Behind every model element
 * (roof interiors included), ahead of DXF lines and every area interior, so a
 * click on the boundary takes the part under the cursor and Tab steps corner,
 * edge, underlay.
 */
export const UNDERLAY_VERTEX_RANK = 5.6;
export const UNDERLAY_EDGE_RANK = 5.7;
export const UNDERLAY_OUTLINE_RANK = 5.8;

/**
 * Rank of a room picked by its interior (off its tag): behind every element
 * and underlay, so walls, slabs and furniture inside the room keep their
 * clicks; an empty spot of the room selects it.
 */
export const ROOM_INTERIOR_RANK = 6.5;

/**
 * Half-size of a room tag's pick box, in pick radii (the tag is drawn at a
 * constant screen size, as is the pick radius).
 */
export const ROOM_TAG_PICK = { halfWidth: 5, halfHeight: 3 } as const;

/**
 * Rank of a roof picked by its **interior** (inside the eave outline, off the
 * outline itself): behind walls, slabs, stairs and groups, ahead of DXF
 * underlays and plan-region interiors, so over empty plan the click selects
 * the roof and Tab reaches it everywhere inside.
 */
export const ROOF_INTERIOR_RANK = 5.5;

/**
 * Ranks of a plan region's corner and edge: just ahead of the region itself
 * (rank 3), so a click on the outline takes the part under the cursor and Tab
 * steps node, edge, region; model edges and vertices (ranks 0 to 2) still win.
 */
export const PLAN_REGION_NODE_RANK = 2.8;
export const PLAN_REGION_EDGE_RANK = 2.9;

/** Rank of a planting area picked by its inside where no terrain lies: behind the rooms, ahead of the plan regions. */
export const PLANTING_INTERIOR_RANK = 6.8;

/**
 * Rank and sort distance of a wall node picked from near it but not right on it
 * (the band corner area): the wall's rank with a hair of distance, so the wall
 * the cursor is inside (dist 0) stays the click and the node is the first Tab,
 * ahead of the other walls and baseline runs on the same node.
 */
export const WALL_NODE_TAB_RANK = 4;
export const WALL_NODE_TAB_DIST = 1e-3;

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Distance from point `p` to segment a→b (clamped to the segment ends). */
const distToSegment = (p: Vec2, a: Vec2, b: Vec2): number => {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const denom = abx * abx + aby * aby;
  if (denom === 0) return dist(p, a);
  let t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / denom;
  t = Math.max(0, Math.min(1, t));
  return dist(p, [a[0] + abx * t, a[1] + aby * t]);
};

/**
 * The pick candidates of one underlay from its boundary rings (world frame,
 * outer first, see `underlayRings`): on the boundary (within `radius`) the
 * corner under the cursor, the nearest edge and the underlay itself; inside
 * the outer ring and outside every hole, the underlay at UNDERLAY_IMAGE_RANK.
 */
export const underlayCandidatesAt = (refId: Id, rings: Vec2[][], point: Vec2, radius: number): RankedCandidate[] => {
  const outer = rings[0];
  if (!outer || outer.length < 3) return [];
  let edge: { ring: number; edge: number; d: number } | null = null;
  let vertex: { ring: number; vertex: number; d: number } | null = null;
  rings.forEach((ring, ri) => {
    for (let i = 0; i < ring.length; i++) {
      const d = distToSegment(point, ring[i], ring[(i + 1) % ring.length]);
      if (d <= radius && (!edge || d < edge.d)) edge = { ring: ri, edge: i, d };
      const dv = dist(point, ring[i]);
      if (dv <= radius && (!vertex || dv < vertex.d)) vertex = { ring: ri, vertex: i, d: dv };
    }
  });
  const bare = { kind: 'reference' as const, refId, index: -1, layer: '' };
  const e = edge as { ring: number; edge: number; d: number } | null;
  const v = vertex as { ring: number; vertex: number; d: number } | null;
  if (e) {
    const out: RankedCandidate[] = [];
    if (v) out.push({ candidate: { ...bare, ring: v.ring, vertex: v.vertex }, rank: UNDERLAY_VERTEX_RANK, dist: v.d });
    out.push({ candidate: { ...bare, ring: e.ring, edge: e.edge }, rank: UNDERLAY_EDGE_RANK, dist: e.d });
    out.push({ candidate: bare, rank: UNDERLAY_OUTLINE_RANK, dist: e.d });
    return out;
  }
  const inside = pointInPolygon(point, outer) && !rings.slice(1).some((h) => h.length >= 3 && pointInPolygon(point, h));
  return inside ? [{ candidate: bare, rank: UNDERLAY_IMAGE_RANK, dist: 0 }] : [];
};

/** Ring loops (outer, then each hole) for an extrusion's profiles. */
const extrusionRings = (m: SceneModel, exId: Id): { outer: Vec2[]; holes: Vec2[][] } => {
  const ex = m.extrusions[exId];
  if (!ex) return { outer: [], holes: [] };
  return {
    outer: profileRing(m, ex.outerProfileId),
    holes: ex.holeProfileIds.map((pid) => profileRing(m, pid)).filter((h) => h.length >= 3),
  };
};

/** True if `p` is inside the extrusion's solid area (outer profile minus holes). */
const pointInExtrusion = (m: SceneModel, exId: Id, p: Vec2): boolean => {
  const { outer, holes } = extrusionRings(m, exId);
  if (outer.length < 3 || !pointInPolygon(p, outer)) return false;
  return !holes.some((h) => pointInPolygon(p, h));
};

/** Extrusion ids that belong to no group (top-level solids). */
const topLevelExtrusionIds = (m: SceneModel): Id[] => {
  const grouped = new Set<Id>();
  for (const g of Object.values(m.groups)) for (const id of defMemberIds(m, g)) grouped.add(id);
  return Object.keys(m.extrusions).filter((id) => !grouped.has(id));
};

/** Filled-region ids that belong to no group (top-level poché areas). */
const topLevelFilledRegionIds = (m: SceneModel): Id[] => {
  const grouped = new Set<Id>();
  for (const g of Object.values(m.groups)) for (const id of defMemberIds(m, g)) grouped.add(id);
  return Object.keys(m.filledRegions).filter((id) => !grouped.has(id));
};

/** Revolve ids that belong to no group (top-level lathe solids). */
const topLevelRevolveIds = (m: SceneModel): Id[] => {
  const grouped = new Set<Id>();
  for (const g of Object.values(m.groups)) for (const id of defMemberIds(m, g)) grouped.add(id);
  return Object.keys(m.revolves).filter((id) => !grouped.has(id));
};

/**
 * Every pickable candidate within `radius` of `point` (active frame), ordered
 * most-specific-first then by distance. `point` is the cursor in the active
 * editing frame (`worldToActive(cursor)`); `radius` is in world units
 * (`snapTolerance / camera.zoom`). Returns an empty array when nothing is near.
 * `opts.roofPlan` (v87): the tile shows a roof plan, which draws no rooms,
 * stairs, beams, columns or openings, and draws the roofs of this storey and
 * the storeys below. The candidates follow what is drawn.
 * `opts.drawnIds`: with the plan cut on, the ids it draws on this storey
 * (snapVisibility `planCutDrawnIds`). The plan cut draws what stands in the
 * storey's view range, whichever storey it belongs to, so a placed solid
 * picked by its footprint (lathe solid, imported model, sweep, loft) is
 * offered where it is drawn (Dev Note 9f6660f6: a ground-storey tree raised
 * onto the terrain, cut on the garage plan).
 * `opts.freeformEditId`: the free form open for editing; nothing else picks.
 * `opts.structuralHidden`: beams and columns that do not pick (hidden or locked).
 */
export const pickCandidatesAt = (
  m: SceneModel,
  point: Vec2,
  radius: number,
  activeGroupId: Id | null,
  activeTerrainId: Id | null = null,
  activeLevelId: Id | null = null,
  opts: { roofPlan?: boolean; partsPlan?: 'ceiling' | 'footing' | null; viewId?: Id | null; drawnIds?: ReadonlySet<Id>; textBoxFocus?: TextBoxFocus | null; freeformEditId?: Id | null; structuralHidden?: (x: StructuralMember) => boolean } = {},
): RankedCandidate[] => {
  const roofPlan = opts.roofPlan === true;
  if (radius <= 0) return [];
  const out: RankedCandidate[] = [];
  const push = (candidate: PickCandidate, d: number) =>
    out.push({ candidate, rank: RANK[candidate.kind], dist: d });

  // A free form in edit owns the plan as it owns the 3D view (pick3d): only
  // that free form picks, where the plan draws it; the rest of the model does not.
  if (opts.freeformEditId != null) {
    const ff = m.freeforms?.[opts.freeformEditId];
    const shown =
      !!ff && (activeLevelId === null || isShownOnLevel(ff, activeLevelId, buildLevelIndex(m)) || !!opts.drawnIds?.has(ff.id));
    if (ff && shown && freeformPlanHit(ff, point, radius)) push({ kind: 'freeform', id: ff.id }, 0);
    return out;
  }

  // Inside a terrain editing context only that terrain's internals are pickable
  // (boundary points, contours, spots) — everything else is dimmed + inert.
  if (activeTerrainId) {
    const t = m.terrains[activeTerrainId];
    if (t) {
      t.boundary.forEach((p, index) => {
        const d = dist(point, [p[0], p[1]]);
        if (d <= radius) push({ kind: 'boundaryPoint', terrainId: t.id, index }, d);
      });
      // Boundary outline segments (closed loop): pickable so the outline can be
      // reached in the plan (pen / line type / vertex ops) — dev-note bug. One
      // candidate for the nearest segment; its vertices out-rank it as points.
      if (t.boundary.length >= 2) {
        let bBest: number | null = null;
        let bIndex = 0;
        for (let i = 0; i < t.boundary.length; i++) {
          const a: Vec2 = [t.boundary[i][0], t.boundary[i][1]];
          const b: Vec2 = [
            t.boundary[(i + 1) % t.boundary.length][0],
            t.boundary[(i + 1) % t.boundary.length][1],
          ];
          const d = distToSegment(point, a, b);
          if (d <= radius && (bBest === null || d < bBest)) {
            bBest = d;
            bIndex = i;
          }
        }
        if (bBest !== null) push({ kind: 'boundaryEdge', terrainId: t.id, index: bIndex }, bBest);
      }
      // Hole rims: same line-like pick as the outer boundary, tagged with the
      // hole index so the palette can offer "Delete hole".
      (t.holes ?? []).forEach((h, hi) => {
        if (h.length < 2) return;
        let hBest: number | null = null;
        let hIndex = 0;
        for (let i = 0; i < h.length; i++) {
          const a: Vec2 = [h[i][0], h[i][1]];
          const b: Vec2 = [h[(i + 1) % h.length][0], h[(i + 1) % h.length][1]];
          const d = distToSegment(point, a, b);
          if (d <= radius && (hBest === null || d < hBest)) {
            hBest = d;
            hIndex = i;
          }
        }
        if (hBest !== null) push({ kind: 'boundaryEdge', terrainId: t.id, index: hIndex, hole: hi }, hBest);
      });
      for (const sp of Object.values(t.points)) {
        const d = dist(point, [sp.position[0], sp.position[1]]);
        if (d <= radius) push({ kind: 'spot', terrainId: t.id, id: sp.id }, d);
      }
      for (const c of Object.values(t.contours)) {
        const pts = c.points;
        // Each contour vertex is a point candidate (out-ranks the contour line).
        pts.forEach((p, index) => {
          const d = dist(point, [p[0], p[1]]);
          if (d <= radius) push({ kind: 'contourVertex', terrainId: t.id, contourId: c.id, index }, d);
        });
        const segs = c.closed ? pts.length : pts.length - 1;
        let best: number | null = null;
        for (let i = 0; i < segs; i++) {
          const a: Vec2 = [pts[i][0], pts[i][1]];
          const b: Vec2 = [pts[(i + 1) % pts.length][0], pts[(i + 1) % pts.length][1]];
          const d = distToSegment(point, a, b);
          if (d <= radius && (best === null || d < best)) best = d;
        }
        if (best !== null) push({ kind: 'contour', terrainId: t.id, id: c.id }, best);
      }
      // Material regions are picked by their (closed) outline, like contours, so
      // clicking empty surface area still falls through to exit the context.
      for (const r of Object.values(t.regions ?? {})) {
        const pts = r.outline;
        if (pts.length < 3) continue;
        let best: number | null = null;
        for (let i = 0; i < pts.length; i++) {
          const d = distToSegment(point, pts[i], pts[(i + 1) % pts.length]);
          if (d <= radius && (best === null || d < best)) best = d;
        }
        if (best !== null) push({ kind: 'region', terrainId: t.id, id: r.id }, best);
      }
    }
    out.sort((x, y) => (x.rank !== y.rank ? x.rank - y.rank : x.dist - y.dist));
    return out;
  }

  const inContext = makeInContext(m, activeGroupId);

  // Per-level plan filter (P2-T5): at top level, only elements on the active
  // storey are pickable. Inside a group/terrain context the level filter is off
  // (you opened that one context). `null` activeLevelId = no filter.
  const topLevel = activeGroupId === null && activeTerrainId === null;
  const levelEdges = topLevel && activeLevelId ? edgeIdsOnLevel(m, activeLevelId) : null;
  const levelIndex = buildLevelIndex(m);
  const showsOn = (el: LevelVisible | undefined): boolean =>
    !topLevel || activeLevelId === null || (el != null && isShownOnLevel(el, activeLevelId, levelIndex));
  // A footprint-picked placed solid also shows where the plan cut draws it (see `opts.drawnIds`).
  const placedShows = (el: (LevelVisible & { id: Id }) | undefined): boolean =>
    showsOn(el) || (topLevel && el != null && !!opts.drawnIds?.has(el.id));

  // Vertices (coincident endpoints collapsed) + edges, scoped to the context.
  // Only edges spatially near the cursor can produce a candidate, so the grid
  // narrows the scan to a few cells; the context filter is applied after. A
  // vertex within `radius` is an endpoint of a near edge, so iterating the near
  // edges' endpoints covers every near vertex (identical results to the scan).
  const seenVerts: Vec2[] = [];
  // A standalone polyline collapses to one `openPath` candidate at its nearest
  // segment's distance, so a click selects the whole connected path (its edges
  // stay Tab-reachable for per-segment edits, mirroring wall ↔ wallSegment).
  const openPathDist = new Map<Id, number>();
  // An unframed text box outline (v112) picks only while its note or a part of it is selected.
  const offBoxes = hiddenTextBoxEdgeIds(m, opts.textBoxFocus);
  for (const id of edgeIndex(m).queryPoint(point, radius)) {
    if (!inContext(id)) continue;
    if (levelEdges && !levelEdges.has(id)) continue; // off the active storey
    if (offBoxes.has(id)) continue;
    const e = m.edges[id];
    if (!e) continue;
    for (const v of [e.start, e.end]) {
      if (seenVerts.some((q) => q[0] === v[0] && q[1] === v[1])) continue;
      seenVerts.push(v);
      const d = dist(point, v);
      if (d <= radius) push({ kind: 'vertex', point: [v[0], v[1]] }, d);
    }
    const proj = projectPointToEdge(e, point);
    const d = dist(point, proj.point);
    if (d <= radius) {
      push({ kind: 'edge', id }, d);
      const prof = e.profileId ? m.profiles[e.profileId] : undefined;
      if (prof?.type === 'openPath') {
        const prev = openPathDist.get(prof.id);
        if (prev === undefined || d < prev) openPathDist.set(prof.id, d);
      }
    }
  }
  for (const [pid, d] of openPathDist) push({ kind: 'openPath', id: pid }, d);

  // Links whose reference or dependent edge lives in the active context. A
  // revolve's section links are its definition's, edited in the revolve editor:
  // never offered in the plan it is placed in (Dev Note d026177b), and
  // LinkMarkers2D does not draw them there.
  const revolveEdges = Object.keys(m.revolves).length > 0 ? revolveSectionEdgeIdSet(m) : null;
  for (const link of Object.values(m.links)) {
    if (!inContext(link.referenceEdgeId) && !inContext(link.dependentEdgeId)) continue;
    if (revolveEdges && (revolveEdges.has(link.referenceEdgeId) || revolveEdges.has(link.dependentEdgeId))) continue;
    const segment = linkDimSegment(m, link);
    if (!segment) continue;
    const d = distToSegment(point, segment.p1, segment.p2);
    if (d <= radius) push({ kind: 'link', id: link.id }, d);
  }

  // Faces: active-context solids selected by clicking their fill. Inside a group
  // only its solid members have faces (open-path members have none).
  const activeGroup = activeGroupId ? m.groups[activeGroupId] : null;
  const faceExIds =
    activeGroupId === null
      ? topLevelExtrusionIds(m)
      : activeGroup
        ? groupExtrusionIds(m, activeGroup)
        : [];
  for (const exId of faceExIds) {
    if (!showsOn(m.extrusions[exId])) continue;
    if (pointInExtrusion(m, exId, point)) push({ kind: 'face', id: exId }, 0);
  }

  // Revolves: active-context lathe solids selected by clicking their plan
  // footprint (their only plan area — the section profile is a cross-section, not
  // a footprint). Inside a group, member footprints live in the group's local
  // frame, which is the frame `point` is already in here (mirrors the face pass).
  const revolveIds =
    activeGroupId === null ? topLevelRevolveIds(m) : activeGroup ? groupRevolveIds(m, activeGroup) : [];
  for (const rid of revolveIds) {
    const r = m.revolves[rid];
    if (!r || !placedShows(r)) continue; // layer/reno hidden → filtered downstream (hover `visible`)
    const ring = revolveFootprint(m, r);
    if (ring.length >= 3 && pointInPolygon(point, ring)) push({ kind: 'revolve', id: rid }, 0);
  }

  // Imported 3D models (v61): top-level only (never group members), selected by
  // their plan footprint — the convex hull of the oriented body, placed by the
  // record's rotation + position (mirrors the revolve pass).
  if (activeGroupId === null) {
    for (const im of Object.values(m.importedModels)) {
      if (!placedShows(im)) continue; // layer/reno hidden → filtered downstream (hover `visible`)
      const ring = importedFootprint(m, im);
      if (ring.length >= 3 && pointInPolygon(point, ring)) push({ kind: 'importedModel', id: im.id }, 0);
    }
  }

  // Sweeps and lofts (top level only; never group members): selected by their
  // plan footprint, like imported models. Their rail / section profiles stay
  // pickable on their own (edges and open paths out-rank a footprint).
  if (activeGroupId === null) {
    for (const sw of Object.values(m.sweeps)) {
      if (!placedShows(sw)) continue;
      const ring = sweepFootprint(m, sw);
      if (ring.length >= 3 && pointInPolygon(point, ring)) push({ kind: 'sweep', id: sw.id }, 0);
    }
    for (const lf of Object.values(m.lofts)) {
      if (!placedShows(lf)) continue;
      const ring = loftFootprint(m, lf);
      if (ring.length >= 3 && pointInPolygon(point, ring)) push({ kind: 'loft', id: lf.id }, 0);
    }
    // Free forms (v119): top level only, selected by the area the plan draws (Freeforms2D).
    for (const ff of Object.values(m.freeforms ?? {})) {
      if (!placedShows(ff)) continue;
      if (freeformPlanHit(ff, point, radius)) push({ kind: 'freeform', id: ff.id }, 0);
    }
  }

  // Closed groups (top level only) collapse to a single group candidate, tested
  // against their member geometry baked to world.
  if (activeGroupId === null) {
    for (const g of Object.values(m.groups)) {
      // Per-storey: only members visible on the active storey are pickable. Where
      // the group itself is shown (its own home/all/selective scope) its solid
      // fills count; on an "extra" storey it reaches only via a multi-storey
      // member, so just those edges are testable (no fill hit).
      const visEdgeIds = levelEdges ? groupEdgeIdsOnLevel(m, g.id, activeLevelId!) : groupEdgeIds(m, g.id);
      if (visEdgeIds.length === 0) continue;
      const groupShown = !levelEdges || isShownOnLevel(g, activeLevelId!, levelIndex);
      let best: number | null = null;
      // Inside any solid member's fill → a 0-distance hit (only where the group shows).
      if (groupShown) {
        for (const exId of groupExtrusionIds(m, g)) {
          const { outer, holes } = extrusionRings(m, exId);
          if (outer.length < 3) continue;
          const outerW = outer.map((p) => applyTransform(g.transform, p));
          const holesW = holes.map((h) => h.map((p) => applyTransform(g.transform, p)));
          if (pointInPolygon(point, outerW) && !holesW.some((h) => pointInPolygon(point, h))) {
            best = 0;
            break;
          }
        }
      }
      // Inside any revolve member's footprint (baked to world) → a 0-distance hit.
      if (groupShown && best !== 0) {
        for (const rid of groupRevolveIds(m, g)) {
          const ring = revolveFootprint(m, m.revolves[rid]);
          if (ring.length < 3) continue;
          const ringW = ring.map((p) => applyTransform(g.transform, p));
          if (pointInPolygon(point, ringW)) {
            best = 0;
            break;
          }
        }
      }
      // Inside any filled-region member's area → also a 0-distance group hit.
      if (groupShown && best !== 0) {
        for (const frId of groupFilledRegionIds(m, g)) {
          const { outer, holes } = filledRegionRings(m, frId);
          if (outer.length < 3) continue;
          const outerW = outer.map((p) => applyTransform(g.transform, p));
          const holesW = holes.map((h) => h.map((p) => applyTransform(g.transform, p)));
          if (pointInPolygon(point, outerW) && !holesW.some((h) => pointInPolygon(point, h))) {
            best = 0;
            break;
          }
        }
      }
      // Otherwise: near any visible member edge (solids *and* open paths), to world.
      if (best !== 0) {
        for (const id of visEdgeIds) {
          const e = m.edges[id];
          if (!e) continue;
          const a = applyTransform(g.transform, e.start);
          const b = applyTransform(g.transform, e.end);
          const d = distToSegment(point, a, b);
          if (d <= radius && (best === null || d < best)) best = d;
        }
      }
      if (best !== null) push({ kind: 'group', id: g.id }, best);
    }
  }

  // Walls at top level are a single pickable unit, tested against their derived
  // band outline (point inside the band, or near an outline edge). Like faces,
  // they only pick at top level + on the active storey.
  if (activeGroupId === null) {
    for (const w of Object.values(m.walls)) {
      if (!showsOn(w)) continue;
      const pieces = resolvedWallPolys(m, w.id).filter((p) => p.outer.length >= 3);
      if (pieces.length === 0) continue;
      // A door / window picks anywhere in its cut of the wall (which the band
      // pieces may leave open) and on a door's leaf line and swing arc, which
      // reach outside the band.
      let inCut = false;
      for (const o of openingsOfWall(m, w.id)) {
        const quad = openingQuad(m, o);
        if (quad && pointInPolygon(point, quad.corners)) {
          // A roof plan draws no openings: the cut picks the wall alone there.
          if (!roofPlan) push({ kind: 'opening', id: o.id }, 0);
          inCut = true;
          continue;
        }
        if (roofPlan) continue;
        // Each swinging leaf (one for a hinged door, two for a double): its line and arc.
        let d = Infinity;
        for (const sym of doorSwings(m, o)) {
          d = Math.min(d, distToSegment(point, sym.leaf[0], sym.leaf[1]));
          for (let i = 0; i + 1 < sym.arc.length; i++) d = Math.min(d, distToSegment(point, sym.arc[i], sym.arc[i + 1]));
        }
        if (d <= radius) push({ kind: 'opening', id: o.id }, d);
      }
      const inside = inCut || pointInPolys(point, pieces);
      if (inside) {
        push({ kind: 'wall', id: w.id }, 0);
      } else {
        let best: number | null = null;
        for (const ring of pieces.flatMap((p) => [p.outer, ...p.holes])) {
          for (let i = 0; i < ring.length; i++) {
            const d = distToSegment(point, ring[i], ring[(i + 1) % ring.length]);
            if (d <= radius && (best === null || d < best)) best = d;
          }
        }
        if (best === null) continue; // wall not under/near the cursor → no sub-parts
        push({ kind: 'wall', id: w.id }, best);
      }
      // The baseline run owning the cursor's slice of the band: a Tab drill-down
      // from the whole wall (the run, not the body, is what glue / insert /
      // push-pull act on). The centerline may sit on a face (left/right
      // justification) or mid-band (center) — either way the nearest run owns the
      // slice, so the segment is grabbable from anywhere on the visible body.
      if (w.baseline.length >= 2) {
        let segBest = Infinity;
        let segIndex = 0;
        for (let i = 0; i + 1 < w.baseline.length; i++) {
          const d = distToSegment(point, w.baseline[i], w.baseline[i + 1]);
          if (d < segBest) {
            segBest = d;
            segIndex = i;
          }
        }
        // Inside the band the run owns the slice even when its centerline is far;
        // outside, only when the run itself falls within the snap radius.
        if (inside || segBest <= radius) push({ kind: 'wallSegment', wallId: w.id, segIndex }, segBest);
      }
    }

    // Free doors and windows (v118): on their own storey, inside their depth
    // or on a door's leaf and arc. A roof plan draws none.
    if (!roofPlan) {
      for (const o of Object.values(m.openings ?? {})) {
        if (!isFreeOpening(o) || !showsOn(o)) continue;
        const quad = openingQuad(m, o);
        if (!quad) continue;
        if (pointInPolygon(point, quad.corners)) {
          push({ kind: 'opening', id: o.id }, 0);
          continue;
        }
        let d = Infinity;
        for (const sym of doorSwings(m, o)) {
          d = Math.min(d, distToSegment(point, sym.leaf[0], sym.leaf[1]));
          for (let i = 0; i + 1 < sym.arc.length; i++) d = Math.min(d, distToSegment(point, sym.arc[i], sym.arc[i + 1]));
        }
        // The jamb and depth lines of the frame pick too.
        for (let i = 0; i < 4; i++) d = Math.min(d, distToSegment(point, quad.corners[i], quad.corners[(i + 1) % 4]));
        if (d <= radius) push({ kind: 'opening', id: o.id }, d);
      }
    }

    // Wall nodes: one candidate per shared end point, carrying every wall on it.
    // Reachable from the band corners (a node sits on the baseline, up to about
    // 0.7 x the thickness from the corner of a mitred band), at least from the
    // snap radius; the default pick only within half the radius.
    const ends: { wallId: Id; index: number; p: Vec2; reach: number; d: number }[] = [];
    let maxReach = radius;
    for (const w of Object.values(m.walls)) {
      if (!showsOn(w) || w.baseline.length < 2) continue;
      const reach = Math.max(radius, 0.75 * wallThickness(m, w));
      if (reach > maxReach) maxReach = reach;
      const last = w.baseline.length - 1;
      for (const index of [0, last]) {
        const p: Vec2 = [w.baseline[index][0], w.baseline[index][1]];
        ends.push({ wallId: w.id, index, p, reach, d: dist(point, p) });
      }
    }
    const near = ends.filter((e) => e.d <= maxReach);
    const used = new Set<number>();
    for (let i = 0; i < near.length; i++) {
      if (used.has(i)) continue;
      const node = [near[i]];
      for (let j = i + 1; j < near.length; j++) {
        if (!used.has(j) && dist(near[i].p, near[j].p) <= NODE_TOL) {
          used.add(j);
          node.push(near[j]);
        }
      }
      const reach = Math.max(...node.map((e) => e.reach));
      const d = near[i].d;
      if (d > reach) continue;
      const wallIds = [...new Set(node.map((e) => e.wallId))];
      const candidate: PickCandidate = { kind: 'wallVertex', wallId: near[i].wallId, index: near[i].index, wallIds };
      if (d <= radius * 0.5) push(candidate, d);
      // Just behind the wall the cursor is inside (rank 4, dist 0) and ahead of
      // the other walls and runs on the node: one Tab reaches it.
      else out.push({ candidate, rank: WALL_NODE_TAB_RANK, dist: WALL_NODE_TAB_DIST });
    }
  }

  // Plants (v124), top level only: the trunk and the crown outline as lines,
  // the inside of a crown as an area. It is offered after every wall, solid and
  // group under the same point, so a crown never takes their click, and before
  // the terrain it stands on.
  if (activeGroupId === null) {
    const underGroup = out.some((c) => c.candidate.kind === 'group' && c.dist === 0);
    for (const p of Object.values(m.plants ?? {})) {
      if (!placedShows(p)) continue;
      const hit = plantHit(p, point, radius);
      if (hit === null) continue;
      if (hit === 'crown') out.push({ candidate: { kind: 'plant', id: p.id }, rank: underGroup ? RANK.group : RANK.face, dist: 0 });
      else push({ kind: 'plant', id: p.id }, hit);
    }
    // Lamps (v126): anywhere on their small symbol.
    for (const l of Object.values(m.lamps ?? {})) {
      const d = placedShows(l) ? lampHit(l, point, radius) : null;
      if (d !== null) push({ kind: 'lamp', id: l.id }, d);
    }
    // Planting areas (v124): the outline lists its parts as a plan region's
    // does. The inside goes just before the terrain below it, and where there is
    // no terrain behind the rooms. A smaller area lies over a larger one.
    const areas = Object.values(m.plantingAreas ?? {}).flatMap((a) => {
      const hit = placedShows(a) ? plantingAreaHit(a, point, radius) : null;
      return hit ? [{ a, hit }] : [];
    });
    if (areas.length > 1) areas.sort((x, y) => plantingAreaM2(x.a) - plantingAreaM2(y.a));
    const onTerrain = (): boolean =>
      Object.values(m.terrains).some((t) => showsOn(t) && t.boundary.length >= 3 && pointInPolygon(point, t.boundary.map((p): Vec2 => [p[0], p[1]])));
    const insideRank = areas.some((x) => x.hit.inside) ? (underGroup ? RANK.group : onTerrain() ? RANK.terrain : PLANTING_INTERIOR_RANK) : 0;
    for (const { a, hit } of areas) {
      if (hit.line !== null) {
        const part = { kind: 'plantingArea', id: a.id, ring: hit.ring } as const;
        if (hit.vertex !== null) out.push({ candidate: { ...part, vertex: hit.vertex }, rank: PLAN_REGION_NODE_RANK, dist: hit.vertexDist });
        out.push({ candidate: { ...part, edge: hit.edge }, rank: PLAN_REGION_EDGE_RANK, dist: hit.line });
        push({ kind: 'plantingArea', id: a.id }, hit.line);
      } else out.push({ candidate: { kind: 'plantingArea', id: a.id }, rank: insideRank, dist: 0 });
    }
  }

  // Terrains at top level collapse to a single pickable unit (like a closed
  // group): the surface inside the boundary, or near a boundary edge. Its
  // internals (boundary points / contours / spots) are only pickable once the
  // terrain is entered (handled above), which keeps top-level hover cheap.
  if (activeGroupId === null) {
    for (const t of Object.values(m.terrains)) {
      if (!showsOn(t)) continue;
      const ring = t.boundary.map((p) => [p[0], p[1]] as Vec2);
      if (ring.length < 3) continue;
      const holeRims = (t.holes ?? [])
        .filter((h) => h.length >= 3)
        .map((h) => h.map((p) => [p[0], p[1]] as Vec2));
      const inHole = holeRims.some((h) => pointInPolygon(point, h));
      if (pointInPolygon(point, ring) && !inHole) {
        push({ kind: 'terrain', id: t.id }, 0);
      } else {
        // Off the surface (outside, or inside a hole): near any rim still picks
        // the terrain, so a void's edge remains grabbable like the boundary.
        let best: number | null = null;
        for (const loop of [ring, ...holeRims]) {
          for (let i = 0; i < loop.length; i++) {
            const d = distToSegment(point, loop[i], loop[(i + 1) % loop.length]);
            if (d <= radius && (best === null || d < best)) best = d;
          }
        }
        if (best !== null) push({ kind: 'terrain', id: t.id }, best);
      }
    }
  }

  // Filled regions: a first-class 2D poché area picked by its fill (inside `outer`
  // minus `holes`) — like a face, but its own kind. Its outline edges + vertices
  // are real edges, picked as `edge`/`vertex` above, so Tab drills from the whole
  // region into an edge (mirroring face ↔ edge). At top level the ungrouped
  // regions on the active storey; inside an open group, that group's region
  // members (their geometry is local, matching `point`'s frame).
  {
    const frIds =
      activeGroupId === null
        ? topLevelFilledRegionIds(m)
        : activeGroup
          ? groupFilledRegionIds(m, activeGroup)
          : [];
    for (const frId of frIds) {
      const fr = m.filledRegions[frId];
      if (!fr) continue;
      if (activeGroupId === null && !showsOn(fr)) continue; // storey filter (top level only)
      const { outer, holes } = filledRegionRings(m, frId);
      if (outer.length < 3) continue;
      if (pointInPolygon(point, outer) && !holes.some((h) => pointInPolygon(point, h))) {
        push({ kind: 'filledRegion', id: frId }, 0);
      }
    }
  }

  // Plan regions (v73, top level only): the active storey's view-range areas.
  // Near the outline the region is a line-like candidate; inside it, it is a
  // last-resort area candidate so walls / solids inside it keep their clicks.
  if (topLevel) {
    for (const r of Object.values(m.planRegions ?? {})) {
      if (r.outline.length < 3) continue;
      if (activeLevelId !== null && r.levelId !== activeLevelId) continue;
      let best: number | null = null;
      let edge = -1;
      let vertex = -1;
      let vBest = radius;
      for (let i = 0; i < r.outline.length; i++) {
        const d = distToSegment(point, r.outline[i], r.outline[(i + 1) % r.outline.length]);
        if (d <= radius && (best === null || d < best)) {
          best = d;
          edge = i;
        }
        const dv = Math.hypot(point[0] - r.outline[i][0], point[1] - r.outline[i][1]);
        if (dv <= vBest) {
          vBest = dv;
          vertex = i;
        }
      }
      if (best !== null) {
        // On the outline the region lists its parts, most specific first: the
        // corner (when the cursor is on one), the edge, then the region itself.
        if (vertex >= 0)
          out.push({ candidate: { kind: 'planRegion', id: r.id, vertex }, rank: PLAN_REGION_NODE_RANK, dist: vBest });
        out.push({ candidate: { kind: 'planRegion', id: r.id, edge }, rank: PLAN_REGION_EDGE_RANK, dist: best });
        push({ kind: 'planRegion', id: r.id }, best);
      } else if (pointInPolygon(point, r.outline))
        out.push({ candidate: { kind: 'planRegion', id: r.id }, rank: PLAN_REGION_INTERIOR_RANK, dist: 0 });
    }
  }

  // Stairs (v67, top level only): the stairs drawn on the active storey (their
  // own, and the one they arrive at when their style shows them there), picked
  // inside the plan footprint Stairs2D draws, so a hover pre-highlights one and
  // Tab reaches it. The footprint is the whole flight on both storeys.
  if (topLevel && !roofPlan) {
    for (const s of Object.values(m.stairs ?? {})) {
      if (activeLevelId !== null && stairStoreyRole(m, s, activeLevelId) === null) continue;
      if (resolveStair(m, s).plan.footprint.some((r) => pointInPolygon(point, r))) push({ kind: 'stair', id: s.id }, 0);
    }
  }

  // Rooms (v85, top level only): the rooms of the active storey, on their tag
  // (a text-like pick), else inside their outline (last resort).
  if (topLevel && !roofPlan) {
    for (const r of roomsOf(m)) {
      if (activeLevelId !== null && roomLevelId(r) !== activeLevelId) continue;
      const t = roomTagPoint(m, r);
      const dx = Math.abs(point[0] - t[0]);
      const dy = Math.abs(point[1] - t[1]);
      if (dx <= radius * ROOM_TAG_PICK.halfWidth && dy <= radius * ROOM_TAG_PICK.halfHeight)
        push({ kind: 'room', id: r.id }, Math.hypot(dx, dy));
      else if (pointInRoom(m, r, point)) out.push({ candidate: { kind: 'room', id: r.id }, rank: ROOM_INTERIOR_RANK, dist: 0 });
    }
  }

  // Beams and columns (v82, top level only): the members of the active storey,
  // picked inside the plan outline Structural2D draws (dist 0, as a stair), or
  // within the snap radius of it, so a narrow beam seen from above is still easy
  // to hit. The hole of a hollow section is not the member.
  if (topLevel && !roofPlan) {
    const ends: { id: Id; end: 'start' | 'end'; d: number }[] = [];
    let onColumn = false;
    for (const x of structuralMembersOf(m)) {
      if (activeLevelId !== null && !structuralOnStorey(m, x, activeLevelId)) continue;
      if (opts.structuralHidden?.(x)) continue;
      const hit = structuralHit(m, x, point);
      if (hit && x.kind === 'column') onColumn = true;
      if (x.kind === 'beam') {
        for (const end of ['start', 'end'] as const) {
          const d = dist(point, [x[end][0], x[end][1]]);
          // Ends joined in a chain are one node: one candidate, which carries them all.
          if (d <= radius && !ends.some((e) => beamEndDragSet(m, e.id, e.end).some((o) => o.id === x.id && o.end === end))) ends.push({ id: x.id, end, d });
        }
      }
      if (hit) {
        push({ kind: 'structural', id: x.id }, 0);
        continue;
      }
      const plan = structuralPlan(m, x);
      if (!plan) continue;
      let best: number | null = null;
      for (const ring of plan.rings) {
        for (let i = 0; i < ring.length; i++) {
          const d = distToSegment(point, ring[i], ring[(i + 1) % ring.length]);
          if (d <= radius && (best === null || d < best)) best = d;
        }
      }
      if (best !== null) push({ kind: 'structural', id: x.id }, best);
    }
    for (const { id, end, d } of ends) {
      const candidate: PickCandidate = { kind: 'beamEnd', id, end };
      // A beam often ends on a column: there the column stays the click.
      if (d <= radius * 0.5 && !onColumn) push(candidate, d);
      else out.push({ candidate, rank: WALL_NODE_TAB_RANK, dist: WALL_NODE_TAB_DIST });
    }
  }

  // Roofs (v83, top level only): the roofs of the active storey, picked within
  // the snap radius of the outline Roofs2D draws (the eave outline, or the plate
  // line of a roof the solver refused) as a line, and inside it as a last-resort
  // area (ROOF_INTERIOR_RANK). A roof plan also draws the roofs of the storeys
  // below (roofsForRoofPlan), so those pick there too.
  if (topLevel) {
    const roofs = roofPlan && activeLevelId !== null ? roofsForRoofPlan(m, activeLevelId) : roofsOnLevel(m, activeLevelId);
    for (const r of roofs) {
      const ring = roofPlanRing(resolveRoof(m, r), r);
      if (ring.length < 3) continue;
      let best: number | null = null;
      for (let i = 0; i < ring.length; i++) {
        const d = distToSegment(point, ring[i], ring[(i + 1) % ring.length]);
        if (d <= radius && (best === null || d < best)) best = d;
      }
      if (best !== null) push({ kind: 'roof', id: r.id }, best);
      else if (pointInPolygon(point, ring)) out.push({ candidate: { kind: 'roof', id: r.id }, rank: ROOF_INTERIOR_RANK, dist: 0 });
    }
  }

  // Railings (v95, top level only): the railings of the active storey, picked
  // on their rail or within the snap radius of it.
  if (topLevel) {
    for (const r of railingsOf(m)) {
      if (activeLevelId !== null && !railingOnStorey(m, r, activeLevelId)) continue;
      const d = railingHitDistance(m, r, point, radius);
      if (d !== null) push({ kind: 'railing', id: r.id }, d);
    }
  }

  // Dimension annotations (top level only — they render in model space): picked
  // near their offset dimension line, so a hover pre-highlights it and Tab reaches
  // it like any other element. No level filter (dimensions aren't storey-bound);
  // one bound to another plan view is skipped, as it is not drawn there.
  if (topLevel) {
    for (const anno of Object.values(m.annotations)) {
      if (anno.kind !== 'dimension' || anno.hostViewId || !annoShownInView(anno, opts.viewId)) continue;
      const seg = dimensionLineSegment(m, anno);
      if (!seg) continue;
      const d = distToSegment(point, seg.a2, seg.b2);
      if (d <= radius) push({ kind: 'dimension', id: anno.id }, d);
    }
    // Site marks (v104): a pit or downpipe inside its symbol, a line mark on its
    // run, a grid line also on its bubbles (sized at the nominal 1:100).
    const lv = activeLevelId ?? LEVEL_0_ID;
    for (const anno of Object.values(m.annotations)) {
      if (anno.kind !== 'siteMark' || !siteMarkOnLevel(anno, lv) || !annoShownInView(anno, opts.viewId)) continue;
      const pts = anno.points;
      let best: number | null = null;
      if (anno.mark === 'pit' || anno.mark === 'downpipe') {
        const r = Math.max((anno.size ?? (anno.mark === 'pit' ? PIT_SIZE : DOWNPIPE_SIZE)) / 2, 150);
        const d = Math.max(0, Math.hypot(point[0] - pts[0][0], point[1] - pts[0][1]) - r);
        if (d <= radius) best = d;
      } else {
        for (let i = 1; i < pts.length; i++) {
          const d = distToSegment(point, pts[i - 1], pts[i]);
          if (d <= radius && (best === null || d < best)) best = d;
        }
        if (anno.mark === 'grid' && pts.length >= 2) {
          const L = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) || 1;
          const r = GRID_BUBBLE_MM * 100;
          for (const [e, sgn] of [[pts[0], -1], [pts[1], 1]] as const) {
            const c: Vec2 = [e[0] + ((pts[1][0] - pts[0][0]) / L) * r * sgn, e[1] + ((pts[1][1] - pts[0][1]) / L) * r * sgn];
            const d = Math.max(0, Math.hypot(point[0] - c[0], point[1] - c[1]) - r);
            if (d <= radius && (best === null || d < best)) best = d;
          }
        }
      }
      if (best !== null) push({ kind: 'siteMark', id: anno.id }, best);
    }
    // Spot levels (v94): picked near their cross, on their own storey.
    for (const anno of Object.values(m.annotations)) {
      if (anno.kind !== 'spotLevel' || !annoShownInView(anno, opts.viewId)) continue;
      if (activeLevelId && anno.levelId && anno.levelId !== activeLevelId) continue;
      const d = Math.hypot(point[0] - anno.position[0], point[1] - anno.position[1]);
      if (d <= radius) push({ kind: 'dimension', id: anno.id }, d);
    }
  }

  // A parts plan (v99) draws the storey's ceilings or footings, which a floor
  // plan leaves out: they pick as solids (a face) by their outline.
  if (topLevel && opts.partsPlan && activeLevelId !== null) {
    for (const ex of Object.values(m.extrusions)) {
      if (ex.part !== opts.partsPlan || (ex.levelId ?? 'level-0') !== activeLevelId) continue;
      const { outer, holes } = extrusionRings(m, ex.id);
      if (outer.length >= 3 && pointInPolygon(point, outer) && !holes.some((h) => pointInPolygon(point, h))) push({ kind: 'face', id: ex.id }, 0);
    }
  }

  sortRanked(m, out);
  return out;
};

/** A text note's rendered box: width and height in world mm, centred on its anchor, or on (cx, cy) in the note frame (a text box, v112). */
export type TextNoteBox = readonly [number, number] | readonly [number, number, number, number];

/**
 * Text-note candidates under `point` (top-level model space only, the caller
 * checks that). `boxes` holds each note's glyph box as the renderer measured it
 * (unrotated, centred on `position`); a note never laid out has no box and is
 * not pickable, matching what is on screen. Notes off `levelId` are skipped
 * (`isTextOnLevel`). Only a point inside the box hits (no snap halo, see below).
 * A text box (v112) hits inside its outline or on the text run on below it, and
 * ranks as a filled region: its outline's corners and edges come first, as a
 * fill's do.
 */
export const textNoteCandidatesAt = (
  m: SceneModel,
  point: Vec2,
  boxes: ReadonlyMap<Id, TextNoteBox>,
  levelId: Id,
  viewId: Id | null = null,
): RankedCandidate[] => {
  const out: RankedCandidate[] = [];
  if (boxes.size === 0) return out;
  const levelIndex = buildLevelIndex(m);
  for (const a of Object.values(m.annotations)) {
    if (a.kind !== 'text' || a.hostViewId || !annoShownInView(a, viewId)) continue;
    const box = boxes.get(a.id);
    if (!box || !isTextOnLevel(a, levelId, levelIndex)) continue;
    const dx = point[0] - a.position[0];
    const dy = point[1] - a.position[1];
    const r = -(a.rotation ?? 0);
    const lx = dx * Math.cos(r) - dy * Math.sin(r);
    const ly = dx * Math.sin(r) + dy * Math.cos(r);
    const gx = Math.max(0, Math.abs(lx - (box[2] ?? 0)) - box[0] / 2);
    const gy = Math.max(0, Math.abs(ly - (box[3] ?? 0)) - box[1] / 2);
    // Inside the box only: the note ranks above everything,
    // so a snap-range halo would steal the pick from an edge or wall line just
    // beside the note, which its click target (the box) never did.
    if (gx !== 0 || gy !== 0) continue;
    const ring = noteFrameBoundary(m, a, 1);
    if (!ring) {
      out.push({ candidate: { kind: 'text', id: a.id }, rank: RANK.text, dist: 0 });
      continue;
    }
    // A box: inside its outline, or in the overflow strip below it (the block's box under the outline).
    const low = Math.min(...ring.map((p) => p[1]));
    if (ly < low || pointInPolygon([lx, ly], ring)) out.push({ candidate: { kind: 'text', id: a.id }, rank: RANK.filledRegion, dist: 0 });
  }
  return out;
};

// ------------------------------------------------------------------ display order (v106)

const regionByProfile = new WeakMap<object, Map<Id, Id>>();
/** Filled region id by the id of its outer or hole profile. */
const regionOfProfile = (m: SceneModel, profileId: Id): Id | undefined => {
  let map = regionByProfile.get(m.filledRegions);
  if (!map) {
    map = new Map();
    for (const r of Object.values(m.filledRegions ?? {})) for (const pid of [r.outerProfileId, ...r.holeProfileIds]) map.set(pid, r.id);
    if (Object.isFrozen(m.filledRegions)) regionByProfile.set(m.filledRegions, map);
  }
  return map.get(profileId);
};

const noteByBoxProfile = new WeakMap<object, Map<Id, Id>>();
/** Text note id by the id of its box outline profile (v112). */
const noteOfBoxProfile = (m: SceneModel, profileId: Id): Id | undefined => {
  let map = noteByBoxProfile.get(m.annotations);
  if (!map) {
    map = new Map();
    for (const a of Object.values(m.annotations ?? {})) if (a.kind === 'text' && a.boxProfileId) map.set(a.boxProfileId, a.id);
    if (Object.isFrozen(m.annotations)) noteByBoxProfile.set(m.annotations, map);
  }
  return map.get(profileId);
};

/** The stack element a candidate picks ({@link stackRefKey}), or null (a model element, a vertex). */
export const stackKeyOfCandidate = (m: SceneModel, c: PickCandidate): string | null => {
  switch (c.kind) {
    case 'openPath':
      return `polyline:${c.id}`;
    case 'filledRegion':
      return `region:${c.id}`;
    case 'text':
      return `text:${c.id}`;
    case 'dimension':
      return `dimension:${c.id}`;
    case 'edge': {
      const pid = m.edges[c.id]?.profileId;
      if (!pid) return null;
      if (m.profiles[pid]?.type === 'openPath') return `polyline:${pid}`;
      const rid = regionOfProfile(m, pid);
      if (rid) return `region:${rid}`;
      // A text box's outline (v112) is part of its note.
      const nid = noteOfBoxProfile(m, pid);
      return nid ? `text:${nid}` : null;
    }
    default:
      return null;
  }
};

/**
 * The hover order: rank, then distance, then display order, front first
 * (v106). The building model sits at 0, so a filled region in front of the
 * walls wins a tie with a wall and one behind them loses it; of two
 * overlapping regions the one drawn on top comes first.
 */
export const compareRanked = (m: SceneModel): ((x: RankedCandidate, y: RankedCandidate) => number) => {
  const pos = stackPosOf(m);
  const posOf = (c: PickCandidate): number => {
    const k = stackKeyOfCandidate(m, c);
    return (k && pos.get(k)) || 0;
  };
  return (x, y) => x.rank - y.rank || x.dist - y.dist || posOf(y.candidate) - posOf(x.candidate);
};

/**
 * Sort hover candidates in place (v106): with a display order on, by
 * {@link compareRanked}. Without one, by rank and distance as before v106,
 * and then only the stacked elements of a tie trade places among themselves
 * (the later of two overlapping filled regions, drawn on top, first): a tie
 * with a model element keeps the order it was found in.
 */
export const sortRanked = (m: SceneModel, ranked: RankedCandidate[]): RankedCandidate[] => {
  if (annoStackOn(m)) return ranked.sort(compareRanked(m));
  ranked.sort((x, y) => x.rank - y.rank || x.dist - y.dist);
  const pos = stackPosOf(m);
  const posOf = (c: PickCandidate): number | undefined => {
    const k = stackKeyOfCandidate(m, c);
    return k ? pos.get(k) : undefined;
  };
  for (let i = 0; i < ranked.length; ) {
    let j = i + 1;
    while (j < ranked.length && ranked[j].rank === ranked[i].rank && ranked[j].dist === ranked[i].dist) j++;
    if (j - i > 1) {
      const at: number[] = [];
      const items: { r: RankedCandidate; p: number }[] = [];
      for (let k = i; k < j; k++) {
        const p = posOf(ranked[k].candidate);
        if (p !== undefined) {
          at.push(k);
          items.push({ r: ranked[k], p });
        }
      }
      if (items.length > 1) {
        items.sort((a, b) => b.p - a.p);
        at.forEach((k, n) => (ranked[k] = items[n].r));
      }
    }
    i = j;
  }
  return ranked;
};

/**
 * With a display order on (v106): when the cursor is inside an element that
 * paints an area (a filled region with a background, a text note with its
 * background on), every candidate drawn behind the front-most such element
 * moves to just after it. They stay in the Tab list, which then reads front
 * to back. A list without such an element is returned as is.
 */
export const occludeRanked = (m: SceneModel, ranked: RankedCandidate[]): RankedCandidate[] => {
  if (!annoStackOn(m) || ranked.length < 2) return ranked;
  const pos = stackPosOf(m);
  const posOf = (c: PickCandidate): number => {
    const k = stackKeyOfCandidate(m, c);
    return (k && pos.get(k)) || 0;
  };
  let frontPos = -Infinity;
  for (const r of ranked) {
    const c = r.candidate;
    const area =
      (c.kind === 'filledRegion' && stackRefPaintsArea(m, { kind: 'region', id: c.id })) ||
      (c.kind === 'text' && stackRefPaintsArea(m, { kind: 'text', id: c.id }));
    if (area) frontPos = Math.max(frontPos, posOf(c));
  }
  if (frontPos === -Infinity) return ranked;
  const behind = (r: RankedCandidate): boolean => posOf(r.candidate) < frontPos;
  // What is not behind keeps its order (the covering element first among it), then what is.
  return [...ranked.filter((r) => !behind(r)), ...ranked.filter(behind)];
};

/** True when two candidates refer to the same element (used to keep Tab index). */
export const sameCandidate = (a: PickCandidate, b: PickCandidate): boolean => {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'vertex' && b.kind === 'vertex')
    return a.point[0] === b.point[0] && a.point[1] === b.point[1];
  if (a.kind === 'reference' && b.kind === 'reference')
    return a.refId === b.refId && a.index === b.index && a.ring === b.ring && a.edge === b.edge && a.vertex === b.vertex;
  if (a.kind === 'boundaryPoint' && b.kind === 'boundaryPoint')
    return a.terrainId === b.terrainId && a.index === b.index;
  if (a.kind === 'boundaryEdge' && b.kind === 'boundaryEdge')
    return a.terrainId === b.terrainId && a.index === b.index && a.hole === b.hole;
  if (a.kind === 'contourVertex' && b.kind === 'contourVertex')
    return a.terrainId === b.terrainId && a.contourId === b.contourId && a.index === b.index;
  if (a.kind === 'wallSegment' && b.kind === 'wallSegment')
    return a.wallId === b.wallId && a.segIndex === b.segIndex;
  if (a.kind === 'wallVertex' && b.kind === 'wallVertex') return a.wallId === b.wallId && a.index === b.index;
  if (a.kind === 'beamEnd' && b.kind === 'beamEnd') return a.id === b.id && a.end === b.end;
  if (a.kind === 'planRegion' && b.kind === 'planRegion')
    return a.id === b.id && a.edge === b.edge && a.vertex === b.vertex;
  if (a.kind === 'plantingArea' && b.kind === 'plantingArea')
    return a.id === b.id && a.ring === b.ring && a.edge === b.edge && a.vertex === b.vertex;
  if (
    (a.kind === 'drawingEdge' && b.kind === 'drawingEdge') ||
    (a.kind === 'drawingVertex' && b.kind === 'drawingVertex')
  )
    return a.id === b.id && a.index === b.index;
  return 'id' in a && 'id' in b && a.id === b.id;
};
