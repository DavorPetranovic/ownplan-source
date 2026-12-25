/**
 * Terrain (site) surface derivation. A `Terrain` stores only its *authoring*
 * inputs — a boundary outline plus interior contours (break-lines) and spot
 * points, each carrying an elevation (Z). This module derives the visible
 * surface from those inputs, exactly as `mesh/extrude.ts` derives a solid from
 * profiles: store the inputs, derive the geometry.
 *
 * The triangulation is a **constrained Delaunay** TIN (via `cdt2d`): the
 * boundary and every contour are honoured as break-lines (no triangle crosses a
 * ridge), and triangles outside the boundary are dropped (`exterior:false`).
 * `cdt2d` adds no Steiner points, so every output vertex is an input vertex with
 * a known elevation — no Z interpolation is needed to build the surface.
 */

import { terrainTinCdt, triangulateCdt } from '../blocks/terrain-tin-cdt';
import { clipSegmentToRegion, type ClipRegion } from '../geometry/clipPolygon';
import { type SceneModel, type Terrain, type TerrainRegion, type Id } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { type Vec3 } from '../geometry/vec3';
import { type MeshData } from '../mesh/extrude';
import { terrainKey } from '../hash';

/** Merge vertices closer than this (mm) so coincident endpoints collapse. */
const DEDUP_EPS = 1e-4;

interface Accum {
  points: [number, number][]; // unique XY, indexed
  z: number[]; // elevation per unique point
  edges: [number, number][]; // constraint (break-line) edges as index pairs
  key: Map<string, number>; // quantized XY → index
}

const keyOf = (x: number, y: number): string =>
  `${Math.round(x / DEDUP_EPS)}|${Math.round(y / DEDUP_EPS)}`;

/** Intern a 3D vertex, returning its unique index. First Z wins on a collision. */
const intern = (acc: Accum, p: Vec3): number => {
  const k = keyOf(p[0], p[1]);
  const existing = acc.key.get(k);
  if (existing !== undefined) return existing;
  const idx = acc.points.length;
  acc.points.push([p[0], p[1]]);
  acc.z.push(p[2]);
  acc.key.set(k, idx);
  return idx;
};

/** Add constraint edges along consecutive vertices of a polyline (or ring). */
const addChain = (acc: Accum, verts: Vec3[], closed: boolean): void => {
  const idx = verts.map((v) => intern(acc, v));
  const n = idx.length;
  const limit = closed ? n : n - 1;
  for (let i = 0; i < limit; i++) {
    const a = idx[i];
    const b = idx[(i + 1) % n];
    if (a !== b) acc.edges.push([a, b]);
  }
};

/** A point within this distance (mm) of a constraint edge's interior is on it. */
const ON_EDGE_EPS = 1e-2;

/**
 * Make the constraint edges **conform** to the point set: wherever a vertex lies
 * on the interior of a constraint edge (a T-junction — e.g. a contour trimmed to
 * end on a boundary edge), split that edge at the vertex so the vertex becomes a
 * shared endpoint of both. `cdt2d` requires every vertex that touches a
 * constraint to be an endpoint of it; without this a contour meeting the boundary
 * produces an invalid (vertex-on-edge) input and no surface is built. The shared
 * vertex keeps the contour's elevation, so the boundary rises to meet the contour.
 */
const conformEdges = (
  points: [number, number][],
  edges: [number, number][],
): [number, number][] => {
  const out: [number, number][] = [];
  const seen = new Set<string>();
  const add = (a: number, b: number) => {
    if (a === b) return;
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push([a, b]);
  };

  for (const [ia, ib] of edges) {
    const ax = points[ia][0];
    const ay = points[ia][1];
    const dx = points[ib][0] - ax;
    const dy = points[ib][1] - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) continue;

    const hits: { k: number; t: number }[] = [];
    for (let k = 0; k < points.length; k++) {
      if (k === ia || k === ib) continue;
      const t = ((points[k][0] - ax) * dx + (points[k][1] - ay) * dy) / lenSq;
      if (t <= 0 || t >= 1) continue; // only interior points split the edge
      const projX = ax + dx * t;
      const projY = ay + dy * t;
      if (Math.hypot(points[k][0] - projX, points[k][1] - projY) <= ON_EDGE_EPS) hits.push({ k, t });
    }

    if (hits.length === 0) {
      add(ia, ib);
      continue;
    }
    hits.sort((p, q) => p.t - q.t);
    let prev = ia;
    for (const h of hits) {
      add(prev, h.k);
      prev = h.k;
    }
    add(prev, ib);
  }
  return out;
};

