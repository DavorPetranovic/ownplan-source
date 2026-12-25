/**
 * Roof parts (v101, gap G04): fascia, gutter, eave lining (soffit) and
 * downpipes, derived from a solved roof and its record. Nothing is stored
 * back. Pure core.
 *
 * - **Eave runs.** The solver's pitched eave lines, oriented along the
 *   counter-clockwise eave outline, with the turn at each end (+1 an outside
 *   corner, -1 an inside corner, 0 a verge or a straight joint). Runs that meet
 *   end to start form chains; a hip roof's eaves are one closed chain.
 * - **Fascia** along every run: `thickness` out from the eave line, `depth`
 *   down from the eave height, mitred at the corners.
 * - **Gutter** outside the fascia: a quad or half-round section that falls
 *   1 in `fall` toward the nearest downpipe along its chain (the high points
 *   lie midway between downpipes), mitred at the corners.
 * - **Eave lining**: a flat board under the pitched overhangs, between the
 *   plate line and the fascia, at the fascia's bottom (or the roof's, if lower).
 * - **Downpipes**: round pipes hanging from the gutter at the eave point nearest
 *   their plan point, down to the lowest storey.
 * - **Catchment**: each face drains square to its eave; the strip of a face
 *   above an eave stretch goes to the downpipe nearest that stretch along the
 *   gutter. Water reaching a valley or a hip end runs to the run's end, so the
 *   first and last stretch of a run take the face beyond the run's ends.
 */
import type { Id, Roof, RoofDownpipe, RoofFascia, RoofGutter, RoofGutterProfile, RoofSoffit, SceneModel } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { Vec3 } from '../geometry/vec3';
import type { MeshData } from '../mesh/extrude';
import type { MultiPoly } from '../geometry/polyTypes';
import { polyBool } from '../blocks/polygon-boolean-2d';
import { polygonTriangulation2D } from '../blocks/polygon-triangulation-2d';
import { resolveRoof, roofPitch, type ResolvedRoof, type SolvedRoofElement } from './resolve';
import { planPrism, roofOpeningTypeParts } from './openings';
import type { TypeMaterialModel } from '../openingObjects/typeMaterials';
import type { ResolvedTexture } from '../appearance/look';
import type { SurfaceExtras } from '../appearance/surface';

export const DEFAULT_FASCIA: RoofFascia = { depth: 200, thickness: 25 };
export const DEFAULT_GUTTER: RoofGutter = { profile: 'quad', size: 125 };
export const DEFAULT_GUTTER_FALL = 500;
export const DEFAULT_SOFFIT: RoofSoffit = { thickness: 9 };
export const DEFAULT_DOWNPIPE_DIAMETER = 90;
export const GUTTER_PROFILES: readonly RoofGutterProfile[] = ['quad', 'half-round'];
/** The gutter's high point sits this far below the eave line (mm). */
export const GUTTER_DROP = 20;
/** Colour of the trim parts (fascia, gutter, downpipes) and of the lining. */
export const ROOF_TRIM_COLOR = '#d8d4c8';
export const ROOF_SOFFIT_COLOR = '#efece4';

const TOL = 1e-3;

/** One pitched eave run, oriented along the counter-clockwise eave outline. */
export interface RoofEaveRun {
  a: Vec2;
  b: Vec2;
  length: number;
  /** Unit direction a -> b. */
  dir: Vec2;
  /** Unit outward normal (right of `dir`). */
  out: Vec2;
  /** Turn at a and at b: +1 an outside corner, -1 an inside corner, 0 none. */
  startTurn: -1 | 0 | 1;
  endTurn: -1 | 0 | 1;
  /** Face draining to this run (index into the solved faces), -1 if none. */
  face: number;
  chain: number;
  /** Distance of `a` along its chain. */
  s0: number;
}

export interface RoofEaveChain {
  runs: number[];
  closed: boolean;
  length: number;
}

