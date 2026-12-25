/**
 * PortSpec of hidden-line-projection@1 (design sections 3.6, 5.1, 5.5, 5.8).
 * A fixture is one call: { mode, meshes: [{ positions: $f32, indices: $u32 }], hidden?, sliceMs? }.
 * Invariants and the exact oracle: invariants/hlr.ts, oracles/exactHlr.ts.
 * Capability probes (5.8), one fixture set per cap of the port, tagged probe:<flag>:
 * - `modes`: plan3d / plan3d-below scenes; a claimer must answer stride 6 with
 *   true heights (plan3d-below judged as plan3d of the model turned 180 deg
 *   about X); a non-claimer's 'unsupported' is an honest refusal (skipped-cap),
 *   an ok answer is judged, so a mode silently answered as plan fails `stride`;
 * - `hiddenEdges`: `hidden: true` scenes; a claimer's HlrOutput.hidden is judged
 *   (hidden:* contracts); a non-claimer may ignore it or refuse honestly;
 * - `cooperative`: a stepped run (`sliceMs`, many small meshes); a claimer's
 *   step profile must keep to the slice (cooperativeVerdict);
 * - `creaseAngleDeg`: folds on both sides of 50 deg, judged at the declared value;
 * - `domFree`: small scenes that `require` it (every lab host is plain Node);
 * - `intersectionEdges`, `deterministic`: as before.
 *
 * Determinism (gate G6) is judged on a canonical form: each segment oriented
 * (lexicographically smaller endpoint first) and the segments sorted, so the
 * vendored generator's run-to-run segment ORDER (it sorts edges by random mesh
 * uuids, lab/BUILD-LOG.md M0) does not count; the segment SET must match
 * bitwise across two fresh hosts.
 */
import type { MeshData } from '@core/mesh/extrude';
import { PORT, type HiddenLineProjection } from '@core/blocks/hidden-line-projection/port';
import type { FixtureJson } from '../fixture';
import type { InvariantResult, PortSpec } from '../port-spec';
import type { InputMeasures, Tolerance } from '../tolerance';
import { decodeValue } from '../codec';
import { hashValue } from '../hash';
import { boolCapProbe, deterministicProbe, listCapProbe, valueCapProbe } from '../probes';
import { mulberry32 } from '../prng';
import type { Transform2D } from '../geom/transform';
import { checkHlr, SegIndex } from '../invariants/hlr';
import { run, type HlrIn, type HlrOut, type Stepping } from './hiddenLine.run';

export type { HlrIn, HlrOut, Stepping } from './hiddenLine.run';

export const decodeHlr = (fx: Pick<FixtureJson, 'id' | 'input'>): HlrIn => {
  const i = decodeValue(fx.input) as { mode?: unknown; meshes?: unknown; hidden?: unknown; sliceMs?: unknown };
  const okMesh = (m: unknown) => {
    const x = m as { positions?: unknown; indices?: unknown };
    return typeof m === 'object' && m !== null && x.positions instanceof Float32Array && x.indices instanceof Uint32Array && x.positions.length % 3 === 0 && x.indices.length % 3 === 0;
  };
  if (
    !i ||
    (i.mode !== 'plan' && i.mode !== 'plan3d' && i.mode !== 'plan3d-below') ||
    !Array.isArray(i.meshes) ||
    !i.meshes.every(okMesh) ||
    (i.hidden !== undefined && typeof i.hidden !== 'boolean') ||
    (i.sliceMs !== undefined && !(typeof i.sliceMs === 'number' && i.sliceMs >= 0))
  )
    throw new Error(`[kit] ${fx.id}: input must be { mode, meshes: [{ positions: $f32, indices: $u32 }], hidden?: boolean, sliceMs?: number }`);
  return { mode: i.mode, meshes: i.meshes as MeshData[], ...(i.hidden === true ? { hidden: true } : {}), ...(typeof i.sliceMs === 'number' ? { sliceMs: i.sliceMs } : {}) };
};

