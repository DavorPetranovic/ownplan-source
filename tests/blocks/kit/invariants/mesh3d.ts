/**
 * Invariants and the membership oracle for mesh-boolean-3d (design section
 * 5.5). Pure TypeScript, local frame (geom/mesh.ts), exact predicates.
 *
 * must     indices in range, finite; no degenerate triangle (height < tol);
 *          watertight when the inputs are: after a weld at tol and splitting
 *          edges at T-junctions, every undirected edge balanced; positive signed
 *          volume; bbox within the operands' union box (within the target's box
 *          when the chain has no union); volume identities on binary fixtures
 *          |A u B| + |A n B| = |A| + |B| and |A - B| + |A n B| = |A| (when A and
 *          B are closed); truths (volume, empty); membership by ray winding on
 *          +x, +y, +z (majority) of the inputs folded through the chain vs the
 *          output, seeded samples, those within 2 tol of any surface skipped
 *          (only when every input is closed).
 * contract manifoldOutput: watertight with no T-junction (claimed adapters);
 *          provenance: triSource length and range.
 * report   triangle counts, non-manifold edges, T-junctions, ray splits, samples.
 */
import type { MeshData } from '@core/mesh/extrude';
import type { SolidOperation } from '@core/types';
import type { InvariantResult } from '../port-spec';
import type { Tolerance } from '../tolerance';
import {
  MeshInside,
  SurfaceIndex,
  boxEmpty,
  boxExcess,
  boxOf,
  boxUnion,
  degenerateTriangles,
  indexProblems,
  meshOrigin,
  signedVolume,
  surfaceArea,
  toLocal,
  topology,
  triCount,
  type Box3,
  type LocalMesh,
  type V3,
} from '../geom/mesh';
import { mulberry32, seedOf, type Rng } from '../prng';

export const MESH_OPS: readonly SolidOperation[] = ['union', 'intersect', 'subtract'];

const MEMBER: Record<SolidOperation, (a: boolean, b: boolean) => boolean> = {
  union: (a, b) => a || b,
  intersect: (a, b) => a && b,
  subtract: (a, b) => a && !b,
};

const must = (name: string, ok: boolean, measured?: number | string, limit?: number | string, detail?: string): InvariantResult => ({
  name,
  level: 'must',
  ok,
  ...(measured !== undefined ? { measured } : {}),
  ...(limit !== undefined ? { limit } : {}),
  ...(detail ? { detail } : {}),
});
const contract = (name: string, ok: boolean, measured?: number | string, detail?: string): InvariantResult => ({
  name,
  level: 'contract',
  ok,
  ...(measured !== undefined ? { measured } : {}),
  ...(detail ? { detail } : {}),
});
const report = (name: string, measured: number | string, detail?: string): InvariantResult => ({ name, level: 'report', ok: true, measured, ...(detail ? { detail } : {}) });

export interface MeshTruths {
  /** Analytic volume of the main result (mm3). */
  volume?: number;
  /** The main result is empty (no triangles). */
  empty?: boolean;
}

export interface Mesh3DCheckInput {
  target: MeshData;
  ops: readonly { op: SolidOperation; mesh: MeshData }[];
  /** The main result (the fixture's chain), when ok. */
  main: { mesh: MeshData; triSource?: Int32Array } | null;
  /** Binary fixtures: the three ops on (target, ops[0].mesh), when ok. */
  aux?: Partial<Record<SolidOperation, { mesh: MeshData } | null>>;
  tol: Tolerance;
  caps: { manifoldOutput?: boolean; provenance?: boolean };
  truths: MeshTruths;
  seed: string;
  /** Uniform samples in the joint box (256 strict, 4,096 lab), plus 16 stratified per operand box. */
  samples: number;
  /** 'report' for fixtures whose input is outside the port's preconditions (tag invalid-input). */
  membership?: 'must' | 'report';
}

/** Per-mesh measures in the shared local frame. */
interface Measured {
  lm: LocalMesh;
  closed: boolean;
  volume: number;
  box: Box3;
}

const measureMesh = (md: MeshData, o: V3, tol: number): Measured => {
  const lm = toLocal(md, o);
  const t = topology(lm, tol);
  return { lm, closed: t.closed, volume: signedVolume(lm), box: boxOf([lm]) };
};