const dist = (a: Vec2, b: Vec2): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const onSegment = (q: Vec2, a: Vec2, b: Vec2): boolean => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (!(l2 > 0)) return dist(q, a) < TOL;
  const t = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2;
  if (t < -TOL / Math.sqrt(l2) || t > 1 + TOL / Math.sqrt(l2)) return false;
  return Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) / Math.sqrt(l2) < TOL;
};
const onRing = (q: Vec2, ring: readonly Vec2[]): boolean => ring.some((a, i) => onSegment(q, a, ring[(i + 1) % ring.length]));

/** The pitched eave runs of a solved roof and the chains they form. */
export const roofEaveRuns = (res: Pick<SolvedRoofElement, 'lines' | 'eaveOutline' | 'faces'>): { runs: RoofEaveRun[]; chains: RoofEaveChain[] } => {
  const outline = res.eaveOutline;
  const raw: { a: Vec2; b: Vec2 }[] = [];
  for (const l of res.lines) {
    if (l.kind !== 'eave') continue;
    let a: Vec2 = [l.a[0], l.a[1]];
    let b: Vec2 = [l.b[0], l.b[1]];
    if (dist(a, b) < TOL) continue;
    const k = outline.findIndex((p, i) => onSegment(a, p, outline[(i + 1) % outline.length]) && onSegment(b, p, outline[(i + 1) % outline.length]));
    if (k < 0) continue;
    const p = outline[k];
    const q = outline[(k + 1) % outline.length];
    if ((b[0] - a[0]) * (q[0] - p[0]) + (b[1] - a[1]) * (q[1] - p[1]) < 0) [a, b] = [b, a];
    raw.push({ a, b });
  }
  const runs: RoofEaveRun[] = raw.map(({ a, b }) => {
    const length = dist(a, b);
    const dir: Vec2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    return {
      a,
      b,
      length,
      dir,
      out: [dir[1], -dir[0]],
      startTurn: 0,
      endTurn: 0,
      face: res.faces.findIndex((f) => onRing(mid, f.outer)),
      chain: -1,
      s0: 0,
    };
  });
  const next = runs.map((r) => runs.findIndex((o) => o !== r && dist(o.a, r.b) < TOL));
  const prev = runs.map((r) => runs.findIndex((o) => o !== r && dist(o.b, r.a) < TOL));
  runs.forEach((r, i) => {
    const j = next[i];
    if (j < 0) return;
    const c = r.dir[0] * runs[j].dir[1] - r.dir[1] * runs[j].dir[0];
    const t: -1 | 0 | 1 = c > 1e-9 ? 1 : c < -1e-9 ? -1 : 0;
    r.endTurn = t;
    runs[j].startTurn = t;
  });
  const chains: RoofEaveChain[] = [];
  const walk = (start: number, closed: boolean): void => {
    const ids: number[] = [];
    let s = 0;
    for (let i = start; i >= 0 && runs[i].chain < 0; i = next[i]) {
      runs[i].chain = chains.length;
      runs[i].s0 = s;
      s += runs[i].length;
      ids.push(i);
    }
    chains.push({ runs: ids, closed, length: s });
  };
  runs.forEach((_, i) => {
    if (prev[i] < 0) walk(i, false);
  });
  runs.forEach((r, i) => {
    if (r.chain < 0) walk(i, true);
  });
  return { runs, chains };
};

/** Total pitched eave length of a solved roof (mm): the gutter's length. */
export const roofGutterLength = (res: Pick<SolvedRoofElement, 'lines' | 'eaveOutline' | 'faces'>): number =>
  roofEaveRuns(res).runs.reduce((s, r) => s + r.length, 0);

// ---------------------------------------------------------------------------
// Downpipes on the gutter.

/** A downpipe as placed on the gutter. */
export interface PlacedDownpipe {
  id: Id;
  run: number;
  chain: number;
  /** Distance along its chain. */
  s: number;
  /** Eave point it hangs from. */
  eave: Vec2;
  /** Pipe centre in plan (the middle of the gutter). */
  centre: Vec2;
  diameter: number;
}