/** A raw triangulated surface: deduped points (XY), per-point Z, and triangles. */
interface Tin {
  points: [number, number][];
  z: number[];
  tris: [number, number, number][];
}

/**
 * Conform + run cdt2d on an accumulator. Null if degenerate or cdt2d throws.
 * `exterior:false` drops triangles outside the boundary loop (the only closed
 * constraint; contours are open break-lines that enclose no area).
 */
const triangulateAccum = (acc: Accum): Tin | null => {
  if (acc.points.length < 3) return null;
  // Split constraint edges at any vertex lying on them (T-junctions) so a contour
  // meeting the boundary shares that vertex — otherwise the input is invalid
  // (for an engine that needs it: cdt2d does).
  const edges = terrainTinCdt.get().caps.requiresConformedEdges ? conformEdges(acc.points, acc.edges) : acc.edges;
  // `cdt2d` requires non-crossing constraints; an out-of-bounds edit could still
  // produce a crossing. Fail soft rather than throwing through the renderer. A
  // crossing resolved with new points has no input Z there: also null (port @1).
  const r = triangulateCdt({ points: acc.points, edges, delaunay: true, exterior: 'drop' });
  if (!r.ok || r.value.added?.length) return null;
  const tris = r.value.triangles;
  return tris.length === 0 ? null : { points: acc.points, z: acc.z, tris };
};

/**
 * Add a contour chain **clipped to the usable surface** (inside the boundary,
 * outside every hole). cdt2d requires non-crossing constraints: a contour that
 * crossed a hole rim (or ran past the boundary) made the triangulation throw
 * and the whole surface vanish (dev-note bug). Each kept sub-segment keeps the
 * contour's elevation, interpolated at the cut points.
 */
const addClippedChain = (acc: Accum, verts: Vec3[], closed: boolean, region: ClipRegion): void => {
  const n = verts.length;
  const limit = closed ? n : n - 1;
  for (let i = 0; i < limit; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const a2: Vec2 = [a[0], a[1]];
    const b2: Vec2 = [b[0], b[1]];
    const len2 = (b2[0] - a2[0]) ** 2 + (b2[1] - a2[1]) ** 2;
    if (len2 === 0) continue;
    for (const [p, q] of clipSegmentToRegion(a2, b2, region)) {
      const zAt = (pt: Vec2): number => {
        const t = ((pt[0] - a2[0]) * (b2[0] - a2[0]) + (pt[1] - a2[1]) * (b2[1] - a2[1])) / len2;
        return a[2] + Math.min(1, Math.max(0, t)) * (b[2] - a[2]);
      };
      const ia = intern(acc, [p[0], p[1], zAt(p)]);
      const ib = intern(acc, [q[0], q[1], zAt(q)]);
      if (ia !== ib) acc.edges.push([ia, ib]);
    }
  }
};

/** The base accumulator: boundary loop + contour break-lines + spot vertices. */
const baseAccum = (terrain: Terrain): Accum => {
  const acc: Accum = { points: [], z: [], edges: [], key: new Map() };
  // Boundary: a closed constraint loop (its edges clip the exterior).
  addChain(acc, terrain.boundary, true);
  // Contours: break-lines (open chains, or closed rings), clipped to the
  // surface so they can never cross the boundary or a hole rim.
  const region: ClipRegion = {
    outer: terrain.boundary.map((pt) => [pt[0], pt[1]] as Vec2),
    holes: (terrain.holes ?? []).filter((h) => h.length >= 3).map((h) => h.map((pt) => [pt[0], pt[1]] as Vec2)),
  };
  for (const c of Object.values(terrain.contours)) {
    if (c.points.length >= 2) addClippedChain(acc, c.points, c.closed ?? false, region);
  }
  // Hole rims: closed constraint loops; their interiors are dropped after
  // triangulation (cdt2d's exterior flood stops at the outer boundary, so hole
  // interiors survive it and need the explicit centroid filter below).
  for (const h of terrain.holes ?? []) {
    if (h.length >= 3) addChain(acc, h, true);
  }
  // Spot heights: lone vertices, no constraint edges.
  for (const sp of Object.values(terrain.points)) intern(acc, sp.position);
  return acc;
};

