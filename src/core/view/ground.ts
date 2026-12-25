/**
 * Natural ground: the terrain surface as a DA elevation reads it (v69,
 * visual finding V11 + ledger L12).
 *
 * Two consumers, one idea — a council measures building height from
 * **existing/natural ground**, not from the slab datum the model counts in:
 *
 * - `groundProfileElevation` draws the ground LINE on an elevation (the
 *   terrain's silhouette against the elevation plane), which is the graphic a
 *   height limit is checked against;
 * - `maxHeightAboveGroundMm` computes the same quantity numerically, so the
 *   evaluator scores what the source states rather than a slab-relative
 *   number.
 */
import { type SceneModel, type Id, type Terrain, LEVEL_0_ID } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { profileRing } from '../model';
import { buildExtrusionMesh } from '../mesh/extrude';
import { terrainMesh } from '../terrain/triangulate';
import { resolveRoof } from '../roofs/resolve';
import type { ProjectedSegment } from './project';

interface Tri {
  a: [number, number, number];
  b: [number, number, number];
  c: [number, number, number];
}

/** Every terrain triangle in the model, world frame. */
const terrainTriangles = (m: SceneModel, keep?: (t: Terrain) => boolean): Tri[] => {
  const out: Tri[] = [];
  for (const t of Object.values(m.terrains)) {
    if (keep && !keep(t)) continue;
    const mesh = terrainMesh(t);
    if (!mesh) continue;
    const { positions, indices } = mesh;
    const at = (i: number): [number, number, number] => [
      positions[i * 3],
      positions[i * 3 + 1],
      positions[i * 3 + 2],
    ];
    for (let i = 0; i < indices.length; i += 3) {
      out.push({ a: at(indices[i]), b: at(indices[i + 1]), c: at(indices[i + 2]) });
    }
  }
  return out;
};

/**
 * Ground level (world Z) directly under a plan point — barycentric over the
 * terrain TIN. Returns null when no terrain covers the point (the caller
 * decides the fallback; there is no "assume zero" here, because a silently
 * assumed datum is exactly the L12 bug).
 */
export const terrainElevationAt = (m: SceneModel, p: Vec2): number | null => terrainElevationSampler(m)(p);

/**
 * `terrainElevationAt` for many points: the TIN is triangulated once and the
 * returned function reads it (v84 elevation ground lines sample ~160 points).
 * `null` from the reader where no terrain covers the point.
 */
export const terrainElevationSampler = (
  m: SceneModel,
  keep?: (t: Terrain) => boolean,
): ((p: Vec2) => number | null) => {
  const tris = terrainTriangles(m, keep);
  if (tris.length <= GRID_MIN_TRIS) return (p) => elevationOnTriangles(tris, p);
  // A uniform XY grid of triangle buckets, built once: each read tests only
  // the triangles whose plan box touches the point's cell. Breach detection
  // reads one point per body vertex, so a linear scan of a surveyed TIN
  // (10k triangles) cost seconds per elevation (S3 review).
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const { a, b, c } of tris)
    for (const q of [a, b, c]) {
      if (q[0] < x0) x0 = q[0];
      if (q[0] > x1) x1 = q[0];
      if (q[1] < y0) y0 = q[1];
      if (q[1] > y1) y1 = q[1];
    }
  const side = Math.max(1, Math.ceil(Math.sqrt(tris.length / 2)));
  const cw = Math.max((x1 - x0) / side, 1e-6);
  const ch = Math.max((y1 - y0) / side, 1e-6);
  const cell = (v: number, o: number, s: number): number => Math.min(side - 1, Math.max(0, Math.floor((v - o) / s)));
  const buckets: Tri[][] = Array.from({ length: side * side }, () => []);
  for (const t of tris) {
    const i0 = cell(Math.min(t.a[0], t.b[0], t.c[0]), x0, cw);
    const i1 = cell(Math.max(t.a[0], t.b[0], t.c[0]), x0, cw);
    const j0 = cell(Math.min(t.a[1], t.b[1], t.c[1]), y0, ch);
    const j1 = cell(Math.max(t.a[1], t.b[1], t.c[1]), y0, ch);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) buckets[j * side + i].push(t);
  }
  const PAD = 1e-6;
  return (p) => {
    if (p[0] < x0 - PAD || p[0] > x1 + PAD || p[1] < y0 - PAD || p[1] > y1 + PAD) return null;
    return elevationOnTriangles(buckets[cell(p[1], y0, ch) * side + cell(p[0], x0, cw)], p);
  };
};