/** Structural checks of one output mesh (`name` = main | union | intersect | subtract). */
const checkOutput = (name: string, out: Measured, tol: Tolerance, inputsClosed: boolean, caps: Mesh3DCheckInput['caps'], allowed: Box3): InvariantResult[] => {
  const r: InvariantResult[] = [];
  const idx = indexProblems(out.lm);
  r.push(must(`valid-mesh:${name}`, idx.length === 0, idx.length, 0, idx.join('; ')));
  if (idx.length) return r;
  const tris = triCount(out.lm);
  r.push(report(`triangles:${name}`, tris));
  if (tris === 0) return r; // an empty mesh is a valid result; the truths and identities judge it
  // Degenerate = flat at the representation precision (height below one float32 ulp of the largest coordinate,
  // tol / 16): collinear or coincident corners. Triangles thinner than tol itself are legitimate in a correct
  // result (a long thin face strip, a coarse survey-scale tolerance) and are only counted.
  const flat = tol.lengthMm / 16;
  const deg = degenerateTriangles(out.lm, flat);
  r.push(must(`no-degenerate-triangles:${name}`, deg.count === 0, deg.count, 0, deg.count ? `smallest height ${deg.worstHeight.toExponential(2)} mm, limit ${flat.toExponential(2)}` : undefined));
  const thin = degenerateTriangles(out.lm, tol.lengthMm).count;
  if (thin) r.push(report(`thin-triangles:${name}`, thin, `height below tol ${tol.lengthMm.toExponential(2)} mm`));
  const t = topology(out.lm, tol.lengthMm);
  r.push((inputsClosed ? must : (n: string, ok: boolean, m?: number | string) => (caps.manifoldOutput ? contract(n, ok, m) : report(n, m ?? String(ok))))(`watertight:${name}`, t.closed, t.unbalanced, 0));
  if (caps.manifoldOutput) r.push(contract(`manifold-output:${name}`, t.closed && t.tJunctions === 0, `${t.unbalanced} open, ${t.tJunctions} T-junctions`));
  r.push(report(`nonmanifold-edges:${name}`, t.nonManifold));
  r.push(report(`t-junctions:${name}`, t.tJunctions));
  r.push(must(`positive-volume:${name}`, out.volume > -tol.volumeMm3, out.volume, `> ${-tol.volumeMm3}`));
  const ex = boxExcess(out.box, allowed);
  r.push(must(`bbox-within-operands:${name}`, ex <= 2 * tol.lengthMm, ex, 2 * tol.lengthMm));
  return r;
};

const unionBox = (ms: readonly Measured[]): Box3 => ms.map((m) => m.box).reduce((a, b) => boxUnion(a, b));

const boxSamples = (b: Box3, n: number, rnd: Rng): V3[] => {
  if (boxEmpty(b)) return [];
  const out: V3[] = [];
  for (let i = 0; i < n; i++) out.push([0, 1, 2].map((k) => b.min[k] + rnd() * (b.max[k] - b.min[k])) as V3);
  return out;
};
/** 16 jittered samples in a box: a 4 x 4 grid over its two largest axes, random along the third. */
const stratified = (b: Box3, rnd: Rng): V3[] => {
  if (boxEmpty(b)) return [];
  const ext = [0, 1, 2].map((k) => b.max[k] - b.min[k]);
  const ax = [0, 1, 2].sort((i, j) => ext[j] - ext[i]);
  const out: V3[] = [];
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++) {
      const p: V3 = [0, 0, 0];
      p[ax[0]] = b.min[ax[0]] + ((i + rnd()) / 4) * ext[ax[0]];
      p[ax[1]] = b.min[ax[1]] + ((j + rnd()) / 4) * ext[ax[1]];
      p[ax[2]] = b.min[ax[2]] + rnd() * ext[ax[2]];
      out.push(p);
    }
  return out;
};

