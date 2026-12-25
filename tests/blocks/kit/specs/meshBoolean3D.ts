/**
 * PortSpec of mesh-boolean-3d@1 (design sections 3.5, 5.1, 5.5). A fixture is
 * one `combine` call (target + chain of operators); a binary fixture also runs
 * the other two ops, and the identities in invariants/mesh3d.ts check the ops
 * against each other. The fixture's outcome is its own chain's: a failed
 * auxiliary op only skips the identities.
 *
 * MeshData is Float32 (float32: true): at survey offsets the tolerance is
 * 16 ulp of float32 (8 m at 6.25e9 mm), which is why 3D survey fixtures are
 * `may-fail` + `float32-limit` (design 5.6, risk 14).
 */
import { fail } from '@core/blocks/port';
import { PORT, type MeshBoolean3D, type MeshCombineOutput } from '@core/blocks/mesh-boolean-3d/port';
import type { MeshData } from '@core/mesh/extrude';
import type { SolidOperation } from '@core/types';
import type { Result } from '@core/blocks/port';
import type { FixtureJson } from '../fixture';
import type { PortSpec } from '../port-spec';
import type { InputMeasures } from '../tolerance';
import { decodeValue } from '../codec';
import { hashValue } from '../hash';
import { boolCapProbe, contractProbe, deterministicProbe } from '../probes';
import { hausdorffMesh, maxAbsMesh, meshOrigin, toLocal } from '../geom/mesh';
import { MESH_OPS, checkMesh3D, inputSurfaceArea, type MeshTruths } from '../invariants/mesh3d';
import { run, type MeshBoolIn, type MeshBoolOut } from './meshBoolean3D.run';

export type { MeshBoolIn, MeshBoolOut } from './meshBoolean3D.run';

const isMesh = (v: unknown): v is MeshData => {
  const m = v as Partial<MeshData>;
  return typeof v === 'object' && v !== null && m.positions instanceof Float32Array && m.indices instanceof Uint32Array;
};

export const decodeMeshBool = (fx: Pick<FixtureJson, 'id' | 'input'>): MeshBoolIn => {
  const i = decodeValue(fx.input) as { target?: unknown; ops?: unknown };
  const okOps =
    Array.isArray(i?.ops) && (i.ops as { op?: unknown; mesh?: unknown }[]).every((o) => MESH_OPS.includes(o?.op as SolidOperation) && isMesh(o?.mesh));
  if (!i || !isMesh(i.target) || !okOps) throw new Error(`[kit] ${fx.id}: input must be { target: MeshData, ops: { op, mesh: MeshData }[] }`);
  return { target: i.target, ops: i.ops as MeshBoolIn['ops'] };
};

const inputMeshes = (input: MeshBoolIn): MeshData[] => [input.target, ...input.ops.map((o) => o.mesh)];

export const measureMeshBool = (input: MeshBoolIn): InputMeasures => ({
  maxAbs: maxAbsMesh(inputMeshes(input)),
  perimeterMm: 0,
  surfaceAreaMm2: inputSurfaceArea(inputMeshes(input)),
});

const okMesh = (r: Result<MeshCombineOutput, string> | undefined): MeshCombineOutput | null => (r && r.ok ? r.value : null);

/** Output for hashing: values and reasons, never the free-text detail. */
const hashable = (r: Result<MeshCombineOutput, string>) => (r.ok ? { ok: true, value: r.value } : { ok: false, reason: r.reason });

export const meshBoolean3DSpec: PortSpec<MeshBoolean3D, MeshBoolIn, MeshBoolOut> = {
  block: 'mesh-boolean-3d',
  port: PORT,
  float32: true,
  decode: decodeMeshBool,
  run,
  measure: measureMeshBool,
  check(input, out, tol, caps, ctx) {
    const c = caps as { manifoldOutput?: boolean; provenance?: boolean };
    const main = okMesh(out.main);
    const aux = out.aux ? Object.fromEntries(MESH_OPS.map((op) => [op, okMesh(out.aux?.[op])])) : undefined;
    const res = checkMesh3D({
      target: input.target,
      ops: input.ops,
      main,
      aux,
      tol,
      caps: { manifoldOutput: c.manifoldOutput, provenance: c.provenance },
      truths: ctx.fixture.truths as MeshTruths,
      seed: ctx.fixture.id,
      samples: ctx.samples,
      membership: ctx.fixture.tags.includes('invalid-input') ? 'report' : 'must',
    });
    // Design 5.3 / 5.6: float32 MeshData at survey offsets (512 mm ulp) is reported, never judged or scored.
    if (!ctx.fixture.tags.includes('float32-limit')) return res;
    return res.map((x) => (x.level === 'report' ? x : { ...x, level: 'report' as const, ok: true, measured: `${x.ok ? 'ok' : 'FAILED'} ${String(x.measured ?? '')}`.trim(), detail: `float32-limit: ${x.detail ?? x.name}` }));
  },
  compare(a, b) {
    let d = 0;
    const pairs: [MeshCombineOutput | null, MeshCombineOutput | null, boolean][] = [[okMesh(a.main), okMesh(b.main), true]];
    for (const op of MESH_OPS) if (a.aux || b.aux) pairs.push([okMesh(a.aux?.[op]), okMesh(b.aux?.[op]), false]);
    for (const [x, y, isMain] of pairs) {
      if (!x || !y) {
        // The fixture's own chain decides agreement; an auxiliary op one side refused is not comparable.
        if (isMain && x !== y) d = Infinity;
        continue;
      }
      const o = meshOrigin([x.mesh, y.mesh]);
      d = Math.max(d, hausdorffMesh(toLocal(x.mesh, o), toLocal(y.mesh, o)));
    }
    return { distanceMm: d };
  },
  hash: (out) => hashValue({ main: hashable(out.main), ...(out.aux ? { aux: MESH_OPS.map((op) => hashable((out.aux as NonNullable<MeshBoolOut['aux']>)[op])) } : {}) }),
  probes: [deterministicProbe, boolCapProbe('welds'), contractProbe('manifoldOutput', true), contractProbe('provenance', true)],
  failureOf(out) {
    return out.main.ok ? null : fail(out.main.reason, out.main.detail);
  },
};