/** Horizontal offset of the gutter's back from the eave line (the fascia), and its width. */
const gutterOffsets = (r: Pick<Roof, 'fascia' | 'gutter'>): { back: number; width: number } => ({
  back: r.fascia ? r.fascia.thickness : 0,
  width: r.gutter ? r.gutter.size : 0,
});

/** The downpipes of a roof placed on its eave runs (each at the eave point nearest its plan point). */
export const placeDownpipes = (r: Pick<Roof, 'downpipes' | 'fascia' | 'gutter'>, runs: readonly RoofEaveRun[]): PlacedDownpipe[] => {
  const out: PlacedDownpipe[] = [];
  if (!runs.length) return out;
  const { back, width } = gutterOffsets(r);
  for (const d of r.downpipes ?? []) {
    let best = -1;
    let bestT = 0;
    let bestD = Infinity;
    runs.forEach((run, i) => {
      const t = Math.max(0, Math.min(run.length, (d.at[0] - run.a[0]) * run.dir[0] + (d.at[1] - run.a[1]) * run.dir[1]));
      const p: Vec2 = [run.a[0] + run.dir[0] * t, run.a[1] + run.dir[1] * t];
      const e = dist(p, d.at);
      if (e < bestD - 1e-9) {
        best = i;
        bestT = t;
        bestD = e;
      }
    });
    const run = runs[best];
    const eave: Vec2 = [run.a[0] + run.dir[0] * bestT, run.a[1] + run.dir[1] * bestT];
    const diameter = d.diameter && d.diameter > 0 ? d.diameter : DEFAULT_DOWNPIPE_DIAMETER;
    // In the gutter's middle; with no gutter, clear of the fascia.
    const off = back + (width > 0 ? width : diameter) / 2;
    out.push({
      id: d.id,
      run: best,
      chain: run.chain,
      s: run.s0 + bestT,
      eave,
      centre: [eave[0] + run.out[0] * off, eave[1] + run.out[1] * off],
      diameter,
    });
  }
  return out;
};

/** Distance along a chain from s to the nearest of `at` (cyclic on a closed chain); Infinity when none. */
const chainDistance = (s: number, at: readonly number[], chain: RoofEaveChain): number => {
  let best = Infinity;
  for (const x of at) {
    let d = Math.abs(s - x);
    if (chain.closed) d = Math.min(d, chain.length - d);
    best = Math.min(best, d);
  }
  return best;
};

/** Points along a chain where the nearest downpipe changes or the fall turns (downpipes and the midpoints between them). */
const chainBreaks = (at: readonly number[], chain: RoofEaveChain): number[] => {
  const s = [...at].sort((x, y) => x - y);
  const out = [...s];
  for (let i = 0; i + 1 < s.length; i++) out.push((s[i] + s[i + 1]) / 2);
  if (chain.closed && s.length >= 1) {
    let m = (s[s.length - 1] + s[0] + chain.length) / 2;
    if (m >= chain.length) m -= chain.length;
    out.push(m);
  }
  return out;
};

/** The id of the nearest downpipe to s along its chain (null when none). */
const nearestDownpipe = (s: number, pipes: readonly PlacedDownpipe[], chain: RoofEaveChain): Id | null => {
  let best: Id | null = null;
  let bestD = Infinity;
  for (const p of pipes) {
    let d = Math.abs(s - p.s);
    if (chain.closed) d = Math.min(d, chain.length - d);
    if (d < bestD - 1e-9) {
      best = p.id;
      bestD = d;
    }
  }
  return best;
};

// ---------------------------------------------------------------------------
// Catchment.

/** Sutherland-Hodgman clip of a ring to the half-plane dot(p, d) >= c (exact for areas). */
const clipHalf = (ring: Vec2[], d: Vec2, c: number): Vec2[] => {
  const out: Vec2[] = [];
  const f = (p: Vec2): number => p[0] * d[0] + p[1] * d[1] - c;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const fp = f(p);
    const fq = f(q);
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
};
const area = (r: readonly Vec2[]): number => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += r[j][0] * r[i][1] - r[i][0] * r[j][1];
  return Math.abs(s / 2);
};

