/**
 * View generation (P7) — the **TOE-free clean cases**: orthographic flat
 * elevations/sections projected straight from the authored solids, with no
 * hidden-line removal (the spec's "start with the clean cases; don't promise
 * hidden-line + poché on day one"). Each solid's wireframe — bottom ring, top
 * ring (lifted by the level base-Z + height), and a vertical at each vertex — is
 * projected onto a vertical plane: a chosen in-plane axis becomes horizontal,
 * world Z becomes vertical.
 *
 * The richer hidden-line section/elevation (P7-T3 proper) is delegated to the
 * ThatOpen `Clipper`/`ClipEdges` foundation (companion plan #2 / P7-T2), which
 * is a separate dependency; this gives a usable elevation today.
 */
import { isFreeOpening, type SceneModel, type Id, type OpeningLinesMode, type WallOpening } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { profileRing, baseZOfExtrusion, baseZOfWall, wallHeight } from '../model';
import { resolveHeight, resolveTiltAngle } from '../mesh/height';
import { rotateAboutHinge } from '../mesh/extrude';
import { resolvedWallPolys, resolveWallLayers } from '../wall/junctions';
import { buildWallMesh } from '../wall/mesh';
import { wallTrimActive } from '../wall/roofTop';
import { openingSpanPoints } from '../wall/openings';
import { groundProfileAtElevation, groundProfileElevation } from './ground';
import { type MeshData } from '../mesh/extrude';
import { featureEdgeSegments } from './planCut';
import { booleanTargetIds, solidCutBody } from '../boolean/display2d';
import { buildStructuralMesh, structuralMembersOf } from '../structural';
import { resolveOpeningObject } from '../openingObjects/resolve';
import { hostFramePoint, openingHostFrame } from '../openingObjects/hostFrame';
import { openingTypeMotion, panelOpeningLines } from '../openingObjects/motion';
import { roofElementMeshes } from '../roofs/parts';
import { railingParts, railingsOf } from '../railings';

export type ProjectedSegment = [Vec2, Vec2];

/**
 * Project one solid's wireframe onto a vertical elevation plane. `axis` picks
 * the horizontal in-plane coordinate (`'x'` = front elevation, `'y'` = side);
 * the vertical coordinate is world Z (base = level elevation, top = + height).
 *
 * A tilted extrusion (v59) has each ring corner rotated about its hinge
 * (`rotateAboutHinge` — the same transform `buildExtrusionMesh` bakes into
 * the 3D body) **before** projecting, so the wireframe here matches the real
 * body instead of showing the untilted "clean case" outline. An untilted
 * extrusion takes the identical fast path as before (rotateAboutHinge is a
 * no-op with no `tilt`... but is only called when `tilt` is present, so the
 * plumb case never pays for it).
 */
export const projectExtrusionElevation = (
  m: SceneModel,
  exId: Id,
  axis: 'x' | 'y',
): ProjectedSegment[] => {
  const ex = m.extrusions[exId];
  if (!ex) return [];
  const ring = profileRing(m, ex.outerProfileId);
  if (ring.length < 2) return [];
  const baseZ = baseZOfExtrusion(m, exId);
  const top = baseZ + resolveHeight(m, ex);
  // resolveTiltAngle is the single consumption point for the angle (see
  // mesh/height.ts) — buildExtrusionMesh and this projector must never read
  // ex.tilt.angle directly, or a parameter/variable-driven tilt would show
  // one angle in 3D and a different (stale) one here.
  const tilt = ex.tilt ? { ...ex.tilt, angle: resolveTiltAngle(m, ex) } : undefined;
  // Project a plan point at world Z `z` to this elevation's [h, z] — rotated
  // about the hinge first when the solid is tilted.
  const proj = (p: Vec2, z: number): Vec2 => {
    if (!tilt) return [axis === 'x' ? p[0] : p[1], z];
    const [x, y, zz] = rotateAboutHinge([p[0], p[1], z], tilt, baseZ);
    return [axis === 'x' ? x : y, zz];
  };
  const segs: ProjectedSegment[] = [];
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const aBase = proj(a, baseZ);
    const bBase = proj(b, baseZ);
    const aTop = proj(a, top);
    const bTop = proj(b, top);
    // Bottom + top rings (horizontal lines on the elevation, plumb case;
    // rotated into a parallelogram when tilted).
    segs.push([aBase, bBase]);
    segs.push([aTop, bTop]);
    // Vertical edge at each vertex (leans with the solid when tilted).
    segs.push([aBase, aTop]);
  }
  return segs;
};