/** The mode a fixture asks for, read from its raw input (no decode): the `modes` probe's claim. */
export const modeOfFixture = (fx: Pick<FixtureJson, 'input'>): unknown => (fx.input as { mode?: unknown } | null)?.mode;

/** The view from below is the view from above of the model turned 180 deg about X: (x, y, z) -> (x, -y, -z), exact in float32. */
export const turnMesh = (m: MeshData): MeshData => {
  const p = new Float32Array(m.positions.length);
  for (let i = 0; i < p.length; i += 3) {
    p[i] = m.positions[i];
    p[i + 1] = -m.positions[i + 1];
    p[i + 2] = -m.positions[i + 2];
  }
  return { positions: p, indices: m.indices };
};

/** Segments of `stride` 4 or 6 turned the same way (heights negated with y). */
export const turnSegments = (a: Float32Array, stride: number): Float32Array => {
  const out = a.slice();
  for (let i = 0; i + stride <= a.length; i += stride) {
    if (stride === 6) {
      out[i + 1] = -a[i + 1];
      out[i + 2] = -a[i + 2];
      out[i + 4] = -a[i + 4];
      out[i + 5] = -a[i + 5];
    } else {
      out[i + 1] = -a[i + 1];
      out[i + 3] = -a[i + 3];
    }
  }
  return out;
};

/** Plan coordinates of stride 4 or 6 segments. */
const planOf = (a: Float32Array, stride: number): Float32Array => {
  if (stride !== 6) return a;
  const n = Math.floor(a.length / 6);
  const out = new Float32Array(4 * n);
  for (let i = 0; i < n; i++) out.set([a[6 * i], a[6 * i + 1], a[6 * i + 3], a[6 * i + 4]], 4 * i);
  return out;
};

/**
 * The cooperative claim on a stepped run (design 3.6: "yields about every sliceMs"): the mean step and the
 * longest step stay within a bound of 4 slices + 8 ms (timer, one unit of work, load), the longest also within half
 * the run, so a task that front-loads empty yields and then blocks fails as well. Wall-clock based, so the bound is
 * generous: the probe scene is many small meshes (the vendored generator yields between meshes), and an engine
 * that does not yield takes several times the bound there.
 */
export const cooperativeVerdict = (s: Stepping): { ok: boolean; measured: string; limit: string } => {
  const bound = 4 * s.sliceMs + 8;
  const ok = s.meanMs <= bound && s.maxMs <= Math.max(bound, s.totalMs / 2);
  return {
    ok,
    measured: `${s.steps} steps over ${s.totalMs.toFixed(1)} ms: mean ${s.meanMs.toFixed(2)} ms, p90 ${s.p90Ms.toFixed(2)} ms, max ${s.maxMs.toFixed(2)} ms`,
    limit: `mean <= ${bound} ms and max <= max(${bound} ms, half the run) at sliceMs ${s.sliceMs}`,
  };
};

export const measureHlr = (input: HlrIn): InputMeasures => {
  let maxAbs = 0;
  for (const m of input.meshes) for (let i = 0; i < m.positions.length; i++) maxAbs = Math.max(maxAbs, Math.abs(m.positions[i]));
  return { maxAbs, perimeterMm: 0, surfaceAreaMm2: 0 };
};

/** Oriented, sorted segments (stride 4, or 6 with heights): the canonical segment set. */
export const canonicalSegments = (a: Float32Array, stride: 4 | 6 = 4): Float32Array => {
  const h = stride / 2; // floats per endpoint
  const n = Math.floor(a.length / stride);
  const segs: number[][] = [];
  for (let i = 0; i < n; i++) {
    const s = Array.from(a.subarray(stride * i, stride * i + stride));
    let flip = false;
    for (let k = 0; k < h; k++) {
      if (s[h + k] === s[k]) continue;
      flip = s[h + k] < s[k];
      break;
    }
    segs.push(flip ? [...s.slice(h), ...s.slice(0, h)] : s);
  }
  segs.sort((p, q) => {
    for (let k = 0; k < stride; k++) {
      const d = p[k] - q[k];
      if (d) return d; // NaN and zero both fall through, as the stride-4 form always did
    }
    return 0;
  });
  const out = new Float32Array(stride * n);
  segs.forEach((s, i) => out.set(s, stride * i));
  return out;
};