export interface RoofDownpipeCatchment {
  /** Plan area draining to each downpipe (mm^2), in the record's order. */
  downpipes: { id: Id; area: number }[];
  /** Plan area of runs with no downpipe on their chain (mm^2). */
  undrained: number;
  /** Plan area of the whole roof (mm^2): the faces' outlines, openings included. */
  total: number;
}

/** How a solved roof's plan area splits between its downpipes. */
export const roofDownpipeCatchment = (r: Pick<Roof, 'downpipes' | 'fascia' | 'gutter'>, res: SolvedRoofElement): RoofDownpipeCatchment => {
  const { runs, chains } = roofEaveRuns(res);
  const pipes = placeDownpipes(r, runs);
  const acc = new Map<Id, number>(pipes.map((p) => [p.id, 0]));
  let undrained = 0;
  const total = res.faces.reduce((s, f) => s + area(f.outer), 0);
  let assigned = 0;
  // Each face drains to its runs; a face with several runs splits between them square to the eave.
  const runsOfFace = new Map<number, number[]>();
  runs.forEach((run, i) => {
    if (run.face >= 0) runsOfFace.set(run.face, [...(runsOfFace.get(run.face) ?? []), i]);
  });
  for (const [fi, ids] of runsOfFace) {
    const outer = res.faces[fi].outer;
    ids.sort((x, y) => runs[x].a[0] * runs[x].dir[0] + runs[x].a[1] * runs[x].dir[1] - (runs[y].a[0] * runs[y].dir[0] + runs[y].a[1] * runs[y].dir[1]));
    ids.forEach((ri, k) => {
      const run = runs[ri];
      const chain = chains[run.chain];
      const own = pipes.filter((p) => p.chain === run.chain);
      const base = run.a[0] * run.dir[0] + run.a[1] * run.dir[1];
      // Stretch ends along the run (local t); the first and last stretch of the face reach past the run's ends.
      const cuts = chainBreaks(
        own.map((p) => p.s),
        chain,
      )
        .map((s) => s - run.s0)
        .filter((t) => t > 1e-6 && t < run.length - 1e-6)
        .sort((x, y) => x - y);
      const edges = [k === 0 ? -Infinity : 0, ...cuts, k === ids.length - 1 ? Infinity : run.length];
      for (let i = 0; i + 1 < edges.length; i++) {
        let piece = outer;
        if (Number.isFinite(edges[i])) piece = clipHalf(piece, run.dir, base + edges[i]);
        if (Number.isFinite(edges[i + 1])) piece = clipHalf(piece, [-run.dir[0], -run.dir[1]], -(base + edges[i + 1]));
        const a = piece.length >= 3 ? area(piece) : 0;
        if (!(a > 0)) continue;
        const lo = Math.max(0, Number.isFinite(edges[i]) ? edges[i] : 0);
        const hi = Math.min(run.length, Number.isFinite(edges[i + 1]) ? edges[i + 1] : run.length);
        const id = nearestDownpipe(run.s0 + (lo + hi) / 2, own, chain);
        if (id === null) undrained += a;
        else acc.set(id, acc.get(id)! + a);
        assigned += a;
      }
    });
  }
  // Faces with no eave run of their own (never from the solver today) count as undrained.
  undrained += Math.max(0, total - assigned);
  return { downpipes: pipes.map((p) => ({ id: p.id, area: acc.get(p.id)! })), undrained, total };
};

// ---------------------------------------------------------------------------
// Meshes.

