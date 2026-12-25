/**
 * Hand-written declarations for the vendored ProjectionGenerator (see
 * README-VENDOR.md) — only the surface Ownplan drives. The generator projects
 * along +Y onto XZ; Ownplan's axis adapter lives in src/render/projection/hlr.ts.
 */
import { BufferGeometry, Object3D, Mesh } from 'three';

/** Collected line segments for one projection pass (visible or hidden set). */
export class EdgeSet {
  /** LineSegments-ready geometry of the set (optionally filtered to `meshes`). */
  getLineGeometry(meshes?: Mesh[] | null): BufferGeometry;
}

export class ProjectionResult {
  visibleEdges: EdgeSet;
  hiddenEdges: EdgeSet;
}

export class ProjectionGenerator {
  /** ms of work per yield of the sync generator (Infinity = never yields). */
  iterationTime: number;
  /** Crease angle (degrees) above which an interior edge is emitted. */
  angleThreshold: number;
  /** Also emit mesh-intersection edges. */
  includeIntersectionEdges: boolean;
  /**
   * Ownplan vendor mod: how far above an edge (world units) an occluding triangle
   * may sit and still pair in the BVH walk. MUST cover the model's height —
   * upstream hardcoded 1e3, which silently disabled occlusion in mm models.
   */
  heightOffset: number;
  /**
   * Ownplan vendor mod (the boundary rule, README-VENDOR.md): world units an
   * occluder must clear above an edge to hide it, and the plan distance within
   * which an edge runs along an occluding triangle's edge (an edge beneath the
   * shared edge of two occluders is hidden). 0 (default) keeps upstream's rule.
   */
  tolerance: number;
  /**
   * Ownplan vendor mod: the depth margin of the boundary rule (world units an
   * occluder must clear above an edge to hide it). null (default) uses
   * `tolerance`.
   */
  depthTolerance: number | null;
  /**
   * Sync task iterator: step with `.next()` until `done`; the final `value` is
   * the {@link ProjectionResult}. (Do NOT use the upstream `generateAsync` —
   * broken under our dependency versions; see README-VENDOR.md.)
   */
  generate(scene: Object3D, options?: object): Generator<unknown, ProjectionResult>;
}
