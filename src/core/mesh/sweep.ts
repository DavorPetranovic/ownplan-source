/**
 * Mesh for a swept solid (`SweepSolid`): a closed cross-section profile swept
 * along an open rail path.
 *
 * The rail is a plan polyline (arcs tessellated). At each rail **station** the
 * profile is placed in the vertical plane perpendicular to the rail's plan
 * tangent: the profile's local x becomes the horizontal offset along the
 * station's left-normal, its local y the height above `baseZ`. Consecutive
 * stations are skinned into the side surface; the open ends are closed by the
 * filled cross-section — the same side+cap topology `revolveOutline` uses
 * (watertight, consistently wound by construction).
 */

import { triangulateFlat } from '../blocks/polygon-triangulation-2d';
import { type Vec2 } from '../geometry/vec2';
import { tessellateEdgePoints, ARC_TOL_MM } from '../geometry/arc';
import { type SceneModel, type SweepSolid, type Id, LEVEL_0_ID } from '../types';
import { profileRing, profileEdges } from '../model';
import { type MeshData } from './extrude';

/**
 * Per-station unit left normal of a rail polyline: the tangent is a central
 * difference (one-sided at the ends) and a degenerate segment reuses the
 * previous frame. It is the in-plan direction a cross-section's x offset rides
 * along, shared by the mesh and the plan footprint so the two agree.
 */
export const railNormals = (rail: Vec2[]): Vec2[] => {
  const stations = rail.length;
  const perp: Vec2[] = [];
  let prevP: Vec2 = [0, 1];
  for (let k = 0; k < stations; k++) {
    const a = rail[Math.max(0, k - 1)];
    const b = rail[Math.min(stations - 1, k + 1)];
    const tx = b[0] - a[0];
    const ty = b[1] - a[1];
    const len = Math.hypot(tx, ty);
    if (len < 1e-9) {
      perp.push(prevP);
      continue;
    }
    const p: Vec2 = [-ty / len, tx / len];
    perp.push(p);
    prevP = p;
  }
  return perp;
};

/**
 * Sweep a closed `profile` (local x = perpendicular offset, y = height) along
 * the open `rail` polyline, with the level plane at `baseZ`. Returns a watertight
 * {@link MeshData}, or null when degenerate (fewer than 3 profile points or 2
 * rail stations).
 */
export const sweepOutline = (profile: Vec2[], rail: Vec2[], baseZ: number): MeshData | null => {
  const n = profile.length;
  const stations = rail.length;
  if (n < 3 || stations < 2) return null;

  const perp = railNormals(rail);

  const positions: number[] = [];
  const indices: number[] = [];
  for (let k = 0; k < stations; k++) {
    const r = rail[k];
    const p = perp[k];
    for (let i = 0; i < n; i++) {
      positions.push(r[0] + profile[i][0] * p[0], r[1] + profile[i][0] * p[1], baseZ + profile[i][1]);
    }
  }
  const vi = (k: number, i: number): number => k * n + i;

  // Side surface: skin station k → k+1 around the profile (same watertight quad
  // winding as revolveOutline; interior edges cancel, ends closed by caps).
  for (let k = 0; k < stations - 1; k++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const b0 = vi(k, i);
      const b1 = vi(k, j);
      const t0 = vi(k + 1, i);
      const t1 = vi(k + 1, j);
      indices.push(b0, b1, t1);
      indices.push(b0, t1, t0);
    }
  }

  // End caps: the filled cross-section at the first and last stations, wound to
  // reverse each end's side-boundary edges.
  const flat: number[] = [];
  for (const p of profile) flat.push(p[0], p[1]);
  const tris = triangulateFlat(flat, []);
  const last = stations - 1;
  for (let t = 0; t < tris.length; t += 3) {
    const a0 = tris[t];
    const b0 = tris[t + 1];
    const c0 = tris[t + 2];
    indices.push(vi(0, a0), vi(0, c0), vi(0, b0)); // start cap (reversed)
    indices.push(vi(last, a0), vi(last, b0), vi(last, c0)); // end cap (earcut winding)
  }

  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
};

/** The ordered polyline of an open rail profile, arc edges tessellated. */
export const railPolyline = (model: SceneModel, railProfileId: Id, tolerance = ARC_TOL_MM): Vec2[] => {
  const edges = profileEdges(model, railProfileId);
  if (edges.length === 0) return [];
  const out: Vec2[] = [];
  edges.forEach((e, ei) => {
    const pts = tessellateEdgePoints(e, tolerance);
    // Drop each edge's first point except the very first (it repeats the prior end).
    for (let i = ei === 0 ? 0 : 1; i < pts.length; i++) out.push([pts[i][0], pts[i][1]]);
  });
  return out;
};

/**
 * Anchor a drawn profile as a cross-section: centre it on the rail across its
 * width (local x) and rest it on the level (local y starts at 0). Without this a
 * plan-drawn region would ride the rail offset by its plan location (metres away,
 * metres tall). Returns a copy in cross-section-local coordinates.
 */
export const anchorSection =(profile: Vec2[]): Vec2[] => {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  for (const p of profile) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
  }
  const cx = (minX + maxX) / 2;
  return profile.map((p) => [p[0] - cx, p[1] - minY] as Vec2);
};

/** Build the watertight swept solid for a sweep definition, or null if degenerate. */
export const buildSweepMesh = (model: SceneModel, sweep: SweepSolid): MeshData | null => {
  const profile = profileRing(model, sweep.profileId);
  const rail = railPolyline(model, sweep.railProfileId);
  if (profile.length < 3 || rail.length < 2) return null;
  const baseZ = model.levels[sweep.levelId ?? LEVEL_0_ID]?.elevation ?? 0;
  return sweepOutline(anchorSection(profile), rail, baseZ);
};

/** All swept solids, keyed by id (skips degenerate ones). */
export const sweepMeshes = (model: SceneModel): Record<Id, MeshData> => {
  const out: Record<Id, MeshData> = {};
  for (const s of Object.values(model.sweeps)) {
    const mesh = buildSweepMesh(model, s);
    if (mesh) out[s.id] = mesh;
  }
  return out;
};