export const checkMesh3D = (c: Mesh3DCheckInput): InvariantResult[] => {
  const r: InvariantResult[] = [];
  const all: MeshData[] = [c.target, ...c.ops.map((o) => o.mesh), ...(c.main ? [c.main.mesh] : []), ...Object.values(c.aux ?? {}).flatMap((x) => (x ? [x.mesh] : []))];
  const o = meshOrigin(all);
  const len = c.tol.lengthMm;
  const target = measureMesh(c.target, o, len);
  const operands = c.ops.map((x) => measureMesh(x.mesh, o, len));
  const inputs = [target, ...operands];
  const inputsClosed = inputs.every((m) => m.closed && triCount(m.lm) > 0);
  r.push(report('inputs-closed', inputs.map((m) => (m.closed ? 1 : 0)).join('')));
  const hasUnion = c.ops.some((x) => x.op === 'union');
  const allowed = hasUnion ? unionBox(inputs) : target.box;

  let main: Measured | null = null;
  if (c.main) {
    main = measureMesh(c.main.mesh, o, len);
    r.push(...checkOutput('main', main, c.tol, inputsClosed, c.caps, allowed));
    if (c.caps.provenance) {
      const ts = c.main.triSource;
      const n = triCount(main.lm);
      const bad = ts ? Array.from(ts).filter((v) => !(v === -1 || (v >= 0 && v < c.ops.length))).length : n;
      r.push(contract('provenance', !!ts && ts.length === n && bad === 0, ts ? `${ts.length}/${n}, ${bad} out of range` : 'missing'));
    }
    if (c.truths.volume !== undefined) r.push(must('truth:volume', Math.abs(main.volume - c.truths.volume) <= 2 * c.tol.volumeMm3, main.volume, `${c.truths.volume} +- ${2 * c.tol.volumeMm3}`));
    if (c.truths.empty !== undefined) {
      const empty = triCount(main.lm) === 0 || Math.abs(main.volume) <= c.tol.volumeMm3;
      r.push(must('truth:empty', empty === c.truths.empty, `${triCount(main.lm)} triangles, volume ${main.volume}`, String(c.truths.empty)));
    }
  }

  // Volume identities on a binary fixture (A = target, B = ops[0]), when A and B are closed.
  if (c.aux && c.ops.length === 1 && target.closed && operands[0].closed) {
    const m: Partial<Record<SolidOperation, Measured>> = {};
    for (const op of MESH_OPS) {
      const x = c.aux[op];
      if (!x) continue;
      m[op] = op === c.ops[0].op && main ? main : measureMesh(x.mesh, o, len);
      if (op !== c.ops[0].op) r.push(...checkOutput(op, m[op] as Measured, c.tol, inputsClosed, c.caps, op === 'union' ? unionBox(inputs) : target.box));
    }
    const A = target.volume, B = operands[0].volume;
    const lim = 2 * c.tol.volumeMm3;
    if (m.union && m.intersect) {
      const e = m.union.volume + m.intersect.volume - (A + B);
      r.push(must('identity:|AuB|+|AnB|=|A|+|B|', Math.abs(e) <= lim, e, lim));
    }
    if (m.subtract && m.intersect) {
      const e = m.subtract.volume + m.intersect.volume - A;
      r.push(must('identity:|A-B|+|AnB|=|A|', Math.abs(e) <= lim, e, lim));
    }
    if (!m.union || !m.intersect || !m.subtract) r.push(report('identities', `skipped: ${MESH_OPS.filter((op) => !m[op]).join(',')} not ok`));
  }

  // Membership oracle: only when every input is closed (a winding number needs a closed surface).
  if (main && inputsClosed) {
    const rnd = mulberry32(seedOf(c.seed));
    const joint = unionBox([...inputs, main]);
    const pts = [...boxSamples(joint, c.samples, rnd), ...inputs.flatMap((m) => stratified(m.box, rnd))];
    const near = new SurfaceIndex([...inputs.map((m) => m.lm), main.lm], 2 * len);
    const inT = new MeshInside(target.lm);
    const inOps = operands.map((m) => new MeshInside(m.lm));
    const inOut = new MeshInside(main.lm);
    let judged = 0;
    let wrong = 0;
    let splits = 0;
    let firstWrong = '';
    for (const p of pts) {
      if (near.near(p)) continue;
      const t = inT.classify(p);
      const ops = inOps.map((x) => x.classify(p));
      const out = inOut.classify(p);
      if (t.onSurface || out.onSurface || ops.some((x) => x.onSurface)) continue;
      splits += [t, out, ...ops].filter((x) => x.split).length;
      let expect = t.inside;
      c.ops.forEach((x, i) => (expect = MEMBER[x.op](expect, ops[i].inside)));
      judged++;
      if (expect !== out.inside) {
        wrong++;
        if (!firstWrong) firstWrong = `(${p.map((v) => v.toFixed(3)).join(', ')}) expected ${expect ? 'inside' : 'outside'}`;
      }
    }
    const detail = wrong ? `${wrong} of ${judged} samples; first ${firstWrong} (local frame)` : undefined;
    // An input outside the port's preconditions (inside-out, self-intersecting) has no agreed solid to fold.
    r.push(c.membership === 'report' ? report('membership:main', wrong, `invalid input, not judged${detail ? `: ${detail}` : ''}`) : must('membership:main', wrong === 0, wrong, 0, detail));
    r.push(report('membership-samples', `${judged}/${pts.length}`));
    if (splits) r.push(report('ray-splits', splits, 'the three axis rays disagreed on a mesh (open or self-overlapping surface)'));
  }
  return r;
};

/** Surface area of the inputs in their local frame (the tolerance model's surface measure). */
export const inputSurfaceArea = (meshes: readonly MeshData[]): number => {
  const o = meshOrigin(meshes);
  return meshes.reduce((s, m) => s + surfaceArea(toLocal(m, o)), 0);
};

/** Volume of a closed mesh in its own local frame (generators' truths and self-tests). */
export const meshVolume = (m: MeshData): number => signedVolume(toLocal(m, meshOrigin([m])));