/** Below this many triangles a linear scan beats building the grid. */
const GRID_MIN_TRIS = 64;

/** True when the terrain stands for the finished (designed) ground (v93). */
export const isFinishedGround = (t: Terrain): boolean => t.ground === 'finished';

/** True when any terrain in the model is marked as finished ground (v93). */
export const hasFinishedGround = (m: SceneModel): boolean => Object.values(m.terrains).some(isFinishedGround);

/**
 * The natural (existing) ground under a plan point (v93): every terrain not
 * marked finished. A height limit is measured from this surface.
 */
export const naturalGroundSampler = (m: SceneModel): ((p: Vec2) => number | null) =>
  // With every terrain marked finished there is no existing surface left; the
  // finished one stands in, so the height plane and the breach check stay
  // drawn instead of vanishing silently (S3 review).
  terrainElevationSampler(m, hasNaturalGround(m) ? (t) => !isFinishedGround(t) : undefined);

/** True when some terrain stands for the existing ground (not marked finished). */
export const hasNaturalGround = (m: SceneModel): boolean =>
  Object.values(m.terrains).some((t) => !isFinishedGround(t));

/** The finished ground under a plan point (v93): only terrains marked finished. */
export const finishedGroundSampler = (m: SceneModel): ((p: Vec2) => number | null) =>
  terrainElevationSampler(m, isFinishedGround);

const elevationOnTriangles = (tris: Tri[], p: Vec2): number | null => {
  const EPS = 1e-9;
  let best: number | null = null;
  for (const { a, b, c } of tris) {
    const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(d) < EPS) continue;
    const u = ((b[1] - c[1]) * (p[0] - c[0]) + (c[0] - b[0]) * (p[1] - c[1])) / d;
    const v = ((c[1] - a[1]) * (p[0] - c[0]) + (a[0] - c[0]) * (p[1] - c[1])) / d;
    const w = 1 - u - v;
    if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
    const z = u * a[2] + v * b[2] + w * c[2];
    // Overlapping surfaces (regions, stacked terrains): the highest wins —
    // the same "natural ground" a surveyor would read.
    best = best === null ? z : Math.max(best, z);
  }
  return best;
};

/**
 * The terrain's silhouette on an elevation plane: for each sampled position
 * along the elevation's horizontal axis, the highest ground Z anywhere on
 * that line. Consecutive samples are joined, so a flat site yields one
 * horizontal ground line and a sloping site yields its true profile.
 */
export const groundProfileElevation = (
  m: SceneModel,
  axis: 'x' | 'y',
  samples = 160,
): ProjectedSegment[] => {
  const tris = terrainTriangles(m);
  if (tris.length === 0) return [];
  const hOf = (p: [number, number, number]): number => (axis === 'x' ? p[0] : p[1]);
  let hMin = Infinity;
  let hMax = -Infinity;
  for (const t of tris) {
    for (const p of [t.a, t.b, t.c]) {
      hMin = Math.min(hMin, hOf(p));
      hMax = Math.max(hMax, hOf(p));
    }
  }
  if (!(hMax > hMin)) return [];
  const step = (hMax - hMin) / samples;
  const tops = new Array<number | null>(samples + 1).fill(null);

  for (const t of tris) {
    const pts = [t.a, t.b, t.c];
    const tHMin = Math.min(...pts.map(hOf));
    const tHMax = Math.max(...pts.map(hOf));
    const i0 = Math.max(0, Math.ceil((tHMin - hMin) / step));
    const i1 = Math.min(samples, Math.floor((tHMax - hMin) / step));
    for (let i = i0; i <= i1; i++) {
      const h = hMin + i * step;
      // Max Z where the plane h=const crosses this triangle: check each edge.
      let z: number | null = null;
      for (let e = 0; e < 3; e++) {
        const p = pts[e];
        const q = pts[(e + 1) % 3];
        const hp = hOf(p);
        const hq = hOf(q);
        if (hp === hq) {
          if (hp === h) z = Math.max(z ?? -Infinity, p[2], q[2]);
          continue;
        }
        const s = (h - hp) / (hq - hp);
        if (s < 0 || s > 1) continue;
        z = Math.max(z ?? -Infinity, p[2] + (q[2] - p[2]) * s);
      }
      if (z !== null) tops[i] = tops[i] === null ? z : Math.max(tops[i]!, z);
    }
  }

  const segs: ProjectedSegment[] = [];
  for (let i = 0; i < samples; i++) {
    const z0 = tops[i];
    const z1 = tops[i + 1];
    if (z0 === null || z1 === null) continue;
    segs.push([
      [hMin + i * step, z0],
      [hMin + (i + 1) * step, z1],
    ]);
  }
  return segs;
};