/**
 * Project one WALL's body onto the elevation plane (v69): its junction-
 * resolved band ring at base and top Z, plus a vertical at each ring vertex.
 * Walls were absent from elevations entirely — fine while reproductions used
 * full-height massing solids, blocking as soon as storeys are wall-bounded
 * (visual findings V3/V4).
 */
export const projectWallElevation = (m: SceneModel, wallId: Id, axis: 'x' | 'y'): ProjectedSegment[] => {
  const w = m.walls[wallId];
  if (!w) return [];
  // A wall joined to a neighbour of another height (gap G32) has a different
  // body per height layer: project its mesh's feature edges, so the elevation
  // shows the junction only over the heights both walls share, as 3D does.
  // Openings stay uncut here; projectOpeningsElevation draws them.
  const layered = (resolveWallLayers(m).get(wallId)?.length ?? 0) > 1;
  // Trimmed to a roof (v92): the top is no flat ring, so project the body's feature edges.
  if (layered || wallTrimActive(m, wallId)) {
    const body = buildWallMesh(m, wallId, layered ? { openings: false } : {});
    return body ? projectMeshElevation(body, axis) : [];
  }
  // Every ring of every resolved piece (a cut wall has several, a loop a hole).
  const rings = resolvedWallPolys(m, wallId).flatMap((p) => [p.outer, ...p.holes]);
  if (rings.length === 0) return [];
  const baseZ = baseZOfWall(m, wallId);
  const top = baseZ + wallHeight(m, w);
  const h = (p: Vec2): number => (axis === 'x' ? p[0] : p[1]);
  const segs: ProjectedSegment[] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      segs.push([[h(a), baseZ], [h(b), baseZ]]);
      segs.push([[h(a), top], [h(b), top]]);
      segs.push([[h(a), baseZ], [h(a), top]]);
    }
  }
  return segs;
};

/** The id an elevation `filter` judges an opening by: its wall's, or its own when free (v118). */
const openingFilterId = (o: WallOpening): Id => (isFreeOpening(o) ? o.id : o.wallId);

/** An opening whose span collapses below this on the elevation axis is edge-on. */
const EDGE_ON_MM = 1;

/**
 * Project wall OPENINGS as elevation rectangles (v69, visual finding V4):
 * the opening's horizontal span on this elevation's axis by its sill→head
 * band. Openings seen edge-on (span collapses to a point on this axis) are
 * skipped — they belong to a perpendicular elevation. Head defaults to the
 * wall height, sill to the wall base. A free opening (v118) stands on its own
 * storey floor and passes `filter` by its own id.
 */
export const projectOpeningsElevation = (
  m: SceneModel,
  axis: 'x' | 'y',
  filter?: (elementId: Id) => boolean,
): ProjectedSegment[] => {
  const out: ProjectedSegment[] = [];
  for (const o of Object.values(m.openings ?? {})) {
    if (filter && !filter(openingFilterId(o))) continue;
    const span = openingSpanPoints(m, o);
    if (!span) continue;
    let sill: number;
    let head: number;
    if (isFreeOpening(o)) {
      const f = openingHostFrame(m, o);
      if (!f) continue;
      sill = f.sillZ;
      head = f.sillZ + f.height;
    } else {
      const w = m.walls[o.wallId];
      if (!w) continue;
      const baseZ = baseZOfWall(m, o.wallId);
      sill = baseZ + (o.sillHeight ?? 0);
      head = baseZ + (o.headHeight ?? wallHeight(m, w));
    }
    const h0 = axis === 'x' ? span.start[0] : span.start[1];
    const h1 = axis === 'x' ? span.end[0] : span.end[1];
    if (Math.abs(h1 - h0) < EDGE_ON_MM) continue;
    out.push(
      [[h0, sill], [h1, sill]],
      [[h1, sill], [h1, head]],
      [[h1, head], [h0, head]],
      [[h0, head], [h0, sill]],
    );
  }
  return out;
};

/**
 * Project a world-frame mesh's feature edges (creases over 20 degrees and
 * open edges, no hidden-line removal, like the ring wireframes) onto the
 * elevation plane; edges seen end-on drop out.
 */
export const projectMeshElevation = (mesh: MeshData, axis: 'x' | 'y'): ProjectedSegment[] => {
  const hOf = axis === 'x' ? 0 : 1;
  const segs = featureEdgeSegments([mesh], [], (ax, ay, az, bx, by, bz) => {
    const a = hOf === 0 ? ax : ay;
    const b = hOf === 0 ? bx : by;
    return Math.hypot(b - a, bz - az) < 1e-3;
  });
  const out: ProjectedSegment[] = [];
  for (let i = 0; i < segs.length; i += 6)
    out.push([
      [segs[i + hOf], segs[i + 2]],
      [segs[i + 3 + hOf], segs[i + 5]],
    ]);
  return out;
};

