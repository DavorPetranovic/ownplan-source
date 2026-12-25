/**
 * Mesh for a solid of revolution (the lathe verb, `RevolveSolid`).
 *
 * A closed profile (cross-section, in the XY plan) is revolved around a **plan
 * axis** into 3D: each profile vertex at perpendicular distance `d` from the
 * axis sweeps a circle in the plane spanned by its radial (in-plan) direction
 * and +Z, so `Q(φ) = foot + cos(φ)·radial + sin(φ)·d·ẑ`. The profile boundary
 * swept through angular slices gives the side surface; a full 2π sweep wraps
 * closed (a torus-like solid, no caps), a partial sweep is closed by the filled
 * cross-section at each end. Renderer-agnostic `MeshData`, like extrude.ts.
 */

import { triangulateFlat } from '../blocks/polygon-triangulation-2d';
import { type Vec2 } from '../geometry/vec2';
import { ARC_TOL_MM } from '../geometry/arc';
import { type SceneModel, type RevolveSolid, type Id, LEVEL_0_ID } from '../types';
import { profileRing } from '../model';
import { variableFor, ringAtRadius, effectiveVariableValue } from '../variables';
import { type MeshData } from './extrude';

/** Max angular slices for one revolve (keeps a huge sweep bounded). */
const MAX_SLICES = 512;

/**
 * Revolve a closed `ring` (XY) around the plan axis (`axisOrigin`, `axisDir`) by
 * signed `sweep` radians, with the profile plane at `baseZ`. Returns a
 * watertight {@link MeshData}, or null when degenerate — fewer than 3 points, a
 * near-zero sweep or axis, a profile hugging the axis (no radius), or a profile
 * that **straddles** the axis (the revolve would self-intersect).
 */
export const revolveOutline = (
  ring: Vec2[],
  axisOrigin: Vec2,
  axisDir: Vec2,
  sweep: number,
  baseZ: number,
  tolerance = ARC_TOL_MM,
): MeshData | null => {
  const n = ring.length;
  if (n < 3 || Math.abs(sweep) < 1e-6) return null;
  const axLen = Math.hypot(axisDir[0], axisDir[1]);
  if (axLen < 1e-9) return null;
  const ax: Vec2 = [axisDir[0] / axLen, axisDir[1] / axLen];
  const nrm: Vec2 = [-ax[1], ax[0]]; // axis left normal → signed side of a point

  // Per-vertex foot on the axis, radial vector, and distance; plus straddle test.
  const foot: Vec2[] = [];
  const rad: Vec2[] = [];
  const dist: number[] = [];
  let maxD = 0;
  let anyPos = false;
  let anyNeg = false;
  for (const p of ring) {
    const rel: Vec2 = [p[0] - axisOrigin[0], p[1] - axisOrigin[1]];
    const t = rel[0] * ax[0] + rel[1] * ax[1];
    const f: Vec2 = [axisOrigin[0] + ax[0] * t, axisOrigin[1] + ax[1] * t];
    const r: Vec2 = [p[0] - f[0], p[1] - f[1]];
    const d = Math.hypot(r[0], r[1]);
    foot.push(f);
    rad.push(r);
    dist.push(d);
    if (d > maxD) maxD = d;
    const side = rel[0] * nrm[0] + rel[1] * nrm[1];
    if (side > 1e-6) anyPos = true;
    else if (side < -1e-6) anyNeg = true;
  }
  if (maxD < 1e-9) return null;
  if (anyPos && anyNeg) return null; // straddles the axis

  // Angular slices: bound the sagitta of the largest radius by `tolerance`.
  const full = Math.abs(sweep) >= 2 * Math.PI - 1e-6;
  const maxStep = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tolerance / maxD)));
  const steps = Math.max(2, Math.min(MAX_SLICES, Math.ceil(Math.abs(sweep) / Math.max(1e-3, maxStep))));
  const sliceCount = full ? steps : steps + 1; // full wraps slice `steps` → slice 0

  const positions: number[] = [];
  const indices: number[] = [];
  for (let a = 0; a < sliceCount; a++) {
    const phi = sweep * (a / steps);
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    for (let i = 0; i < n; i++) {
      positions.push(foot[i][0] + c * rad[i][0], foot[i][1] + c * rad[i][1], baseZ + s * dist[i]);
    }
  }
  // Vertex index of slice `a`, profile vertex `i` (full sweep wraps the last slice).
  const vi = (a: number, i: number): number => (full && a === steps ? 0 : a) * n + i;

  // Side surface: skin slice a → a+1 around the profile. Watertight by
  // construction — every interior edge is shared by two quads (horizontals pair
  // a slice's bottom quads with the previous slice's tops; verticals pair
  // neighbouring quads; the full sweep wraps the seam).
  for (let a = 0; a < steps; a++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const b0 = vi(a, i);
      const b1 = vi(a, j);
      const t0 = vi(a + 1, i);
      const t1 = vi(a + 1, j);
      indices.push(b0, b1, t1);
      indices.push(b0, t1, t0);
    }
  }

  // End caps for a partial sweep: the filled cross-section at φ=0 and φ=sweep.
  // Earcut the profile once in 2D (same topology at every slice) and place the
  // triangles on each end ring, wound to reverse that end's side-boundary edges.
  if (!full) {
    const flat: number[] = [];
    for (const p of ring) flat.push(p[0], p[1]);
    const tris = triangulateFlat(flat, []);
    for (let k = 0; k < tris.length; k += 3) {
      const a0 = tris[k];
      const b0 = tris[k + 1];
      const c0 = tris[k + 2];
      // Start cap (slice 0): reverse of earcut winding. End cap (slice steps):
      // earcut winding. This pairs each cap edge with the side's boundary edge.
      indices.push(vi(0, a0), vi(0, c0), vi(0, b0));
      indices.push(vi(steps, a0), vi(steps, b0), vi(steps, c0));
    }
  }

  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
};