/**
 * The terrain's base TIN: boundary + contours + spots triangulated, minus every
 * triangle whose centroid falls inside a hole ring. The single source for both
 * the mesh builder and elevation sampling, so a hole is a hole everywhere.
 */
const computeTerrainTin = (terrain: Terrain): Tin | null => {
  const tin = triangulateAccum(baseAccum(terrain));
  if (!tin) return null;
  const holes = (terrain.holes ?? []).filter((h) => h.length >= 3);
  if (holes.length === 0 || terrainTinCdt.get().caps.dropsHoleInteriors) return tin;
  const rims: Vec2[][] = holes.map((h) => h.map((p) => [p[0], p[1]] as Vec2));
  const tris = tin.tris.filter(([a, b, c]) => {
    const cx = (tin.points[a][0] + tin.points[b][0] + tin.points[c][0]) / 3;
    const cy = (tin.points[a][1] + tin.points[b][1] + tin.points[c][1]) / 3;
    return !rims.some((rim) => pointInPolygon(rim, cx, cy));
  });
  return tris.length === 0 ? null : { points: tin.points, z: tin.z, tris };
};

/**
 * TIN cache (terrain solid ops, 2026-11-11): commit structuredClones the model,
 * so identity caches miss on every edit; this one is keyed by the terrain's
 * geometry content ({@link terrainKey}) and the active CDT adapter, so a
 * rename or an unrelated edit is a hit. terrainMesh, terrainSurfaces,
 * sampleTerrainElevation and the boolean pass share it: cdt2d runs once per
 * terrain shape. Least recently used entries fall out past 16.
 *
 * Cached buffers are shared between callers: treat every returned
 * positions / indices array as read-only.
 */
const TIN_CACHE_SIZE = 16;
interface TinEntry {
  cdt: unknown;
  base?: Tin | null;
  baseMesh?: MeshData | null;
  built?: TerrainTin | null;
}
const tinCache = new Map<string, TinEntry>();

const tinEntry = (terrain: Terrain, key: string = terrainKey(terrain)): TinEntry => {
  const cdt = terrainTinCdt.get();
  const hit = tinCache.get(key);
  tinCache.delete(key);
  if (hit && hit.cdt === cdt) {
    tinCache.set(key, hit); // most recently used last
    return hit;
  }
  const e: TinEntry = { cdt };
  tinCache.set(key, e);
  while (tinCache.size > TIN_CACHE_SIZE) {
    const oldest = tinCache.keys().next().value;
    if (oldest === undefined) break;
    tinCache.delete(oldest);
  }
  return e;
};

/** Drop every cached TIN (tests; a cache never needs it for correctness). */
export const clearTerrainTinCache = (): void => tinCache.clear();

/** The base TIN of a terrain, through the cache. */
const terrainTin = (terrain: Terrain, key?: string): Tin | null => {
  const e = tinEntry(terrain, key);
  if (e.base === undefined) e.base = computeTerrainTin(terrain);
  return e.base;
};

/** Barycentric elevation sample of a raw TIN at plan (x, y), or null if outside. */
const sampleTin = (tin: Tin, x: number, y: number): number | null => {
  const { points, z, tris } = tin;
  for (const [a, b, c] of tris) {
    const ax = points[a][0];
    const ay = points[a][1];
    const bx = points[b][0];
    const by = points[b][1];
    const cx = points[c][0];
    const cy = points[c][1];
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (det === 0) continue;
    const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det;
    const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det;
    const l3 = 1 - l1 - l2;
    const e = 1e-9;
    if (l1 >= -e && l2 >= -e && l3 >= -e) return l1 * z[a] + l2 * z[b] + l3 * z[c];
  }
  return null;
};

/** Even-odd ray cast: is plan (x, y) inside the closed polygon `poly`? */
const pointInPolygon = (poly: Vec2[], x: number, y: number): boolean => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** A built terrain surface: a flat XYZ buffer + indices + per-triangle material. */
export interface TerrainTin {
  positions: Float32Array;
  /** Wound-CCW triangle indices into `positions`. */
  indices: Uint32Array;
  /** Effective material per triangle (length = indices.length / 3); null = base. */
  triMaterial: (Id | null)[];
  /** The region owning each triangle (parallel to `triMaterial`); null = base. */
  triRegion: (Id | null)[];
}

