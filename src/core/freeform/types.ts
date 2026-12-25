/**
 * Free form geometry: an editable polygon mesh in the world frame (mm, +Z up).
 * Faces are planar loops of vertex indices, so a face keeps its outline when it
 * is pushed or pulled; triangles are derived (`freeformMesh`), never stored.
 */
import { type Vec3 } from '../geometry/vec3';

export interface FreeformFace {
  /** Outer boundary as indices into `vertices`, counter-clockwise seen from outside (the normal's side). */
  loop: number[];
  /** Inner boundaries (a face drawn on this face cuts one), clockwise seen from outside. */
  holes?: number[][];
}

export interface FreeformGeometry {
  vertices: Vec3[];
  faces: FreeformFace[];
}

/** A plane as a point on it and its unit normal. */
export interface Plane3 {
  origin: Vec3;
  normal: Vec3;
}

/** A pick ray: origin and unit direction. */
export interface Ray3 {
  origin: Vec3;
  dir: Vec3;
}
