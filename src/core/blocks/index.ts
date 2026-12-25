/**
 * Block system barrel (design section 2). Rules: `./README.md`.
 *
 * `core/index.ts` re-exports these names explicitly, all but `Layer`, which
 * would collide with the model's `Layer` (types.ts) under `export *`.
 */
export * from './port';
export * from './slot';
export { coreSlots } from './registry';
export {
  polygonBoolean2D,
  polyBool,
  POLYGON_BOOLEAN_2D_PORT,
  BOOL_OPS,
  type BoolOp,
  type PolygonBoolean2D,
  type PolygonBoolean2DCaps,
} from './polygon-boolean-2d';
export {
  polygonTriangulation2D,
  triangulateFlat,
  POLYGON_TRIANGULATION_2D_PORT,
  type PolygonTriangulation2D,
  type Triangulation2DCaps,
} from './polygon-triangulation-2d';
export {
  terrainTinCdt,
  triangulateCdt,
  TERRAIN_TIN_CDT_PORT,
  EXTERIOR_MODES,
  type Cdt2DCaps,
  type Cdt2DInput,
  type Cdt2DOutput,
  type CdtReason,
  type ConstrainedDelaunay2D,
} from './terrain-tin-cdt';
export {
  meshBoolean3D,
  manifoldMeshBoolean,
  manifoldFactory,
  MANIFOLD_VERSION,
  MESH_BOOLEAN_3D_PORT,
  type ManifoldModule,
  type MeshBoolean3D,
  type MeshBoolean3DCaps,
  type MeshBoolean3DFactory,
  type MeshBooleanReason,
  type MeshCombineInput,
  type MeshCombineOutput,
} from './mesh-boolean-3d';
export {
  roofSkeleton2D,
  straightSkeleton,
  ROOF_SKELETON_2D_PORT,
  type RoofSkeleton2D,
  type SkeletonCaps,
  type SkeletonFace,
  type SkeletonInput,
  type SkeletonOutput,
  type SkeletonReason,
} from './roof-skeleton-2d';
