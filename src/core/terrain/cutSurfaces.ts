/**
 * Display slices of a terrain that is a boolean target (terrain solid ops,
 * 2026-11-11). The boolean pass closes the terrain's base TIN into a solid
 * (soil down to an adaptive cap, see `terrainCapZ`) and cuts it; the display
 * shows only what a viewer of the ground should see, so every output triangle
 * of the cut body is classified:
 *
 * - hidden: the base cap (every vertex at capZ, facing down) and the skirts
 *   (vertical faces standing on an open edge of the TIN: the site boundary and
 *   hole rims). These exist only to make the body closed; they are dropped.
 * - top: faces up, every vertex within tol of the authored TIN. These are the
 *   surviving ground surface; they are re-clipped against the region outlines
 *   ({@link clipTrianglesToRegions}) so region edges stay crisp and each piece
 *   keeps its region (material, renovation status).
 * - cut: everything else (pit walls and floors, the faces a union adds). One
 *   slice, drawn in {@link GROUND_POCHE}, the earth colour of section poche.
 *
 * Sections and sheets read these slices too, merged into one open mesh
 * (`terrainCutMesh2d`, core/boolean/display2d.ts); the plan's symbolic
 * terrain renderer still reads the authored TIN.
 */
import type { SceneModel, Terrain, Id } from '../types';
import type { MeshData } from '../mesh/extrude';
import type { Vec3 } from '../geometry/vec3';
import { terrainBooleanResult } from '../boolean/evaluate';
import { clipTrianglesToRegions, terrainBaseMesh, tinGrid, type TerrainSurface, type TinGrid } from './triangulate';

/** The earth colour below a terrain's cut (the same as section ground poche). */
export const GROUND_POCHE = '#d9cfbe';

/** How a cut-terrain triangle is shown (see the module comment). */
export type TerrainCutClass = 'hidden' | 'top' | 'cut';

/** One display slice of a cut terrain. `kind: 'cut'` slices carry no region and no material. */
export interface TerrainCutSurface extends TerrainSurface {
  kind: 'top' | 'cut';
}

/** |nz| below this is a vertical face (a skirt candidate). */
const VERTICAL_NZ = 1e-3;

/** Distance tolerance (mm) for "on the TIN" / "on the cap": 0.5 mm or 4 Float32 ulps at the model's extent. */
const toleranceFor = (m: MeshData): number => {
  let max = 0;
  const p = m.positions;
  for (let i = 0; i < p.length; i++) {
    const a = Math.abs(p[i]);
    if (a > max) max = a;
  }
  // Float32 has a 24-bit significand: ulp(x) ~ x * 2^-23, so 4 ulp ~ x * 2^-21.
  return Math.max(0.5, max * 2 ** -21);
};

/**
 * Surface elevation at a vertex. A vertex exactly on the TIN's outline can
 * miss every triangle by a rounding hair, so it retries a hair toward the
 * owning triangle's centroid.
 */
const surfaceZ = (grid: TinGrid, v: Vec3, cx: number, cy: number): number | null => {
  const z = grid.zAt(v[0], v[1]);
  if (z !== null) return z;
  const f = 1e-4;
  return grid.zAt(v[0] + (cx - v[0]) * f, v[1] + (cy - v[1]) * f);
};