/**
 * Revolve a closed `ring` around a **vertical** world axis standing at
 * `axisOrigin` (the upright lathe — what the Sweep Editor produces). The sketch
 * profile reads as (across, up): a vertex's signed distance from the axis line
 * (`axisDir`'s right normal) is its **radius**, and its distance *along* `axisDir`
 * is its **height**, so `P(φ) = (Oₓ + r·cosφ, O_y + r·sinφ, baseZ + t)`. The body
 * therefore stands up in +Z around the vertical line through `axisOrigin`
 * (columns, balusters, vases; a quarter-circle → a dome). Same watertight side +
 * cap topology as {@link revolveOutline}; only the per-vertex placement differs.
 * Returns null on the same degeneracies (fewer than 3 pts, tiny sweep/axis, a
 * profile hugging or **straddling** the axis).
 */
export const revolveUprightOutline = (
  ring: Vec2[],
  axisOrigin: Vec2,
  axisDir: Vec2,
  sweep: number,
  baseZ: number,
  tolerance = ARC_TOL_MM,
): MeshData | null => {
  const n = ring.length;
  if (n < 3 || Math.abs(sweep) < 1e-6) return null;
  const axLen = Math.hypot(axisDir[0], axisDir[1]);
  if (axLen < 1e-9) return null;
  const ax: Vec2 = [axisDir[0] / axLen, axisDir[1] / axLen]; // along-axis = "up" (height)
  const rn: Vec2 = [ax[1], -ax[0]]; // right normal → signed radius across the axis

  // Per-vertex signed radius (across) + height (along the axis); plus straddle test.
  const rad: number[] = [];
  const hgt: number[] = [];
  let maxR = 0;
  let anyPos = false;
  let anyNeg = false;
  for (const p of ring) {
    const dx = p[0] - axisOrigin[0];
    const dy = p[1] - axisOrigin[1];
    const r = dx * rn[0] + dy * rn[1];
    const t = dx * ax[0] + dy * ax[1];
    rad.push(r);
    hgt.push(t);
    const ar = Math.abs(r);
    if (ar > maxR) maxR = ar;
    if (r > 1e-6) anyPos = true;
    else if (r < -1e-6) anyNeg = true;
  }
  if (maxR < 1e-9) return null;
  if (anyPos && anyNeg) return null; // straddles the axis

  const full = Math.abs(sweep) >= 2 * Math.PI - 1e-6;
  const maxStep = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tolerance / maxR)));
  const steps = Math.max(2, Math.min(MAX_SLICES, Math.ceil(Math.abs(sweep) / Math.max(1e-3, maxStep))));
  const sliceCount = full ? steps : steps + 1;

  const positions: number[] = [];
  const indices: number[] = [];
  for (let a = 0; a < sliceCount; a++) {
    const phi = sweep * (a / steps);
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    for (let i = 0; i < n; i++) {
      const r = rad[i];
      positions.push(axisOrigin[0] + r * c, axisOrigin[1] + r * s, baseZ + hgt[i]);
    }
  }
  const vi = (a: number, i: number): number => (full && a === steps ? 0 : a) * n + i;

  // Side surface + end caps: identical index scheme to revolveOutline (watertight
  // by construction). Winding matches the +Z-up build so outward faces stay
  // outward under the vertical-lathe placement.
  for (let a = 0; a < steps; a++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const b0 = vi(a, i);
      const b1 = vi(a, j);
      const t0 = vi(a + 1, i);
      const t1 = vi(a + 1, j);
      indices.push(b0, t1, b1);
      indices.push(b0, t0, t1);
    }
  }
  if (!full) {
    const flat: number[] = [];
    for (const p of ring) flat.push(p[0], p[1]);
    const tris = triangulateFlat(flat, []);
    for (let k = 0; k < tris.length; k += 3) {
      const a0 = tris[k];
      const b0 = tris[k + 1];
      const c0 = tris[k + 2];
      indices.push(vi(0, a0), vi(0, b0), vi(0, c0));
      indices.push(vi(steps, a0), vi(steps, c0), vi(steps, b0));
    }
  }

  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
};

