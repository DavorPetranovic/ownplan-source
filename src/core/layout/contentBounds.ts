/**
 * Bounds of what a plan prints on one storey. The walk mirrors the sheet
 * renderers' plan pass (edges incl. arc reach, walls, terrains, stairs,
 * structure, annotations), so a frame sized from it hugs what draws inside.
 */
import type { Id, SceneModel, View } from '../types';
import { isFreeOpening } from '../types';
import { openingQuad } from '../wall/openings';
import { type Vec2 } from '../geometry/vec2';
import { edgeIdsOnLevel, buildLevelIndex, isShownOnLevel } from '../model';
import { hiddenTextBoxEdgeIds } from '../text/textBox';
import { groupEdgeIds, groupEdgeIdsOnLevel } from '../group';
import { applyTransform, type Transform } from '../geometry/transform';
import { isArc, arcBounds } from '../geometry/arc';
import { wallOutline } from '../wall/outline';
import { resolveStair } from '../stairs/resolve';
import { stairStoreyRole } from '../stairs/style';
import { structuralMembersOf, structuralOnStorey, structuralPlan } from '../structural';
import { railingOnStorey, railingsOf, resolveRailingPath } from '../railings';
import { plantCrownRing } from '../planting/plan';
import { viewScaleOf } from '../doc/viewSettings';
import { annotationPrintSet, type AnnoPrintText } from '../export/annoPrint';
import { viewShadows } from '../export/shadowPrint';
import { DEFAULT_PLOT_SCALE } from '../appearance/lineType';
import { textAdvance } from '../text/fonts';

const LEVEL_0 = 'level-0';

const isIdentityTransform = (t: Transform): boolean => t.position[0] === 0 && t.position[1] === 0 && t.rotation === 0;

/** Descender depth (em) below a printed text's baseline. */
const TEXT_DESCENT_EM = 0.22;

/**
 * Model-mm corners of one printed text line (paper-mm height, drawn at `scale`).
 * Its width is the AFM advance in the face it prints with (fonts.ts), so a
 * Mono or bold note frames as long as it prints; no face is regular Sans.
 */
export const printedTextCorners = (t: AnnoPrintText, scale: number): Vec2[] => {
  const w = textAdvance(t.text, t.face ?? {}, t.height) * scale;
  const up = t.height * scale;
  const down = t.height * TEXT_DESCENT_EM * scale;
  const x0 = t.anchor === 'start' ? 0 : t.anchor === 'end' ? -w : -w / 2;
  const local: Vec2[] = [
    [x0, -down],
    [x0 + w, -down],
    [x0 + w, up],
    [x0, up],
  ];
  const c = Math.cos(t.rotation ?? 0);
  const s = Math.sin(t.rotation ?? 0);
  return local.map(([x, y]) => [t.at[0] + x * c - y * s, t.at[1] + x * s + y * c]);
};

/**
 * Bounds (model-mm) of a plan level's printable content, or null when empty.
 * It walks everything the plan pass prints on that storey: edges (extrusion,
 * filled region and open path outlines, arc reach included), walls, terrains,
 * stairs, beams and columns, plants and planting areas, and the annotations (dimensions, text with its printed extent, area labels,
 * tags, schedules). `view` supplies the drawing scale and hidden layers the
 * annotations print with; without one, the level's default plan view does.
 */
