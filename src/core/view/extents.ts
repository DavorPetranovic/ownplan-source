/**
 * Plan extents of the whole model — the axis-aligned bounding box (world mm) of
 * everything drawn in the 2D plan: every edge (each group's transform baked out
 * via `worldEdges`), each wall's baseline, each terrain's boundary, the plan
 * outline of each stair, beam, column and roof, each free form's vertices, and the
 * anchor of every placed annotation. Returned for "zoom extents" (fit the whole
 * drawing in the viewport); `null` when the model holds nothing to frame.
 *
 * Pure: derived from the model alone (no renderer, no store) so it is unit
 * testable and shared by the plan + sheet fit. Reference underlays are framed
 * by `underlayPlanBounds`: a DXF's extent lives out-of-band (its bytes are in
 * IndexedDB, parsed by the renderer's cache), so the caller hands it in.
 */
import { DEFAULT_PLACEMENT, PAPER_SIZES_MM, isFreeOpening, type Id, type PaperSize, type ReferencePlacement, type SceneModel } from '../types';
import { openingQuad } from '../wall/openings';
import { type Vec2 } from '../geometry/vec2';
import { drawsAsVector } from '../geometry/placement';
import { worldEdges } from '../group';
import { stairSnapSegments } from '../stair';
import { structuralMembersOf, structuralPlan } from '../structural';
import { railingsOf, resolveRailingPath } from '../railings';
import { resolveRoof } from '../roofs/resolve';
import { roofPlanRing } from '../roofs/tool';
import { boundsOfPoints, type Bounds } from '../spatial/grid';
import { hostOf } from '../annotation/viewHost';
import { plantCrownRing } from '../planting/plan';
import { lampRing } from '../lamp/plan';
import { isKitAnno, kitAnnoPoints } from '../annotation/annoKit';

export const modelPlanBounds = (m: SceneModel): Bounds | null => {
  const pts: Vec2[] = [];
  // Edges (closed-profile outlines + loose linework), group frames baked to world.
  for (const e of worldEdges(m)) pts.push(e.start, e.end);
  // Walls + terrains store authoring inputs, not edges, so add them directly.
  for (const w of Object.values(m.walls)) for (const p of w.baseline) pts.push(p);
  for (const t of Object.values(m.terrains)) for (const p of t.boundary) pts.push([p[0], p[1]]);
  // Stairs and beams / columns are derived from their records too: their plan outlines.
  for (const st of Object.values(m.stairs ?? {})) for (const [a] of stairSnapSegments(st)) pts.push(a);
  for (const x of structuralMembersOf(m)) for (const ring of structuralPlan(m, x)?.rings ?? []) pts.push(...ring);
  for (const r of railingsOf(m)) pts.push(...(resolveRailingPath(m, r)?.path ?? []));
  // Free doors and windows (v118): their outline in plan.
  for (const o of Object.values(m.openings ?? {})) if (isFreeOpening(o)) pts.push(...(openingQuad(m, o)?.corners ?? []));
  // Free forms (v119) hold world vertices and own no edges: their plan points.
  for (const ff of Object.values(m.freeforms ?? {})) for (const v of ff.vertices) pts.push([v[0], v[1]]);
  // Plants (v124): their crowns; planting areas: their outlines.
  for (const p of Object.values(m.plants ?? {})) pts.push(...plantCrownRing(p));
  for (const a of Object.values(m.plantingAreas ?? {})) pts.push(...a.boundary);
  for (const l of Object.values(m.lamps ?? {})) pts.push(...lampRing(l));
  // Roofs: the outline the plan draws (the eave outline, or the plate line of an unsolved roof).
  for (const r of Object.values(m.roofs ?? {})) pts.push(...roofPlanRing(resolveRoof(m, r), r));
  // Placed annotations (text / tags / schedules / area labels) with a position.
  for (const a of Object.values(m.annotations)) {
    if (hostOf(a)) continue; // drawn in a section or elevation view
    if (a.kind === 'text') pts.push(a.position); // a text box's outline is edges, framed above
    else if (a.kind === 'tag' || a.kind === 'schedule' || a.kind === 'spotLevel') pts.push(a.position);
    else if (a.kind === 'area' && a.position) pts.push(a.position);
    else if (isKitAnno(a)) pts.push(...kitAnnoPoints(a));
  }
  if (pts.length === 0) return null;
  return boundsOfPoints(pts);
};