/** A gutter cross-section in (n, z): n out from the gutter's back, z down from its top (negative). */
export const gutterSection = (g: RoofGutter): Vec2[] => {
  const w = g.size;
  const t = Math.max(1, w / 100);
  if (g.profile === 'half-round') {
    const r = w / 2;
    const N = 12;
    const out: Vec2[] = [];
    for (let i = 0; i <= N; i++) {
      const a = Math.PI + (Math.PI * i) / N;
      out.push([r + r * Math.cos(a), r * Math.sin(a)]);
    }
    for (let i = N; i >= 0; i--) {
      const a = Math.PI + (Math.PI * i) / N;
      out.push([r + (r - t) * Math.cos(a), (r - t) * Math.sin(a)]);
    }
    return out;
  }
  const h = gutterDepth(g);
  return [
    [0, 0],
    [0, -h],
    [0.8 * w, -h],
    [w, 0],
    [w - 1.2 * t, 0],
    [0.8 * w - 0.6 * t, -h + t],
    [t, -h + t],
    [t, 0],
  ];
};

/** Depth of a gutter section (mm). */
export const gutterDepth = (g: RoofGutter): number => (g.profile === 'half-round' ? g.size / 2 : 0.75 * g.size);

/**
 * A solid swept through stations along a run: `rings[k]` is the section at
 * station k (same vertex count, the section's (n, z) order). The end caps are
 * the 2D section's triangles. Faces point outward (the winding is checked).
 */
const loft = (section: Vec2[], rings: Vec3[][]): MeshData | null => {
  const n = section.length;
  if (rings.length < 2 || n < 3) return null;
  const flat = section.flatMap((p) => [p[0], p[1]]);
  const tri = polygonTriangulation2D.get().triangulate(flat, []);
  if (!tri.ok) return null;
  const positions: number[] = [];
  for (const r of rings) for (const p of r) positions.push(p[0], p[1], p[2]);
  const indices: number[] = [];
  const last = (rings.length - 1) * n;
  for (let k = 0; k + 2 < tri.value.length; k += 3) {
    let [i0, i1, i2] = [tri.value[k], tri.value[k + 1], tri.value[k + 2]];
    const c = (flat[2 * i1] - flat[2 * i0]) * (flat[2 * i2 + 1] - flat[2 * i0 + 1]) - (flat[2 * i1 + 1] - flat[2 * i0 + 1]) * (flat[2 * i2] - flat[2 * i0]);
    if (c < 0) [i1, i2] = [i2, i1];
    indices.push(i0, i1, i2, last + i0, last + i2, last + i1);
  }
  for (let k = 0; k + 1 < rings.length; k++)
    for (let i = 0; i < n; i++) {
      const a = k * n + i;
      const b = k * n + ((i + 1) % n);
      const c = (k + 1) * n + ((i + 1) % n);
      const d = (k + 1) * n + i;
      indices.push(a, c, b, a, d, c);
    }
  // Outward faces: a positive signed volume.
  let vol = 0;
  for (let k = 0; k < indices.length; k += 3) {
    const [p, q, r] = [indices[k] * 3, indices[k + 1] * 3, indices[k + 2] * 3];
    vol +=
      positions[p] * (positions[q + 1] * positions[r + 2] - positions[q + 2] * positions[r + 1]) -
      positions[p + 1] * (positions[q] * positions[r + 2] - positions[q + 2] * positions[r]) +
      positions[p + 2] * (positions[q] * positions[r + 1] - positions[q + 1] * positions[r]);
  }
  if (vol < 0)
    for (let k = 0; k < indices.length; k += 3) {
      const t = indices[k + 1];
      indices[k + 1] = indices[k + 2];
      indices[k + 2] = t;
    }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
};

/**
 * Sweep a section along a run. `back` is the section's offset out from the
 * eave line; `top(t)` the Z of the section's z = 0 at run distance t; `ts` the
 * stations (sorted, 0 and length included). Ends are mitred by the corner turns.
 */
