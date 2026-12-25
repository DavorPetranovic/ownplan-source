/**
 * The mesh-boolean-3d port call, and nothing else: lab hosts bundle this file
 * next to a candidate (design 5.9). `main` is the fixture's own chain; a
 * binary fixture (one operator) also runs the other two ops on the same pair,
 * so the volume identities can check the ops against each other (the way
 * polygon-boolean-2d runs all four ops on a pair).
 */
import { ok, type Result } from '@core/blocks/port';
import type { MeshBoolean3D, MeshCombineInput, MeshCombineOutput } from '@core/blocks/mesh-boolean-3d/port';
import type { SolidOperation } from '@core/types';

export type MeshBoolIn = MeshCombineInput;
export interface MeshBoolOut {
  main: Result<MeshCombineOutput, string>;
  aux?: { readonly [K in SolidOperation]: Result<MeshCombineOutput, string> };
}

const OPS: readonly SolidOperation[] = ['union', 'intersect', 'subtract'];

export const run = (adapter: MeshBoolean3D, input: MeshBoolIn): Result<MeshBoolOut, string> => {
  const main = adapter.combine(input);
  if (input.ops.length !== 1) return ok({ main });
  const b = input.ops[0];
  const aux = {} as Record<SolidOperation, Result<MeshCombineOutput, string>>;
  for (const op of OPS) aux[op] = op === b.op ? main : adapter.combine({ target: input.target, ops: [{ op, mesh: b.mesh }] });
  return ok({ main, aux });
};