/** Local underlay point to plan (world) mm through its placement (translate, rotate CCW, scale). */
const placeLocal = (p: ReferencePlacement, pt: Vec2): Vec2 => {
  const r = (p.rotation * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [p.x + p.scale * (c * pt[0] - s * pt[1]), p.y + p.scale * (s * pt[0] + c * pt[1])];
};

/** A DXF underlay's extent in its own drawing units (the parsed file's bounds). */
export type LocalExtent = { min: Vec2; max: Vec2 } | null | undefined;

/**
 * Plan extents of the reference underlays drawn in the plan: each DXF (its
 * parsed extent, from `dxfExtent`; one not parsed yet counts for nothing) and
 * each image (its pixel frame), through the reference's placement; a crop
 * frames its outline instead. Underlays hidden from view (`hidden`) are left
 * out. `null` when none is drawn.
 */
export const underlayPlanBounds = (
  m: SceneModel,
  dxfExtent: (refId: Id) => LocalExtent,
  hidden: Partial<Record<Id, boolean>> = {},
): Bounds | null => {
  const pts: Vec2[] = [];
  for (const ref of Object.values(m.references ?? {})) {
    if (hidden[ref.id]) continue;
    let local: Vec2[] = [];
    if (drawsAsVector(ref)) {
      const e = dxfExtent(ref.id);
      if (e) local = [e.min, [e.max[0], e.min[1]], e.max, [e.min[0], e.max[1]]];
      // A PDF page not read (yet, or its file is not on this device) frames by its paper size.
      else if (ref.pageSize) local = [[0, 0], [ref.pageSize[0], 0], ref.pageSize, [0, ref.pageSize[1]]];
    } else if (ref.kind === 'image' && ref.image) {
      const { width: w, height: h } = ref.image;
      local = [[0, 0], [w, 0], [w, h], [0, h]];
    }
    if (local.length === 0) continue;
    if (ref.clip && ref.clip.outer.length >= 3) local = ref.clip.outer;
    const place = ref.placement ?? DEFAULT_PLACEMENT;
    for (const q of local) pts.push(placeLocal(place, q));
  }
  return pts.length ? boundsOfPoints(pts) : null;
};

/** The box holding both (either may be null). */
const unionBounds = (a: Bounds | null, b: Bounds | null): Bounds | null =>
  !a
    ? b
    : !b
      ? a
      : {
          minX: Math.min(a.minX, b.minX),
          minY: Math.min(a.minY, b.minY),
          maxX: Math.max(a.maxX, b.maxX),
          maxY: Math.max(a.maxY, b.maxY),
        };

/**
 * What a 2D fit frames: the model's plan extents, and on a sheet template
 * (`master` set) the whole paper page as well (0,0 to the page size, the
 * outline the template editor draws), so a new, empty template still frames
 * its page, and the underlays shown (`underlays`, see `underlayPlanBounds`),
 * so a drawing whose content is a reference frames all of it. `null` when
 * there is nothing to frame.
 */
export const planFitBounds = (
  m: SceneModel,
  master?: { size: PaperSize } | null,
  underlays: Bounds | null = null,
): Bounds | null => {
  const b = unionBounds(modelPlanBounds(m), underlays);
  if (!master) return b;
  const page = PAPER_SIZES_MM[master.size];
  if (!page) return b;
  if (!b) return { minX: 0, minY: 0, maxX: page.width, maxY: page.height };
  return {
    minX: Math.min(b.minX, 0),
    minY: Math.min(b.minY, 0),
    maxX: Math.max(b.maxX, page.width),
    maxY: Math.max(b.maxY, page.height),
  };
};