/** Interpolate Z of plan point `p` on the plane of triangle A,B,C (Vec3 each). */
const baryZ = (a: Vec3, b: Vec3, c: Vec3, px: number, py: number): number => {
  const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
  if (det === 0) return a[2];
  const l1 = ((b[1] - c[1]) * (px - c[0]) + (c[0] - b[0]) * (py - c[1])) / det;
  const l2 = ((c[1] - a[1]) * (px - c[0]) + (a[0] - c[0]) * (py - c[1])) / det;
  return l1 * a[2] + l2 * b[2] + (1 - l1 - l2) * c[2];
};

/**
 * Clip segment p0→p1 to the interior of triangle A,B,C (any winding). Returns the
 * sub-segment lying inside (parametric half-plane clip against the 3 edges), or
 * null if it misses / only grazes. Used to drop the part of a region outline edge
 * that falls within one base triangle.
 */
const clipSegTriangle = (p0: Vec2, p1: Vec2, a: Vec2, b: Vec2, c: Vec2): [Vec2, Vec2] | null => {
  const o = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]) >= 0 ? 1 : -1;
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  let t0 = 0;
  let t1 = 1;
  const edges: [Vec2, Vec2][] = [[a, b], [b, c], [c, a]];
  for (const [u, v] of edges) {
    // f >= 0 ⇒ inside this edge's half-plane (oriented by the triangle winding).
    const f0 = ((v[0] - u[0]) * (p0[1] - u[1]) - (v[1] - u[1]) * (p0[0] - u[0])) * o;
    const f1 = ((v[0] - u[0]) * (p1[1] - u[1]) - (v[1] - u[1]) * (p1[0] - u[0])) * o;
    if (f0 < 0 && f1 < 0) return null; // wholly outside this edge
    if (f0 >= 0 && f1 >= 0) continue; // wholly inside this edge
    const t = f0 / (f0 - f1); // crossing parameter
    if (f0 < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  if (t1 - t0 < 1e-9) return null; // grazes a corner/edge → no interior segment
  return [
    [p0[0] + dx * t0, p0[1] + dy * t0],
    [p0[0] + dx * t1, p0[1] + dy * t1],
  ];
};

/** Owning region at plan (x, y): the last region containing it, else null (base). */
const classifyAt = (regions: TerrainRegion[], x: number, y: number): TerrainRegion | null => {
  let owner: TerrainRegion | null = null;
  for (const r of regions) if (pointInPolygon(r.outline, x, y)) owner = r;
  return owner;
};

/**
 * Build a terrain's surface and tag every triangle with its material.
 *
 * The TIN from the boundary + contours + spots is built **once** and is the
 * authoritative surface — it is never re-triangulated, so its shape can't drift.
 * Material regions are then **intersected into** that fixed mesh: each base
 * triangle is clipped against every region outline, and any triangle the outline
 * crosses is locally re-triangulated (a small constrained pass confined to that
 * one triangle) so the cut follows the outline. Crucially, every vertex introduced
 * by the cut takes its elevation by interpolating **within the base triangle it
 * lies on** ({@link baryZ}), so each piece stays coplanar with the original — the
 * surface is identical, just subdivided. This is the manual "draw the shape on the
 * terrain, then intersect" workflow, automated.
 *
 * Each resulting triangle is assigned the `materialId` of the last region
 * containing its centroid (later regions paint over earlier), else the terrain's
 * base `materialId` (null = the default earthy look). With no regions the base TIN
 * is returned unchanged (indexed, shared vertices). A region whose outline crosses
 * a contour can make the local pass reject a triangle — that triangle is then left
 * whole and classified by its centroid (fail-soft).
 */
const buildTerrainTin = (terrain: Terrain): TerrainTin | null => {
  if (terrain.boundary.length < 3) return null;
  const e = tinEntry(terrain);
  if (e.built === undefined) e.built = computeTerrainTinSurface(terrain);
  return e.built;
};

/** The uncached body of {@link buildTerrainTin}. */
const computeTerrainTinSurface = (terrain: Terrain): TerrainTin | null => {
  const base = terrainTin(terrain);
  if (!base) return null;

  const baseMat = terrain.materialId ?? null;
  const regions = Object.values(terrain.regions ?? {}).filter((r) => r.outline.length >= 3);

  // No regions: hand back the base TIN unchanged (shared vertices, wound CCW).
  if (regions.length === 0) {
    const mesh = terrainBaseMesh(terrain);
    if (!mesh) return null;
    return {
      positions: mesh.positions,
      indices: mesh.indices,
      triMaterial: new Array(base.tris.length).fill(baseMat),
      triRegion: new Array(base.tris.length).fill(null),
    };
  }

  // Regions present: clip each base triangle against the outlines (triangle soup).
  const tris = base.tris.map(([a, b, c]): [Vec3, Vec3, Vec3] => [
    [base.points[a][0], base.points[a][1], base.z[a]],
    [base.points[b][0], base.points[b][1], base.z[b]],
    [base.points[c][0], base.points[c][1], base.z[c]],
  ]);
  return clipTrianglesToRegions(tris, terrain);
};

/**
 * The base TIN as an indexed mesh: shared vertices, every triangle wound CCW in
 * plan (normals up). It ignores material regions (they only subdivide the same
 * surface), so it is manifold by construction: what the boolean pass closes
 * into a solid. Null when the terrain has no usable surface. Cached; pass
 * `key` (its {@link terrainKey}) when the caller already has it, to skip a rehash.
 */
export const terrainBaseMesh = (terrain: Terrain, key?: string): MeshData | null => {
  if (terrain.boundary.length < 3) return null;
  const e = tinEntry(terrain, key);
  if (e.baseMesh !== undefined) return e.baseMesh;
  const base = terrainTin(terrain, key);
  if (!base) return (e.baseMesh = null);
  const positions = tinPositions(base);
  const indices = new Uint32Array(base.tris.length * 3);
  for (let i = 0; i < base.tris.length; i++) {
    const [a, b, c] = base.tris[i];
    const pa = base.points[a];
    const pb = base.points[b];
    const pc = base.points[c];
    const area2 = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pc[0] - pa[0]) * (pb[1] - pa[1]);
    indices[i * 3] = a;
    indices[i * 3 + 1] = area2 >= 0 ? b : c;
    indices[i * 3 + 2] = area2 >= 0 ? c : b;
  }
  return (e.baseMesh = { positions, indices });
};