/**
 * Effective sweep of a revolve: its instance 'sweepAngle' variable (v46), else
 * its 'angle' parameter (degrees→radians), else the fixed value.
 */
export const resolveRevolveSweep = (model: SceneModel, revolve: RevolveSolid): number => {
  const v = variableFor(revolve.variables, 'sweepAngle');
  if (v) return ((effectiveVariableValue(model, revolve.variables, v.id) ?? v.value) * Math.PI) / 180;
  if (revolve.sweepAngleParameterId) {
    const p = model.parameters[revolve.sweepAngleParameterId];
    if (p) return (p.value * Math.PI) / 180;
  }
  return revolve.sweepAngle;
};

/**
 * A section's profile ring with its instance variables applied (v46): a bound
 * `sectionRadius` scales the ring radially about the axis so the section's
 * widest point sits at the variable's value. Applied HERE — the single ring
 * source — so the 3D body, the plan footprint, and the HLR projection all
 * derive from the same driven shape.
 */
const sectionRing = (model: SceneModel, revolve: RevolveSolid, sectionIndex: number): Vec2[] => {
  const ring = profileRing(model, revolve.sections[sectionIndex].profileId);
  const v = variableFor(revolve.variables, 'sectionRadius', sectionIndex);
  return v ? ringAtRadius(ring, revolve.axisOrigin, revolve.axisDir, v.value) : ring;
};

