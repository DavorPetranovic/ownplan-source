/**
 * Port specs by block (design section 5.9). Each block's spec lands with its
 * fixtures; `RUN_FILES` names the `*.run.ts` file a lab host bundles next to a
 * candidate (the port call only).
 */
export { polygonBoolean2DSpec, decodePolyBool, measurePolyBool, type PolyBoolIn, type PolyBoolOut } from './polygonBoolean2D';
export { triangulation2DSpec, decodeTri, measureTri, flatOf, type TriIn, type TriOut } from './triangulation2D';
export { cdt2DSpec, decodeCdt, measureCdt, type CdtIn, type CdtOut } from './cdt2D';
export { meshBoolean3DSpec, decodeMeshBool, measureMeshBool, type MeshBoolIn, type MeshBoolOut } from './meshBoolean3D';
export { hiddenLineSpec, decodeHlr, measureHlr, canonicalSegments, type HlrIn, type HlrOut } from './hiddenLine';
export { roofSkeleton2DSpec, decodeSkeleton, measureSkeleton, type SkelIn, type SkelOut } from './roofSkeleton2D';

export const RUN_FILES: Readonly<Record<string, string>> = {
  'polygon-boolean-2d': 'tests/blocks/kit/specs/polygonBoolean2D.run.ts',
  'polygon-triangulation-2d': 'tests/blocks/kit/specs/triangulation2D.run.ts',
  'terrain-tin-cdt': 'tests/blocks/kit/specs/cdt2D.run.ts',
  'mesh-boolean-3d': 'tests/blocks/kit/specs/meshBoolean3D.run.ts',
  'hidden-line-projection': 'tests/blocks/kit/specs/hiddenLine.run.ts',
  'roof-skeleton-2d': 'tests/blocks/kit/specs/roofSkeleton2D.run.ts',
};