/**
 * Intersect the terrain's material regions into a set of surface triangles
 * (the loop of {@link buildTerrainTin}, extracted so the boolean pass can
 * re-clip a cut terrain's top faces and keep region edges crisp). Each input
 * triangle (world XYZ, any winding) is clipped against every region outline
 * and locally re-triangulated where an outline crosses it; new vertices take
 * their Z on the input triangle's plane. Output is a CCW triangle soup tagged
 * per triangle with its region and material.
 */
export const clipTrianglesToRegions = (
  tris: readonly (readonly [Vec3, Vec3, Vec3])[],
  terrain: Pick<Terrain, 'materialId' | 'regions'>,
): TerrainTin => {
  const baseMat = terrain.materialId ?? null;
  const regions = Object.values(terrain.regions ?? {}).filter((r) => r.outline.length >= 3);
  const out: number[] = [];
  const triMaterial: (Id | null)[] = [];
  const triRegion: (Id | null)[] = [];
  /** Emit one triangle (wound CCW in plan) at its interpolated elevations. */
  const emit = (v0: Vec3, v1: Vec3, v2: Vec3, region: TerrainRegion | null) => {
    const area2 = (v1[0] - v0[0]) * (v2[1] - v0[1]) - (v2[0] - v0[0]) * (v1[1] - v0[1]);
    const [p, q, r] = area2 >= 0 ? [v0, v1, v2] : [v0, v2, v1];
    out.push(p[0], p[1], p[2], q[0], q[1], q[2], r[0], r[1], r[2]);
    triMaterial.push(region ? region.materialId : baseMat);
    triRegion.push(region ? region.id : null);
  };

  for (const [A, B, C] of tris) {
    const A2: Vec2 = [A[0], A[1]];
    const B2: Vec2 = [B[0], B[1]];
    const C2: Vec2 = [C[0], C[1]];
    // A triangle without a face in plan: every segment would count as inside it, and its place be filled with whole regions.
    if (Math.abs((B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1])) < 1) {
      emit(A, B, C, classifyAt(regions, (A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3));
      continue;
    }

    // Gather the region-outline segments that fall inside this triangle.
    const localPts: Vec2[] = [A2, B2, C2];
    const localKey = new Map<string, number>();
    localKey.set(keyOf(A2[0], A2[1]), 0);
    localKey.set(keyOf(B2[0], B2[1]), 1);
    localKey.set(keyOf(C2[0], C2[1]), 2);
    const intern2 = (p: Vec2): number => {
      const k = keyOf(p[0], p[1]);
      const hit = localKey.get(k);
      if (hit !== undefined) return hit;
      const idx = localPts.length;
      localPts.push(p);
      localKey.set(k, idx);
      return idx;
    };
    const localEdges: [number, number][] = [];
    for (const r of regions) {
      const o = r.outline;
      for (let k = 0; k < o.length; k++) {
        const seg = clipSegTriangle(o[k], o[(k + 1) % o.length], A2, B2, C2);
        if (!seg) continue;
        const i0 = intern2(seg[0]);
        const i1 = intern2(seg[1]);
        if (i0 !== i1) localEdges.push([i0, i1]);
      }
    }

    // Untouched triangle: keep it whole, classified by its centroid.
    if (localEdges.length === 0) {
      emit(A, B, C, classifyAt(regions, (A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3));
      continue;
    }

    // Re-triangulate just this triangle so the cut follows the outline. The hull
    // of the local points is the triangle itself, so the surface can't change.
    // A failure (or a crossing resolved with new points, port @1) keeps it whole.
    const subEdges = terrainTinCdt.get().caps.requiresConformedEdges ? conformEdges(localPts, localEdges) : localEdges;
    const local = triangulateCdt({ points: localPts, edges: subEdges, delaunay: true, exterior: 'keep' });
    const sub: [number, number, number][] = !local.ok || local.value.added?.length ? [] : local.value.triangles;
    if (sub.length === 0) {
      emit(A, B, C, classifyAt(regions, (A[0] + B[0] + C[0]) / 3, (A[1] + B[1] + C[1]) / 3));
      continue;
    }
    for (const [s0, s1, s2] of sub) {
      const q0 = localPts[s0];
      const q1 = localPts[s1];
      const q2 = localPts[s2];
      const cx = (q0[0] + q1[0] + q2[0]) / 3;
      const cy = (q0[1] + q1[1] + q2[1]) / 3;
      emit(
        [q0[0], q0[1], baryZ(A, B, C, q0[0], q0[1])],
        [q1[0], q1[1], baryZ(A, B, C, q1[0], q1[1])],
        [q2[0], q2[1], baryZ(A, B, C, q2[0], q2[1])],
        classifyAt(regions, cx, cy),
      );
    }
  }

  const positions = Float32Array.from(out);
  const indices = new Uint32Array(triMaterial.length * 3);
  for (let i = 0; i < indices.length; i++) indices[i] = i; // soup: sequential
  return { positions, indices, triMaterial, triRegion };
};

/** Pack a raw TIN's points into a flat XYZ position buffer. */
const tinPositions = (tin: Tin): Float32Array => {
  const positions = new Float32Array(tin.points.length * 3);
  for (let i = 0; i < tin.points.length; i++) {
    positions[i * 3] = tin.points[i][0];
    positions[i * 3 + 1] = tin.points[i][1];
    positions[i * 3 + 2] = tin.z[i];
  }
  return positions;
};

/** Spatial index over a TIN mesh (see {@link tinGrid}). */
export interface TinGrid {
  /** Surface elevation at plan (x, y), or null outside every triangle. */
  zAt(x: number, y: number): number | null;
  /** Whether plan (x, y) lies within `tol` of an open (boundary or hole-rim) edge. */
  onOpenEdge(x: number, y: number, tol: number): boolean;
  /** Number of open edges (0 for a closed mesh). */
  openEdgeCount: number;
}

/**
 * A uniform plan grid over a TIN (any indexed or soup MeshData that is a
 * height field): triangles and open edges are bucketed by bounding box, so
 * point queries touch a handful of candidates. Open edges are directed edges
 * with no reverse twin, matched on positions welded at 1e-3 mm.
 */
export const tinGrid = (tin: MeshData): TinGrid => {
  const p = tin.positions;
  const idx = tin.indices;
  const nTri = Math.floor(idx.length / 3);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    if (p[i] < x0) x0 = p[i];
    if (p[i] > x1) x1 = p[i];
    if (p[i + 1] < y0) y0 = p[i + 1];
    if (p[i + 1] > y1) y1 = p[i + 1];
  }
  const empty: TinGrid = { zAt: () => null, onOpenEdge: () => false, openEdgeCount: 0 };
  if (nTri === 0 || !(x1 >= x0) || !(y1 >= y0)) return empty;
  const n = Math.max(1, Math.min(512, Math.ceil(Math.sqrt(nTri))));
  const w = Math.max(x1 - x0, 1e-9);
  const h = Math.max(y1 - y0, 1e-9);
  const cx = (x: number) => Math.min(n - 1, Math.max(0, Math.floor(((x - x0) / w) * n)));
  const cy = (y: number) => Math.min(n - 1, Math.max(0, Math.floor(((y - y0) / h) * n)));
  const bucketBox = (cells: number[][], item: number, ax: number, ay: number, bx: number, by: number) => {
    for (let j = cy(ay); j <= cy(by); j++) for (let i = cx(ax); i <= cx(bx); i++) (cells[j * n + i] ??= []).push(item);
  };

  const triCells: number[][] = new Array(n * n);
  for (let t = 0; t < nTri; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    bucketBox(
      triCells, t,
      Math.min(p[a], p[b], p[c]), Math.min(p[a + 1], p[b + 1], p[c + 1]),
      Math.max(p[a], p[b], p[c]), Math.max(p[a + 1], p[b + 1], p[c + 1]),
    );
  }

  // Open edges: directed edges whose reverse never occurs.
  const KEY = 1e-3;
  const vk = (k: number) => `${Math.round(p[k] / KEY)},${Math.round(p[k + 1] / KEY)},${Math.round(p[k + 2] / KEY)}`;
  const directed = new Set<string>();
  for (let t = 0; t < nTri; t++) {
    const v = [idx[t * 3] * 3, idx[t * 3 + 1] * 3, idx[t * 3 + 2] * 3];
    for (let e = 0; e < 3; e++) directed.add(`${vk(v[e])}>${vk(v[(e + 1) % 3])}`);
  }
  const open: number[] = []; // [ax, ay, bx, by] per open edge
  for (let t = 0; t < nTri; t++) {
    const v = [idx[t * 3] * 3, idx[t * 3 + 1] * 3, idx[t * 3 + 2] * 3];
    for (let e = 0; e < 3; e++) {
      const s = v[e], q = v[(e + 1) % 3];
      if (!directed.has(`${vk(q)}>${vk(s)}`)) open.push(p[s], p[s + 1], p[q], p[q + 1]);
    }
  }
  const edgeCells: number[][] = new Array(n * n);
  for (let e = 0; e < open.length / 4; e++) {
    const [ax, ay, bx, by] = open.slice(e * 4, e * 4 + 4);
    bucketBox(edgeCells, e, Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by));
  }

  return {
    openEdgeCount: open.length / 4,
    zAt(x, y) {
      if (x < x0 || x > x1 || y < y0 || y > y1) return null;
      for (const t of triCells[cy(y) * n + cx(x)] ?? []) {
        const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
        const det = (p[b + 1] - p[c + 1]) * (p[a] - p[c]) + (p[c] - p[b]) * (p[a + 1] - p[c + 1]);
        if (det === 0) continue;
        const l1 = ((p[b + 1] - p[c + 1]) * (x - p[c]) + (p[c] - p[b]) * (y - p[c + 1])) / det;
        const l2 = ((p[c + 1] - p[a + 1]) * (x - p[c]) + (p[a] - p[c]) * (y - p[c + 1])) / det;
        const l3 = 1 - l1 - l2;
        const e = 1e-9;
        if (l1 >= -e && l2 >= -e && l3 >= -e) return l1 * p[a + 2] + l2 * p[b + 2] + l3 * p[c + 2];
      }
      return null;
    },
    onOpenEdge(x, y, tol) {
      const seen = new Set<number>();
      for (let j = cy(y - tol); j <= cy(y + tol); j++) {
        for (let i = cx(x - tol); i <= cx(x + tol); i++) {
          for (const e of edgeCells[j * n + i] ?? []) {
            if (seen.has(e)) continue;
            seen.add(e);
            const ax = open[e * 4], ay = open[e * 4 + 1], bx = open[e * 4 + 2], by = open[e * 4 + 3];
            const dx = bx - ax, dy = by - ay;
            const l2 = dx * dx + dy * dy;
            const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
            if (Math.hypot(x - (ax + dx * t), y - (ay + dy * t)) <= tol) return true;
          }
        }
      }
      return false;
    },
  };
};