/** Largest distance from a sample of `a` to the nearest segment of `b` (3 samples per segment; grid, then brute force for a miss). */
const directed = (a: Float32Array, b: Float32Array, tol: number): number => {
  const nb = Math.floor(b.length / 4);
  const na = Math.floor(a.length / 4);
  if (!na) return 0;
  if (!nb) return Infinity;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < 4 * nb; i += 2) {
    minX = Math.min(minX, b[i]);
    maxX = Math.max(maxX, b[i]);
    minY = Math.min(minY, b[i + 1]);
    maxY = Math.max(maxY, b[i + 1]);
  }
  const idx = new SegIndex(Float64Array.from(b.subarray(0, 4 * nb)), { minX, minY, maxX, maxY }, tol);
  let worst = 0;
  for (let i = 0; i < na; i++) {
    for (const f of [0.25, 0.5, 0.75]) {
      const px = a[4 * i] + f * (a[4 * i + 2] - a[4 * i]);
      const py = a[4 * i + 1] + f * (a[4 * i + 3] - a[4 * i + 1]);
      let hit = false;
      idx.near(px, py, tol, () => (hit = true));
      if (hit) continue;
      let best = Infinity;
      for (let j = 0; j < nb; j++) {
        const ax = b[4 * j], ay = b[4 * j + 1], dx = b[4 * j + 2] - ax, dy = b[4 * j + 3] - ay;
        const l2 = dx * dx + dy * dy;
        let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
        if (d < best) best = d;
        if (best <= tol) break;
      }
      if (best > worst) worst = best;
    }
  }
  return worst;
};

const mapMeshes = (t: Transform2D, meshes: readonly MeshData[]): MeshData[] => {
  if (t.kind === 'shuffle-pieces') {
    const out = meshes.map((m) => ({ positions: m.positions.slice(), indices: m.indices.slice() }));
    const rnd = mulberry32(t.seed);
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  return meshes.map((m) => {
    const p = new Float32Array(m.positions.length);
    for (let i = 0; i < p.length; i += 3) {
      let x = m.positions[i], y = m.positions[i + 1], z = m.positions[i + 2];
      if (t.kind === 'translate') [x, y] = [x + t.dx, y + t.dy];
      else if (t.kind === 'rotate90') for (let k = 0; k < t.k; k++) [x, y] = [-y, x];
      else if (t.kind === 'mirror-x') x = -x;
      else if (t.kind === 'scale') [x, y, z] = [x * t.s, y * t.s, z * t.s];
      p[i] = x;
      p[i + 1] = y;
      p[i + 2] = z;
    }
    return { positions: p, indices: m.indices.slice() };
  });
};

const mapSegments = (t: Transform2D, a: Float32Array): Float32Array => {
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i += 2) {
    let x = a[i], y = a[i + 1];
    if (t.kind === 'translate') [x, y] = [x + t.dx, y + t.dy];
    else if (t.kind === 'rotate90') for (let k = 0; k < t.k; k++) [x, y] = [-y, x];
    else if (t.kind === 'mirror-x') x = -x;
    else if (t.kind === 'scale') [x, y] = [x * t.s, y * t.s];
    out[i] = x;
    out[i + 1] = y;
  }
  return out;
};