const sweepRun = (run: RoofEaveRun, section: Vec2[], back: number, ts: number[], top: (t: number) => number): MeshData | null => {
  const rings = ts.map((t, k) =>
    section.map(([n, z]) => {
      const off = back + n;
      const tt = k === 0 ? t - off * run.startTurn : k === ts.length - 1 ? t + off * run.endTurn : t;
      return [run.a[0] + run.dir[0] * tt + run.out[0] * off, run.a[1] + run.dir[1] * tt + run.out[1] * off, top(t) + z] as Vec3;
    }),
  );
  return loft(section, rings);
};

/** A vertical round pipe (16 sides) from z0 up to z1 at plan centre c. */
const pipeMesh = (c: Vec2, diameter: number, z0: number, z1: number): MeshData | null => {
  if (!(z1 - z0 > 1)) return null;
  const N = 16;
  const ring: Vec2[] = [];
  for (let i = 0; i < N; i++) ring.push([c[0] + (diameter / 2) * Math.cos((2 * Math.PI * i) / N), c[1] + (diameter / 2) * Math.sin((2 * Math.PI * i) / N)]);
  const p = planPrism([ring], () => z1, z1 - z0);
  return p ? { positions: Float32Array.from(p.positions), indices: Uint32Array.from(p.indices) } : null;
};

/** One derived part of a roof beside its plane pieces. */
export interface RoofAccessoryPart {
  /** Unique within the roof: 'fascia:i', 'gutter:i', 'soffit:i', 'downpipe:<id>', 'opening:<id>:<part key>'. */
  key: string;
  kind: 'fascia' | 'gutter' | 'soffit' | 'downpipe' | 'opening';
  mesh: MeshData;
  color: string;
  /** 0..1; 1 = opaque. */
  opacity: number;
  /** The project material's finish and image (a skylight part, v120, v122). */
  metalness?: number;
  roughness?: number;
  texture?: ResolvedTexture;
  surface?: SurfaceExtras;
}

/** Fields the parts read from the model (its materials only for the look of skylight parts). */
export type RoofPartsModel = Pick<SceneModel, 'levels' | 'parameters' | 'openingTypes'> & TypeMaterialModel;

/** The Z the downpipes run down to: the lowest storey's elevation. */
const groundZ = (m: Pick<SceneModel, 'levels'>): number => {
  const zs = Object.values(m.levels).map((l) => l.elevation).filter((z) => Number.isFinite(z));
  return zs.length ? Math.min(...zs) : 0;
};

/** Z of the gutter's top at chain distance s: its high point GUTTER_DROP under the eave, falling toward the nearest downpipe. */
const gutterTop = (res: SolvedRoofElement, g: RoofGutter, chain: RoofEaveChain, pipesAt: number[]): ((s: number) => number) => {
  const high = res.eaveZ - GUTTER_DROP;
  if (!pipesAt.length) return () => high;
  const fall = g.fall && g.fall > 0 ? g.fall : DEFAULT_GUTTER_FALL;
  // The farthest point from every downpipe is the high point.
  const probes = [0, chain.length, ...chainBreaks(pipesAt, chain)];
  const dMax = Math.max(...probes.map((s) => chainDistance(s, pipesAt, chain)));
  return (s) => high - (dMax - chainDistance(s, pipesAt, chain)) / fall;
};

/** The gutter's top Z under a placed downpipe (where the pipe leaves it). */
export const gutterTopAt = (r: Roof, res: SolvedRoofElement, s: number, chain: number): number | null => {
  if (!r.gutter) return null;
  const { runs, chains } = roofEaveRuns(res);
  const pipes = placeDownpipes(r, runs).filter((p) => p.chain === chain);
  return gutterTop(res, r.gutter, chains[chain], pipes.map((p) => p.s))(s);
};

