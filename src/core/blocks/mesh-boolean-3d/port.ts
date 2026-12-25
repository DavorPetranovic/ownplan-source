/**
 * Port `mesh-boolean-3d@1` (design section 3.5): CSG of one target solid with
 * a chain of operator solids, in model millimetres, MeshData in and out.
 * Creation is async (the WASM engine compiles); calls are sync. @1 is the
 * incumbent's observable behaviour (manifold-3d 3.5.1), quirks included.
 */
import type { AdapterMeta, CommonReason, Factory, Result } from '../port';
import type { MeshData } from '../../mesh/extrude';
import type { SolidOperation } from '../../types';

export const PORT = 'mesh-boolean-3d@1' as const;

export interface MeshBoolean3DCaps {
  welds: boolean; // accepts unwelded triangle soup (extruder output) and welds itself
  requiresManifoldInput: boolean; // refuses open / non-manifold operands
  manifoldOutput: boolean; // probe: watertight + oriented on every ok result
  provenance: boolean; // fills triSource (cut faces could take their own material)
  deterministic: boolean; // required for this block (content-hash caches)
  float64Internal: boolean;
}

export interface MeshCombineInput {
  target: MeshData;
  /** Folded left to right in authored order: ((target op0 m0) op1 m1) ... */
  ops: readonly { op: SolidOperation; mesh: MeshData }[];
}

export interface MeshCombineOutput {
  mesh: MeshData; // Float32 positions (mm), indices CCW outward
  triSource?: Int32Array; // per output triangle: -1 = target, i = ops[i]
}

export type MeshBooleanReason = CommonReason | 'non-manifold-input';

export interface MeshBoolean3D extends AdapterMeta<typeof PORT, MeshBoolean3DCaps> {
  /** Never throws, never mutates its input; an empty mesh is a valid result. */
  combine(input: MeshCombineInput): Result<MeshCombineOutput, MeshBooleanReason>;
}

export type MeshBoolean3DFactory = Factory<MeshBoolean3D>;