/**
 * Project the object bodies of typed openings (v81), drawn closed, as feature
 * edges inside their opening rectangle. Openings seen edge-on are skipped like
 * their rectangles; `filter` applies to the host wall's id (a free opening's own).
 */
export const projectOpeningBodiesElevation = (
  m: SceneModel,
  axis: 'x' | 'y',
  filter?: (elementId: Id) => boolean,
): ProjectedSegment[] => {
  const out: ProjectedSegment[] = [];
  for (const o of Object.values(m.openings ?? {})) {
    if (!o.typeId || (filter && !filter(openingFilterId(o)))) continue;
    const span = openingSpanPoints(m, o);
    if (!span) continue;
    const h0 = axis === 'x' ? span.start[0] : span.start[1];
    const h1 = axis === 'x' ? span.end[0] : span.end[1];
    if (Math.abs(h1 - h0) < EDGE_ON_MM) continue;
    for (const p of resolveOpeningObject(m, o, { closed: true }) ?? [])
      for (const seg of projectMeshElevation(p.mesh, axis)) out.push(seg);
  }
  return out;
};

/** The dash of an opening line that opens away from the viewer (paper mm: dash, gap). */
export const ELEVATION_OPENING_DASH: readonly [number, number] = [1.5, 1];
/** The paper weight of opening lines in elevations (mm): the beyond-line hairline. */
export const ELEVATION_OPENING_WEIGHT = 0.18;

/** Opening lines in an elevation: solid where the panel opens toward the viewer (and for sliders), dashed where it opens away. */
export interface ElevationOpeningLines {
  solid: ProjectedSegment[];
  dashed: ProjectedSegment[];
}

/**
 * The opening lines of typed openings in a legacy elevation (v81,
 * 2026-11-21): every operable panel drawn closed, its lines from
 * `panelOpeningLines` in `mode`. The office convention: solid when the panel
 * opens toward the viewer, dashed when it opens away; a slider's arrow is
 * solid. The legacy elevation reads h to the viewer's right, so on axis 'x'
 * (h = world x) the viewer looks toward +Y and on axis 'y' (h = world y)
 * toward -X. Openings seen edge-on are skipped like their rectangles;
 * `filter` applies to the host wall's id (a free opening's own). Nothing when `mode` is 'off'.
 */
export const projectOpeningLinesElevation = (
  m: SceneModel,
  axis: 'x' | 'y',
  mode: OpeningLinesMode,
  filter?: (elementId: Id) => boolean,
): ElevationOpeningLines => {
  const out: ElevationOpeningLines = { solid: [], dashed: [] };
  if (mode === 'off') return out;
  const look: Vec2 = axis === 'x' ? [0, 1] : [-1, 0];
  for (const o of Object.values(m.openings ?? {})) {
    if (!o.typeId || (filter && !filter(openingFilterId(o)))) continue;
    const type = m.openingTypes?.[o.typeId];
    const span = openingSpanPoints(m, o);
    if (!type || !span) continue;
    const h0 = axis === 'x' ? span.start[0] : span.start[1];
    const h1 = axis === 'x' ? span.end[0] : span.end[1];
    if (Math.abs(h1 - h0) < EDGE_ON_MM) continue;
    const f = openingHostFrame(m, o);
    if (!f) continue;
    const motion = openingTypeMotion(type, { width: f.width, height: f.height, thickness: f.thickness }, o.values, m.parameters);
    for (const panel of motion.panels) {
      // The world direction the panel opens toward (local +Y or -Y through the frame).
      const ny = panel.openSide * f.scale[1];
      const toward: Vec2 = [-Math.sin(f.angle) * ny, Math.cos(f.angle) * ny];
      const away = panel.openSide !== 0 && toward[0] * look[0] + toward[1] * look[1] > 1e-9;
      const y = (panel.face.y[0] + panel.face.y[1]) / 2;
      for (const pl of panelOpeningLines(panel, mode, y)) {
        const pts = pl.map(([x, yy, z]): Vec2 => {
          const w = hostFramePoint(f, x, yy, z);
          return [axis === 'x' ? w[0] : w[1], w[2]];
        });
        for (let i = 0; i + 1 < pts.length; i++) (away ? out.dashed : out.solid).push([pts[i], pts[i + 1]]);
      }
    }
  }
  return out;
};

/**
 * Project the whole model (all levels stacked) to an elevation/section plane:
 * solids, wall bodies, opening rectangles (v69), the bodies of typed
 * openings (v81) and beams and columns (v82). `filter` (when given)
 * applies to every element id (an opening by its wall, a free one by its own id), so a section's
 * cut-side filter still works.
 */