/** The fascia, gutter, lining, downpipe and opening parts of one roof (world frame); [] when unsolved. */
export const roofAccessoryParts = (m: RoofPartsModel, r: Roof, resolved?: ResolvedRoof): RoofAccessoryPart[] => {
  const res = resolved ?? resolveRoof(m, r);
  if (res.status !== 'solved') return [];
  const out: RoofAccessoryPart[] = [];
  const trim = (key: string, kind: RoofAccessoryPart['kind'], mesh: MeshData | null, color = ROOF_TRIM_COLOR): void => {
    if (mesh && mesh.indices.length) out.push({ key, kind, mesh, color, opacity: 1 });
  };
  const needRuns = r.fascia || r.gutter || r.soffit || r.downpipes?.length;
  const { runs, chains } = needRuns ? roofEaveRuns(res) : { runs: [], chains: [] };
  const pipes = placeDownpipes(r, runs);
  if (r.fascia) {
    const f = r.fascia;
    const section: Vec2[] = [
      [0, 0],
      [0, -f.depth],
      [f.thickness, -f.depth],
      [f.thickness, 0],
    ];
    runs.forEach((run, i) => trim(`fascia:${i}`, 'fascia', sweepRun(run, section, 0, [0, run.length], () => res.eaveZ)));
  }
  if (r.gutter) {
    const g = r.gutter;
    const section = gutterSection(g);
    const back = r.fascia ? r.fascia.thickness : 0;
    const tops = chains.map((c, ci) =>
      gutterTop(
        res,
        g,
        c,
        pipes.filter((p) => p.chain === ci).map((p) => p.s),
      ),
    );
    const breaks = chains.map((c, ci) =>
      chainBreaks(
        pipes.filter((p) => p.chain === ci).map((p) => p.s),
        c,
      ),
    );
    runs.forEach((run, i) => {
      const inner = breaks[run.chain].map((s) => s - run.s0).filter((t) => t > 1e-6 && t < run.length - 1e-6);
      const ts = [0, ...[...new Set(inner)].sort((x, y) => x - y), run.length];
      trim(`gutter:${i}`, 'gutter', sweepRun(run, section, back, ts, (t) => tops[run.chain](run.s0 + t)));
    });
    const depth = gutterDepth(g);
    for (const p of pipes) trim(`downpipe:${p.id}`, 'downpipe', pipeMesh(p.centre, p.diameter, groundZ(m), tops[p.chain](p.s) - depth + 1));
  } else for (const p of pipes) trim(`downpipe:${p.id}`, 'downpipe', pipeMesh(p.centre, p.diameter, groundZ(m), res.eaveZ - (r.fascia?.depth ?? 0)));
  if (r.soffit && runs.length && r.overhang > 0) {
    const pitch = roofPitch(m, r);
    const vertical = r.thickness / Math.cos(pitch);
    const topZ = res.eaveZ - Math.max(r.fascia ? r.fascia.depth : 0, vertical);
    // Strips square in from each eave run as deep as the overhang, kept between the plate line and the eave line.
    const strips: MultiPoly = runs.map((run) => ({
      outer: [run.a, run.b, [run.b[0] - run.out[0] * r.overhang, run.b[1] - run.out[1] * r.overhang], [run.a[0] - run.out[0] * r.overhang, run.a[1] - run.out[1] * r.overhang]],
      holes: [],
    }));
    let union: MultiPoly = [];
    for (const s of strips) {
      const u = polyBool('union', union, [s]);
      if (u.ok) union = u.value;
    }
    const between = polyBool('difference', [{ outer: res.eaveOutline, holes: [] }], [{ outer: r.footprint, holes: [] }]);
    const lining = between.ok ? polyBool('intersection', between.value, union) : null;
    if (lining?.ok)
      lining.value.forEach((piece, i) => {
        const p = planPrism([piece.outer, ...piece.holes], () => topZ, r.soffit!.thickness);
        if (p) trim(`soffit:${i}`, 'soffit', { positions: Float32Array.from(p.positions), indices: Uint32Array.from(p.indices) }, ROOF_SOFFIT_COLOR);
      });
  }
  for (const placed of res.openings ?? []) {
    const o = r.openings?.find((x) => x.id === placed.id);
    if (!o) continue;
    for (const part of roofOpeningTypeParts({ openingTypes: m.openingTypes, materials: m.materials, textures: m.textures, parameters: m.parameters ?? {} }, r, o, placed))
      out.push({
        key: `opening:${o.id}:${part.key}`,
        kind: 'opening',
        mesh: part.mesh,
        color: part.color,
        opacity: part.opacity,
        metalness: part.metalness,
        roughness: part.roughness,
        ...(part.texture ? { texture: part.texture } : {}),
        ...(part.surface ? { surface: part.surface } : {}),
      });
  }
  return out;
};