/**
 * Build a TIN surface (positions + indices) for one terrain, or null if it has
 * no usable boundary. Triangles are wound CCW in plan so every normal points up
 * (+Z) for consistent lighting. This is the **union** surface (every triangle,
 * regardless of material region); use {@link terrainSurfaces} for the per-material
 * split.
 */
export const terrainMesh = (terrain: Terrain): MeshData | null => {
  const built = buildTerrainTin(terrain);
  if (!built) return null;
  return { positions: built.positions, indices: built.indices };
};

export const terrainMeshes = (model: SceneModel): Record<Id, MeshData> => {
  const out: Record<Id, MeshData> = {};
  for (const t of Object.values(model.terrains)) {
    const mesh = terrainMesh(t);
    if (mesh) out[t.id] = mesh;
  }
  return out;
};

/** One region's slice of a terrain surface (shares the terrain's vertex buffer). */
export interface TerrainSurface {
  /** The owning material region, or null for triangles outside every region (base). */
  regionId: Id | null;
  /** The slice's resolved material (the region's, or the terrain base's); null = default look. */
  materialId: Id | null;
  positions: Float32Array;
  indices: Uint32Array;
}

/**
 * Split a terrain surface into one {@link TerrainSurface} per material region —
 * the triangles inside each region, plus the base (everything else). Every
 * slice shares the same `positions` buffer and indexes a subset of it, so the 3D
 * layer can draw one mesh per region — with its material, and with the region's
 * own renovation status honoured. Returns [] if the terrain has no surface.
 */