/** Classify one triangle of a cut terrain body (exported for tests). */
export const classifyCutTriangle = (
  tri: readonly [Vec3, Vec3, Vec3],
  grid: TinGrid,
  capZ: number,
  tol: number,
): TerrainCutClass => {
  const [a, b, c] = tri;
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nzRaw = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nzRaw);
  if (len === 0) return 'hidden'; // degenerate: nothing to draw
  const nz = nzRaw / len;

  // Base cap: every vertex on the cap plane, facing down.
  if (nz < 0 && tri.every((v) => Math.abs(v[2] - capZ) <= tol)) return 'hidden';

  // Skirt: a vertical face standing on an open edge of the TIN (boundary or hole
  // rim). Its corners on open edges are not enough: a cut wall running from one
  // boundary edge to the opposite one has every corner on the boundary too. The
  // plan midpoints of its sides must lie on an open edge as well, which holds
  // only when the face runs along the edge.
  if (
    Math.abs(nz) < VERTICAL_NZ &&
    tri.every((v) => grid.onOpenEdge(v[0], v[1], tol)) &&
    tri.every((v, i) => {
      const w = tri[(i + 1) % 3];
      return grid.onOpenEdge((v[0] + w[0]) / 2, (v[1] + w[1]) / 2, tol);
    })
  )
    return 'hidden';

  // Top: faces up and lies on the authored surface.
  if (nz > 0) {
    const cx = (a[0] + b[0] + c[0]) / 3;
    const cy = (a[1] + b[1] + c[1]) / 3;
    const onTin = tri.every((v) => {
      const z = surfaceZ(grid, v, cx, cy);
      return z !== null && Math.abs(z - v[2]) <= tol;
    });
    if (onTin) return 'top';
  }
  return 'cut';
};

const cache = new WeakMap<MeshData, { key: string; out: TerrainCutSurface[] }>();

/**
 * The display slices of a terrain that is a boolean target: the surviving top
 * surface split per region (shape of `terrainSurfaces`), plus one `cut` slice
 * for the faces the operation exposed. Returns null when there is no cut body
 * (not a target, engine not ready, or the boolean failed): the caller then
 * draws the plain `terrainSurfaces`. An empty array is a valid result (an
 * intersect that leaves nothing): the caller draws nothing.
 */
export const terrainCutSurfaces = (model: SceneModel, t: Terrain): TerrainCutSurface[] | null => {
  const r = terrainBooleanResult(model, t.id);
  if (!r || !r.mesh || r.status.state !== 'ok' || r.capZ === null) return null;
  const body = r.mesh;
  const capZ = r.capZ;
  const tkey = r.tkey;
  const base = terrainBaseMesh(t, tkey);
  if (!base) return null;
  // The body is the cached boolean result (same object while its chain is
  // unchanged); the key adds what the slicing reads besides the body.
  const key = `${tkey}|${capZ}`;
  const hit = cache.get(body);
  if (hit && hit.key === key) return hit.out;

  const grid = tinGrid(base);
  const tol = toleranceFor(body);
  const p = body.positions;
  const idx = body.indices;
  const vert = (i: number): Vec3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];

  const tops: [Vec3, Vec3, Vec3][] = [];
  const cut: number[] = [];
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const tri: [Vec3, Vec3, Vec3] = [vert(idx[i]), vert(idx[i + 1]), vert(idx[i + 2])];
    const cls = classifyCutTriangle(tri, grid, capZ, tol);
    if (cls === 'top') tops.push(tri);
    else if (cls === 'cut') for (const v of tri) cut.push(v[0], v[1], v[2]);
  }

  const out: TerrainCutSurface[] = [];
  if (tops.length > 0) {
    const clipped = clipTrianglesToRegions(tops, t);
    const byRegion = new Map<Id | null, { materialId: Id | null; idx: number[] }>();
    for (let i = 0; i < clipped.triRegion.length; i++) {
      const region = clipped.triRegion[i];
      let bucket = byRegion.get(region);
      if (!bucket) byRegion.set(region, (bucket = { materialId: clipped.triMaterial[i], idx: [] }));
      bucket.idx.push(clipped.indices[i * 3], clipped.indices[i * 3 + 1], clipped.indices[i * 3 + 2]);
    }
    for (const [regionId, { materialId, idx: ri }] of byRegion) {
      out.push({ kind: 'top', regionId, materialId, positions: clipped.positions, indices: Uint32Array.from(ri) });
    }
  }
  if (cut.length > 0) {
    const positions = Float32Array.from(cut);
    const indices = new Uint32Array(cut.length / 3);
    for (let i = 0; i < indices.length; i++) indices[i] = i;
    out.push({ kind: 'cut', regionId: null, materialId: null, positions, indices });
  }
  cache.set(body, { key, out });
  return out;
};