export const projectModelElevation = (
  m: SceneModel,
  axis: 'x' | 'y',
  filter?: (elementId: Id) => boolean,
): ProjectedSegment[] => {
  const out: ProjectedSegment[] = [];
  // A boolean target (Solid Element Operations) projects its cut body's
  // feature edges; while the engine loads or when the cut failed, its plain
  // wireframe as before.
  const targets = booleanTargetIds(m);
  const cutSegs = (id: Id): ProjectedSegment[] | null => {
    if (!targets.has(id)) return null;
    const body = solidCutBody(m, id, targets);
    return body ? projectMeshElevation(body, axis) : null;
  };
  for (const ex of Object.values(m.extrusions)) {
    if (filter && !filter(ex.id)) continue;
    for (const seg of cutSegs(ex.id) ?? projectExtrusionElevation(m, ex.id, axis)) out.push(seg);
  }
  for (const w of Object.values(m.walls)) {
    if (filter && !filter(w.id)) continue;
    for (const seg of cutSegs(w.id) ?? projectWallElevation(m, w.id, axis)) out.push(seg);
  }
  for (const seg of projectOpeningsElevation(m, axis, filter)) out.push(seg);
  for (const seg of projectOpeningBodiesElevation(m, axis, filter)) out.push(seg);
  // Roofs (v83): the feature edges of each plane piece, so eaves, verges,
  // hips and the ridge reach the lineless elevations and their print.
  for (const rf of Object.values(m.roofs ?? {})) {
    if (filter && !filter(rf.id)) continue;
    for (const { mesh } of roofElementMeshes(m, rf)) for (const seg of projectMeshElevation(mesh, axis)) out.push(seg);
  }
  // Beams and columns (v82): their body's feature edges, so a profile's
  // flanges and a sloped beam read true in elevation. A boolean target
  // projects its cut body, as extrusions and walls do.
  for (const x of structuralMembersOf(m)) {
    if (filter && !filter(x.id)) continue;
    const cut = cutSegs(x.id);
    if (cut) {
      for (const seg of cut) out.push(seg);
      continue;
    }
    const mesh = buildStructuralMesh(m, x);
    if (mesh) for (const seg of projectMeshElevation(mesh, axis)) out.push(seg);
  }
  // Railings (v95): the feature edges of each part (posts, rails, balusters, panels, wall).
  for (const r of railingsOf(m)) {
    if (filter && !filter(r.id)) continue;
    for (const p of railingParts(m, r)) for (const seg of projectMeshElevation(p.mesh, axis)) out.push(seg);
  }
  return out;
};

/** The rectangular extent of elevation-drawing content in drawing space
 *  (h = the in-plane world axis coordinate, v = world Z / RL, both mm). */
export interface ElevationExtent {
  minH: number;
  maxH: number;
  minV: number;
  maxV: number;
}

/** Fold projected segments to their drawing-space extent (null when empty). */
export const elevationSegmentsExtent = (segs: readonly ProjectedSegment[]): ElevationExtent | null => {
  let minH = Infinity;
  let maxH = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [a, b] of segs) {
    minH = Math.min(minH, a[0], b[0]);
    maxH = Math.max(maxH, a[0], b[0]);
    minV = Math.min(minV, a[1], b[1]);
    maxV = Math.max(maxV, a[1], b[1]);
  }
  return Number.isFinite(minH) ? { minH, maxH, minV, maxV } : null;
};

/**
 * The ground line an elevation draws (v70): the terrain sectioned at
 * `groundAt` (the building face — visual finding V13) when set, else the
 * whole-site silhouette. One switch shared by the emitters and the extent
 * below, so the drawn line and the fitted frame can never disagree.
 */
export const elevationGroundLine = (
  m: SceneModel,
  axis: 'x' | 'y',
  groundAt?: number,
): ProjectedSegment[] =>
  groundAt !== undefined ? groundProfileAtElevation(m, axis, groundAt) : groundProfileElevation(m, axis);

/**
 * The extent of a full elevation drawing — building projection plus the
 * natural ground line. This is THE bound the emitters place the drawing
 * by (origin = [minH, minV]), so a sheet author sizing a viewport from it gets
 * a frame that hugs the content instead of shearing away from it.
 */
export const elevationDrawingExtent = (m: SceneModel, axis: 'x' | 'y', groundAt?: number): ElevationExtent | null =>
  elevationSegmentsExtent([...projectModelElevation(m, axis), ...elevationGroundLine(m, axis, groundAt)]);
