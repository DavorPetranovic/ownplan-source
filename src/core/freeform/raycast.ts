/**
 * The face of a Free form mesh a ray meets first: the tool's own raycast of
 * the free form in edit, so drawing on a face and hover need no scene object.
 * Both sides of a triangle count (a lone face is seen from below too).
 */
import { type Vec3 } from '../geometry/vec3';
import { type FreeformMesh } from './mesh';
import { type Ray3 } from './types';

export interface FreeformRayHit {
  /** Index into the free form's faces. */
  face: number;
  point: Vec3;
  /** Along the ray, in mm (the ray's direction is a unit vector). */
  distance: number;
}

const EPS = 1e-9;

export const freeformRayHit = (mesh: FreeformMesh, ray: Ray3): FreeformRayHit | null => {
  const { positions: p, indices, triFace } = mesh;
  const [ox, oy, oz] = ray.origin;
  const [dx, dy, dz] = ray.dir;
  let best = Infinity;
  let face = -1;
  for (let t = 0; t * 3 + 2 < indices.length; t++) {
    const a = indices[t * 3] * 3;
    const b = indices[t * 3 + 1] * 3;
    const c = indices[t * 3 + 2] * 3;
    // Moller-Trumbore, without back-face culling.
    const e1x = p[b] - p[a];
    const e1y = p[b + 1] - p[a + 1];
    const e1z = p[b + 2] - p[a + 2];
    const e2x = p[c] - p[a];
    const e2y = p[c + 1] - p[a + 1];
    const e2z = p[c + 2] - p[a + 2];
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < EPS) continue;
    const inv = 1 / det;
    const tx = ox - p[a];
    const ty = oy - p[a + 1];
    const tz = oz - p[a + 2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < -1e-7 || u > 1 + 1e-7) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < -1e-7 || u + v > 1 + 1e-7) continue;
    const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (dist < 0 || dist >= best) continue;
    best = dist;
    face = triFace[t];
  }
  if (face < 0) return null;
  return { face, point: [ox + dx * best, oy + dy * best, oz + dz * best], distance: best };
};