export const terrainSurfaces = (terrain: Terrain): TerrainSurface[] => {
  const built = buildTerrainTin(terrain);
  if (!built) return [];
  const positions = built.positions;
  // Group triangles by owning region (null = base), preserving order. Finer
  // than the old per-material grouping (a region has one material), so the
  // material rendering is unchanged — but each region keeps its identity.
  const byRegion = new Map<Id | null, { materialId: Id | null; idx: number[] }>();
  for (let i = 0; i < built.triRegion.length; i++) {
    const region = built.triRegion[i];
    let bucket = byRegion.get(region);
    if (!bucket) byRegion.set(region, (bucket = { materialId: built.triMaterial[i], idx: [] }));
    bucket.idx.push(built.indices[i * 3], built.indices[i * 3 + 1], built.indices[i * 3 + 2]);
  }
  return Array.from(byRegion, ([regionId, { materialId, idx }]) => ({
    regionId,
    materialId,
    positions,
    indices: Uint32Array.from(idx),
  }));
};

/**
 * The base TIN as world triangles in float64 (plan XY + Z per corner), or []
 * when the terrain has no usable surface. Ignores material regions (they only
 * subdivide the same surface). Earthworks volumes read this (cut and fill).
 */
export const terrainBaseTriangles = (terrain: Terrain): [Vec3, Vec3, Vec3][] => {
  if (terrain.boundary.length < 3) return [];
  const base = terrainTin(terrain);
  if (!base) return [];
  const v = (i: number): Vec3 => [base.points[i][0], base.points[i][1], base.z[i]];
  return base.tris.map(([a, b, c]) => [v(a), v(b), v(c)]);
};

const samplerMemo = new WeakMap<Terrain, { cdt: unknown; at: (x: number, y: number) => number | null }>();

/**
 * A height reader for many queries on one terrain shape; null outside. Built
 * once per terrain record: ask for committed records only, a record still
 * being edited inside a commit would keep the reader of its first read.
 */
export const terrainSampler = (t: Terrain): ((x: number, y: number) => number | null) => {
  const cdt = terrainTinCdt.get();
  const hit = samplerMemo.get(t);
  if (hit && hit.cdt === cdt) return hit.at;
  const base = t.boundary.length >= 3 ? terrainBaseMesh(t) : null;
  const at = base ? tinGrid(base).zAt : () => null;
  samplerMemo.set(t, { cdt, at });
  return at;
};

/**
 * Interpolate the terrain elevation at plan point `p` (barycentric within the
 * containing triangle), or null if `p` lies outside every triangle. Recomputes
 * the base TIN; intended for occasional queries (snapping, labels), not per-frame.
 */
export const sampleTerrainElevation = (terrain: Terrain, p: [number, number]): number | null => {
  const base = terrainTin(terrain);
  return base ? sampleTin(base, p[0], p[1]) : null;
};
