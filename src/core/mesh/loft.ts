/**
 * Mesh for a lofted solid (`LoftSolid`): a ruled skin through a stack of closed
 * section profiles at ascending heights.
 *
 * Sections may have different vertex counts, so each is **resampled** to a
 * common count by arc length (and normalised to CCW, keeping vertex 0 so
 * corresponding starts stay aligned). Consecutive sections are then skinned
 * vertex-for-vertex — the same watertight side+cap topology sweep/revolve use —
 * and the first and last sections are earcut-capped. Ruled (straight) skin in
 * v1; smooth (spline) lofts are a later refinement.
 */

import { triangulateFlat } from '../blocks/polygon-triangulation-2d';
import { type Vec2 } from '../geometry/vec2';
import { type SceneModel, type LoftSolid, type Id, LEVEL_0_ID } from '../types';
import { profileRing } from '../model';
import { type MeshData } from './extrude';

/** Signed area of a ring (CCW positive). */
const signedArea = (pts: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

/** Force a ring CCW while keeping its first vertex (so section starts stay aligned). */
const toCCW = (pts: Vec2[]): Vec2[] => (signedArea(pts) >= 0 ? pts : [pts[0], ...pts.slice(1).reverse()]);

/** Resample a closed ring to `n` points equally spaced by arc length, from vertex 0. */
export const resampleRing = (ring: Vec2[], n: number): Vec2[] => {
  const m = ring.length;
  const seg: number[] = [];
  let total = 0;
  for (let i = 0; i < m; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % m];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    seg.push(d);
    total += d;
  }
  if (total < 1e-9) return Array.from({ length: n }, () => [ring[0][0], ring[0][1]] as Vec2);
  const step = total / n;
  const out: Vec2[] = [];
  let segIdx = 0;
  let accum = 0; // arc length at the start of ring[segIdx]
  for (let k = 0; k < n; k++) {
    const target = k * step;
    while (segIdx < m - 1 && accum + seg[segIdx] <= target) {
      accum += seg[segIdx];
      segIdx++;
    }
    const a = ring[segIdx];
    const b = ring[(segIdx + 1) % m];
    const t = seg[segIdx] > 1e-12 ? (target - accum) / seg[segIdx] : 0;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
};

/**
 * Loft a ruled solid through `sectionRings` (bottom → top) placed at world
 * heights `zs`. Returns a watertight {@link MeshData}, or null when fewer than 2
 * sections, mismatched heights, or a degenerate section.
 */
export const loftOutline = (sectionRings: Vec2[][], zs: number[]): MeshData | null => {
  const k = sectionRings.length;
  if (k < 2 || zs.length !== k) return null;
  if (sectionRings.some((r) => r.length < 3)) return null;

  const n = Math.max(3, ...sectionRings.map((r) => r.length));
  const rings = sectionRings.map((r) => resampleRing(toCCW(r), n));

  const positions: number[] = [];
  const indices: number[] = [];
  for (let s = 0; s < k; s++) {
    for (let i = 0; i < n; i++) positions.push(rings[s][i][0], rings[s][i][1], zs[s]);
  }
  const vi = (s: number, i: number): number => s * n + i;

  // Side surface: skin section s → s+1 (same watertight quad winding as sweep).
  for (let s = 0; s < k - 1; s++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const b0 = vi(s, i);
      const b1 = vi(s, j);
      const t0 = vi(s + 1, i);
      const t1 = vi(s + 1, j);
      indices.push(b0, b1, t1);
      indices.push(b0, t1, t0);
    }
  }

  // End caps: earcut the bottom section (reversed) and the top section.
  const cap = (s: number, reversed: boolean) => {
    const flat: number[] = [];
    for (const p of rings[s]) flat.push(p[0], p[1]);
    const tris = triangulateFlat(flat, []);
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t];
      const b = tris[t + 1];
      const c = tris[t + 2];
      if (reversed) indices.push(vi(s, a), vi(s, c), vi(s, b));
      else indices.push(vi(s, a), vi(s, b), vi(s, c));
    }
  };
  cap(0, true);
  cap(k - 1, false);

  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
};

/** Build the watertight lofted solid for a loft definition, or null if degenerate. */
export const buildLoftMesh = (model: SceneModel, loft: LoftSolid): MeshData | null => {
  const rings = loft.sectionProfileIds.map((id) => profileRing(model, id));
  if (rings.length < 2 || rings.some((r) => r.length < 3)) return null;
  if (loft.sectionHeights.length !== rings.length) return null;
  const baseZ = model.levels[loft.levelId ?? LEVEL_0_ID]?.elevation ?? 0;
  return loftOutline(rings, loft.sectionHeights.map((h) => baseZ + h));
};

/** All lofted solids, keyed by id (skips degenerate ones). */
export const loftMeshes = (model: SceneModel): Record<Id, MeshData> => {
  const out: Record<Id, MeshData> = {};
  for (const l of Object.values(model.lofts)) {
    const mesh = buildLoftMesh(model, l);
    if (mesh) out[l.id] = mesh;
  }
  return out;
};