/**
 * The natural-ground line **at a vertical plane** (v70, visual finding V13):
 * the terrain sectioned at the fixed cross-axis coordinate `at` — normally a
 * building face — instead of the whole-site silhouette. For an `axis:'x'`
 * elevation the plane is y = `at`; for `'y'` it is x = `at`. Samples the TIN
 * with `terrainElevationAt` and joins consecutive covered samples, so the
 * line breaks cleanly where the plane leaves the terrain.
 */
export const groundProfileAtElevation = (
  m: SceneModel,
  axis: 'x' | 'y',
  at: number,
  samples = 160,
): ProjectedSegment[] => {
  const tris = terrainTriangles(m);
  if (tris.length === 0) return [];
  const hOf = (p: [number, number, number]): number => (axis === 'x' ? p[0] : p[1]);
  let hMin = Infinity;
  let hMax = -Infinity;
  for (const t of tris) {
    for (const p of [t.a, t.b, t.c]) {
      hMin = Math.min(hMin, hOf(p));
      hMax = Math.max(hMax, hOf(p));
    }
  }
  if (!(hMax > hMin)) return [];
  const step = (hMax - hMin) / samples;
  const sample = terrainElevationSampler(m);
  const zAt = (h: number): number | null => sample(axis === 'x' ? [h, at] : [at, h]);
  const segs: ProjectedSegment[] = [];
  let prev: number | null = null;
  for (let i = 0; i <= samples; i++) {
    const h = hMin + i * step;
    const z = zAt(h);
    if (prev !== null && z !== null) segs.push([[h - step, prev], [h, z]]);
    prev = z;
  }
  return segs;
};

/** Plan centroid of a solid's outer profile (its representative ground point). */
const footprintCentroid = (m: SceneModel, profileId: Id): Vec2 | null => {
  const ring = profileRing(m, profileId);
  if (ring.length === 0) return null;
  let x = 0;
  let y = 0;
  for (const p of ring) {
    x += p[0];
    y += p[1];
  }
  return [x / ring.length, y / ring.length];
};

/**
 * Greatest height of any built element **above the natural ground beneath
 * it** (mm) — the quantity an LEP height limit actually controls (L12).
 * Falls back to the slab-relative RL for elements with no terrain under
 * them, so a model with no site still reports something meaningful.
 */
export const maxHeightAboveGroundMm = (m: SceneModel): number => {
  let best = 0;
  const groundAt = terrainElevationSampler(m);
  const consider = (z: number, at: Vec2 | null): void => {
    const ground = at ? groundAt(at) : null;
    best = Math.max(best, z - (ground ?? 0));
  };

  // The LEP reading is POINT-WISE: every point of the building against the
  // ground DIRECTLY BELOW that point. A single centroid read overstates a
  // hip plane whose centroid sits on the site's low side while its apex
  // (the actual highest point) sits mid-plan — found on a test model
  // cross-fall (iteration D1). Walk each solid's real mesh vertices.
  for (const ex of Object.values(m.extrusions)) {
    const mesh = buildExtrusionMesh(m, ex);
    if (mesh) {
      for (let i = 0; i < mesh.positions.length; i += 3)
        consider(mesh.positions[i + 2], [mesh.positions[i], mesh.positions[i + 1]]);
      continue;
    }
    // Meshless fallback (degenerate profile): top over the footprint centroid.
    const level = m.levels[ex.levelId ?? LEVEL_0_ID];
    consider(
      (level?.elevation ?? 0) + (ex.baseOffset ?? 0) + ex.height,
      footprintCentroid(m, ex.outerProfileId),
    );
  }
  for (const w of Object.values(m.walls)) {
    const level = m.levels[w.levelId ?? LEVEL_0_ID];
    const top = (level?.elevation ?? 0) + (w.baseOffset ?? 0) + (w.height ?? 0);
    if (w.baseline.length === 0) consider(top, null);
    for (const v of w.baseline) consider(top, v);
  }
  // Roofs (v83): every vertex of every plane piece, the ridge included.
  for (const rf of Object.values(m.roofs ?? {})) {
    const r = resolveRoof(m, rf);
    if (r.status !== 'solved') continue;
    for (const part of r.parts)
      for (let i = 0; i < part.positions.length; i += 3)
        consider(part.positions[i + 2], [part.positions[i], part.positions[i + 1]]);
  }
  return best;
};