export const planContentBounds = (
  m: SceneModel,
  levelId: string,
  view?: View,
  markerNamesWere = false,
): { min: Vec2; max: Vec2 } | null => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const fold = (p: Vec2) => {
    minX = Math.min(minX, p[0]);
    minY = Math.min(minY, p[1]);
    maxX = Math.max(maxX, p[0]);
    maxY = Math.max(maxY, p[1]);
  };
  const foldEdge = (start: Vec2, end: Vec2, sweep: number | undefined) => {
    if (isArc(sweep)) {
      const b = arcBounds(start, end, sweep); // bulge can reach past both endpoints
      fold(b.min);
      fold(b.max);
    }
    fold(start);
    fold(end);
  };
  // Group members print through their group's transform (planPrintEdges), so
  // a moved or rotated group counts where it prints. An edge kept only by
  // moved groups is left out at its local position; with every group at the
  // identity the walk is the plain one, so existing sheets do not shift.
  const moved = Object.values(m.groups).filter((g) => !isIdentityTransform(g.transform));
  const placedOnly = new Set<Id>();
  if (moved.length) {
    const atRest = new Set<Id>();
    for (const g of Object.values(m.groups))
      if (isIdentityTransform(g.transform)) for (const id of groupEdgeIds(m, g.id)) atRest.add(id);
    for (const g of moved) for (const id of groupEdgeIds(m, g.id)) if (!atRest.has(id)) placedOnly.add(id);
  }
  const unframed = hiddenTextBoxEdgeIds(m); // an unframed text box outline (v112) does not print
  for (const id of edgeIdsOnLevel(m, levelId)) {
    const e = m.edges[id];
    if (!e || placedOnly.has(id) || unframed.has(id)) continue;
    foldEdge(e.start, e.end, e.sweep);
  }
  for (const g of moved) {
    for (const id of groupEdgeIdsOnLevel(m, g.id, levelId)) {
      const e = m.edges[id];
      if (!e) continue;
      foldEdge(applyTransform(g.transform, e.start), applyTransform(g.transform, e.end), e.sweep);
    }
  }
  for (const w of Object.values(m.walls)) {
    if ((w.levelId ?? LEVEL_0) !== levelId) continue;
    wallOutline(m, w).forEach(fold);
  }
  // Free doors and windows (v118) print on their own storey.
  for (const o of Object.values(m.openings ?? {})) {
    if (!isFreeOpening(o) || o.levelId !== levelId) continue;
    openingQuad(m, o)?.corners.forEach(fold);
  }
  const levelIndex = buildLevelIndex(m);
  for (const t of Object.values(m.terrains)) {
    if (!isShownOnLevel(t, levelId, levelIndex)) continue;
    t.boundary.forEach((p) => fold([p[0], p[1]]));
  }
  // Plants and planting areas (v124): their crowns and outlines.
  for (const p of Object.values(m.plants ?? {})) if (isShownOnLevel(p, levelId, levelIndex)) plantCrownRing(p).forEach(fold);
  for (const a of Object.values(m.plantingAreas ?? {})) if (isShownOnLevel(a, levelId, levelIndex)) a.boundary.forEach(fold);
  // Stairs drawn on this storey (their own, or the one they arrive at) and
  // the beams and columns standing on it: their plan outlines.
  for (const s of Object.values(m.stairs ?? {})) {
    if (stairStoreyRole(m, s, levelId) === null) continue;
    for (const ring of resolveStair(m, s).plan.footprint) ring.forEach(fold);
  }
  for (const x of structuralMembersOf(m)) {
    if (!structuralOnStorey(m, x, levelId)) continue;
    for (const ring of structuralPlan(m, x)?.rings ?? []) ring.forEach(fold);
  }
  for (const r of railingsOf(m)) {
    if (!railingOnStorey(m, r, levelId)) continue;
    resolveRailingPath(m, r)?.path.forEach(fold);
  }
  // Annotations print through the same flattening the exporters use, so the
  // frame holds exactly what they draw (a note outside the linework used to
  // be cut off by the frame).
  const printView: View = view ?? { id: '', name: '', kind: 'plan', levelId, scale: DEFAULT_PLOT_SCALE };
  const scale = viewScaleOf(printView, m);
  const annos = annotationPrintSet(m, printView, levelId, { sheetRefs: false, sectionMarkers: false, otherViews: true, includeStacked: true, markerNamesWere });
  for (const l of annos.lines) {
    fold(l.a);
    fold(l.b);
  }
  for (const fl of annos.fills) fl.ring.forEach(fold);
  for (const t of annos.texts) printedTextCorners(t, scale).forEach(fold);
  // A shadow diagram (v100, G21) holds its whole shadow, which reaches past the building.
  const shadows = view ? viewShadows(m, view) : null;
  if (shadows) for (const r of [...shadows.base, ...shadows.added]) r.outer.forEach(fold);
  return Number.isFinite(minX) ? { min: [minX, minY], max: [maxX, maxY] } : null;
};

/**
 * The lower left corner of what a plan draws: where a drawing that stores no
 * centre point is placed by (drawingPlacement.ts). Null when the level has
 * nothing to place.
 */
export const planPlacementOrigin = (m: SceneModel, view: View): Vec2 | null =>
  planContentBounds(m, view.levelId ?? LEVEL_0, view, true)?.min ?? null;