/** Watertight body for one section (its profile revolved), or null if degenerate. */
const sectionMesh = (model: SceneModel, revolve: RevolveSolid, sectionIndex: number): MeshData | null => {
  const ring = sectionRing(model, revolve, sectionIndex);
  if (ring.length < 3) return null;
  const baseZ = (model.levels[revolve.levelId ?? LEVEL_0_ID]?.elevation ?? 0) + (revolve.baseOffset ?? 0);
  const sweep = resolveRevolveSweep(model, revolve);
  return revolve.upright
    ? revolveUprightOutline(ring, revolve.axisOrigin, revolve.axisDir, sweep, baseZ)
    : revolveOutline(ring, revolve.axisOrigin, revolve.axisDir, sweep, baseZ);
};

/**
 * One body per section, each tagged with its effective material (its own, else the
 * revolve's default). The renderer draws one mesh per entry so sections can differ
 * in material; degenerate sections are skipped.
 */
export const revolveSectionMeshes = (model: SceneModel, revolve: RevolveSolid): { materialId?: Id; mesh: MeshData }[] => {
  const out: { materialId?: Id; mesh: MeshData }[] = [];
  for (let i = 0; i < revolve.sections.length; i++) {
    const mesh = sectionMesh(model, revolve, i);
    if (mesh) out.push({ materialId: revolve.sections[i].materialId ?? revolve.materialId, mesh });
  }
  return out;
};

/** Concatenate meshes into one (offsetting indices) — null if empty. */
const mergeMeshes = (parts: MeshData[]): MeshData | null => {
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  const np = parts.reduce((n, p) => n + p.positions.length, 0);
  const ni = parts.reduce((n, p) => n + p.indices.length, 0);
  const positions = new Float32Array(np);
  const indices = new Uint32Array(ni);
  let po = 0;
  let io = 0;
  let base = 0;
  for (const p of parts) {
    positions.set(p.positions, po);
    for (let k = 0; k < p.indices.length; k++) indices[io + k] = p.indices[k] + base;
    po += p.positions.length;
    io += p.indices.length;
    base += p.positions.length / 3;
  }
  return { positions, indices };
};

/** Merged watertight solid across all sections — for booleans and the mesh map. */
export const buildRevolveMesh = (model: SceneModel, revolve: RevolveSolid): MeshData | null =>
  mergeMeshes(revolveSectionMeshes(model, revolve).map((s) => s.mesh));

/**
 * 2D plan **footprint** of a revolve: the convex hull of its body projected onto
 * XY. A revolve stores no plan geometry (its profile is a radius/height
 * cross-section), so the footprint is derived from the same per-section meshes the
 * 3D renderer uses — every body vertex flattened to XY, hulled into one clean ring.
 * Empty when the revolve is degenerate.
 *
 * The hull is a deliberate approximation: it reads correctly for the common full
 * lathe (a disc/annulus → its bounding circle) and gives a clean, selectable plan
 * body for every revolve, but it fills the notch of a partial sweep and the bore
 * of a hollow section. A future refinement can compute the exact annular sector.
 */
export const revolveFootprint = (model: SceneModel, revolve: RevolveSolid): Vec2[] => {
  const pts: Vec2[] = [];
  for (const { mesh } of revolveSectionMeshes(model, revolve)) {
    for (let i = 0; i < mesh.positions.length; i += 3) pts.push([mesh.positions[i], mesh.positions[i + 1]]);
  }
  return convexHull(pts);
};

/**
 * Convex hull (Andrew's monotone chain) of `pts`, CCW, without the closing repeat.
 * Returns a copy of the input when fewer than 3 hull points survive.
 */
const convexHull = (pts: Vec2[]): Vec2[] => {
  if (pts.length < 3) return pts.slice();
  const sorted = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Vec2[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  return hull.length >= 3 ? hull : pts.slice();
};

/** All revolve solids, keyed by id (merged; skips degenerate ones). */
export const revolveMeshes = (model: SceneModel): Record<Id, MeshData> => {
  const out: Record<Id, MeshData> = {};
  for (const r of Object.values(model.revolves)) {
    const mesh = buildRevolveMesh(model, r);
    if (mesh) out[r.id] = mesh;
  }
  return out;
};