/** Every world mesh of a roof: its plane pieces (openings cut), then its parts. Sections and elevations read this. */
export const roofElementMeshes = (m: RoofPartsModel, r: Roof): { key: string; mesh: MeshData; color?: string; opacity?: number }[] => {
  const res = resolveRoof(m, r);
  if (res.status !== 'solved') return [];
  const pieces = res.parts.map((p, i) => ({ key: `${i}`, mesh: { positions: Float32Array.from(p.positions), indices: Uint32Array.from(p.indices) } }));
  return [...pieces, ...roofAccessoryParts(m, r, res).map((a) => ({ key: a.key, mesh: a.mesh, color: a.color, opacity: a.opacity }))];
};

// ---------------------------------------------------------------------------
// Plan symbols.

/** What a roof's parts draw in plan (model mm). */
export interface RoofPartsPlan {
  /** Fascia and gutter edge lines along the eaves. */
  trims: [Vec2, Vec2][];
  /** Downpipes: centre and diameter. */
  downpipes: { id: Id; centre: Vec2; diameter: number }[];
  /** Opening rectangles (the holes) with their two diagonals. */
  openings: { id: Id; ring: Vec2[] }[];
}

/** The plan lines of a solved roof's parts: the fascia's and gutter's outer edges, downpipes and openings. */
export const roofPartsPlan = (r: Roof, res: SolvedRoofElement): RoofPartsPlan => {
  const out: RoofPartsPlan = { trims: [], downpipes: [], openings: [] };
  const needRuns = r.fascia || r.gutter || r.downpipes?.length;
  const { runs } = needRuns ? roofEaveRuns(res) : { runs: [] as RoofEaveRun[] };
  const offsets: number[] = [];
  if (r.fascia) offsets.push(r.fascia.thickness);
  if (r.gutter) offsets.push((r.fascia?.thickness ?? 0) + r.gutter.size);
  for (const off of offsets)
    for (const run of runs) {
      const t0 = -off * run.startTurn;
      const t1 = run.length + off * run.endTurn;
      const at = (t: number): Vec2 => [run.a[0] + run.dir[0] * t + run.out[0] * off, run.a[1] + run.dir[1] * t + run.out[1] * off];
      out.trims.push([at(t0), at(t1)]);
    }
  for (const p of placeDownpipes(r, runs)) out.downpipes.push({ id: p.id, centre: p.centre, diameter: p.diameter });
  for (const o of res.openings ?? []) out.openings.push({ id: o.id, ring: o.ring });
  return out;
};

/** A circle as a closed polyline of `n` segments. */
export const circleRing = (c: Vec2, d: number, n = 16): Vec2[] => {
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) out.push([c[0] + (d / 2) * Math.cos((2 * Math.PI * i) / n), c[1] + (d / 2) * Math.sin((2 * Math.PI * i) / n)]);
  return out;
};

/** Patch helpers' shared validation: a downpipe as stored, or null. */
export const cleanDownpipe = (d: unknown): RoofDownpipe | null => {
  const x = d as Partial<RoofDownpipe> | null;
  if (!x || typeof x.id !== 'string' || !x.id || !Array.isArray(x.at) || !Number.isFinite(x.at[0]) || !Number.isFinite(x.at[1])) return null;
  return {
    id: x.id,
    at: [x.at[0], x.at[1]],
    ...(typeof x.diameter === 'number' && Number.isFinite(x.diameter) && x.diameter > 0 ? { diameter: x.diameter } : {}),
  };
};