export const hiddenLineSpec: PortSpec<HiddenLineProjection, HlrIn, HlrOut> = {
  block: 'hidden-line-projection',
  port: PORT,
  float32: true,
  decode: decodeHlr,
  run,
  measure: measureHlr,
  check(input, out, tol, caps, ctx): InvariantResult[] {
    const c = caps as { creaseAngleDeg?: number; intersectionEdges?: boolean; hiddenEdges?: boolean; cooperative?: boolean };
    const res: InvariantResult[] = [];
    // plan3d modes: segments with heights; plan3d-below is plan3d of the model turned 180 deg about X (the view from below).
    const want = input.mode === 'plan' ? 4 : 6;
    const below = input.mode === 'plan3d-below';
    const turn = (a: Float32Array) => (below ? turnSegments(a, out.stride) : a);
    const askHidden = input.hidden === true && c.hiddenEdges === true;
    const hidden = askHidden && out.hidden instanceof Float32Array ? turn(out.hidden) : undefined;
    if (askHidden && !hidden) res.push({ name: 'hidden:present', level: 'contract', ok: false, measured: 'no hidden array', limit: 'HlrOutput.hidden when hiddenEdges is claimed and asked for' });
    if (input.hidden === true && c.hiddenEdges !== true)
      res.push({ name: 'hidden-unclaimed', level: 'report', ok: true, measured: out.hidden ? `${out.hidden.length / out.stride} hidden segments returned, not judged` : 'not returned' });
    const meshes = below ? input.meshes.map(turnMesh) : input.meshes;
    res.push(...checkHlr({ meshes, visible: turn(out.visible), stride: out.stride, want, tol: tol.lengthMm, caps: c, samples: ctx.samples * 8, ...(hidden ? { hidden } : {}) }).invariants);
    // The cooperative claim, on a stepped run (fixtures with a finite sliceMs).
    if (input.sliceMs !== undefined && Number.isFinite(input.sliceMs)) {
      const s = out.stepping;
      if (!s) res.push({ name: 'stepping', level: 'report', ok: true, measured: 'no step profile (not run by specs/hiddenLine.run.ts)' });
      else {
        const v = cooperativeVerdict(s);
        res.push(c.cooperative === true ? { name: 'probe:cooperative', level: 'contract', ...v } : { name: 'cooperative-observed', level: 'report', ok: true, measured: v.measured });
      }
    }
    return res;
  },
  /** Distance between the plan drawings (heights of the plan3d modes are not compared). */
  compare(a, b, tol) {
    const pa = planOf(a.visible, a.stride);
    const pb = planOf(b.visible, b.stride);
    return { distanceMm: Math.max(directed(pa, pb, tol.lengthMm), directed(pb, pa, tol.lengthMm)) };
  },
  hash: (out) => {
    const s = out.stride === 6 ? 6 : 4;
    return hashValue({ stride: out.stride, visible: canonicalSegments(out.visible, s), ...(out.hidden ? { hidden: canonicalSegments(out.hidden, s) } : {}) });
  },
  // Design 5.8: every claimable flag has a probe set (fixtures tagged probe:<flag>, lab/robust/hidden-line-projection.ts).
  // modes and hiddenEdges are asked for by their fixtures, so a non-claimer's 'unsupported' is an honest refusal;
  // domFree's fixtures `require` it; cooperative and creaseAngleDeg are judged on every adapter, enforced on claimers.
  probes: [
    deterministicProbe,
    boolCapProbe('intersectionEdges'),
    listCapProbe('modes', modeOfFixture),
    boolCapProbe('hiddenEdges', { refusable: true }),
    boolCapProbe('cooperative'),
    valueCapProbe('creaseAngleDeg'),
    boolCapProbe('domFree'),
  ],
  metamorphic: {
    input: (input, t) => ({ mode: input.mode, meshes: mapMeshes(t, input.meshes) }),
    relate(base, copy, t: Transform2D, tolBase: Tolerance, tolCopy: Tolerance): InvariantResult[] {
      const k = t.kind === 'scale' ? Math.abs(t.s) : 1;
      const lenTol = 2 * (tolCopy.lengthMm + k * tolBase.lengthMm);
      const tb = mapSegments(t, base.visible);
      const d = Math.max(directed(tb, copy.visible, lenTol), directed(copy.visible, tb, lenTol));
      // Rotation by 90 deg, mirror and mesh order are exact on float32; translation and scale re-round the input.
      const exact = t.kind === 'rotate90' || t.kind === 'mirror-x' || t.kind === 'shuffle-pieces';
      return [{ name: `metamorphic:${t.kind}`, level: exact ? 'must' : 'report', ok: d <= lenTol, measured: d, limit: lenTol }];
    },
  },
};
