/**
 * Invariants and the membership oracle for polygon-boolean-2d (design
 * section 5.5). Pure TypeScript, local frame, exact predicates. Each check
 * returns `{ name, level, ok, measured, limit }`:
 *
 * must     valid MultiPoly (open rings, >= 3 points, finite, no zero-length edge,
 *          no repeated vertex), simple (no crossing, no ring overlap, no self-touch,
 *          no zero-width spur within tolerance: geom/segments.ts ringSpurs),
 *          holes inside their outer, pieces pairwise disjoint; area identities
 *          |A u B| + |A n B| = |A| + |B|, |A - B| + |A n B| = |A|,
 *          |A xor B| = |A u B| - |A n B|; idempotence when A = B; truths;
 *          membership by seeded samples plus points 4 tol off every edge midpoint
 *          and vertex of the inputs and outputs (expected = op(inA, inB), samples
 *          within 2 tol of any boundary skipped).
 * contract orientation when caps.orientation === 'normalized' (outer CCW, holes CW);
 *          snap grid when caps.quantumMm > 0.
 * report   observed orientation, vertex-count ratio, piece overlaps along edges.
 *
 * |A| and |B| enter an identity only when the input itself is a valid MultiPoly
 * (simple rings, holes inside, disjoint pieces): a bow-tie or overlapping
 * pieces have no area the kit can measure without a boolean engine. Membership
 * still applies to them (even-odd per piece, OR across pieces; geom/pip.ts).
 */
import type { Vec2 } from '@core/geometry/vec2';
import type { MultiPoly, Ring } from '@core/geometry/polyTypes';
import type { BoolOp } from '@core/blocks/polygon-boolean-2d/port';
import type { InvariantResult } from '../port-spec';
import type { Tolerance } from '../tolerance';
import { ulp } from '../tolerance';
import { EdgeIndex } from '../geom/pip';
import { ringSpurs, segmentDefects } from '../geom/segments';
import { bboxOf, bboxEmpty, bboxOverlap, localMulti, multiArea, originOf, ringPerimeter, ringsOf, signedRingArea, type Bbox } from '../geom/frame';
import { boundarySamples, stratifiedSamples, spreadIndices, uniformSamples } from '../geom/sample';
import { mulberry32, seedOf } from '../prng';
import { hausdorffMulti } from '../geom/hausdorff';

export const OPS: readonly BoolOp[] = ['union', 'intersection', 'difference', 'xor'];

const MEMBER: Record<BoolOp, (a: boolean, b: boolean) => boolean> = {
  union: (a, b) => a || b,
  intersection: (a, b) => a && b,
  difference: (a, b) => a && !b,
  xor: (a, b) => a !== b,
};

const must = (name: string, ok: boolean, measured?: number | string, limit?: number | string, detail?: string): InvariantResult => ({
  name,
  level: 'must',
  ok,
  ...(measured !== undefined ? { measured } : {}),
  ...(limit !== undefined ? { limit } : {}),
  ...(detail ? { detail } : {}),
});
const report = (name: string, measured: number | string, detail?: string): InvariantResult => ({ name, level: 'report', ok: true, measured, ...(detail ? { detail } : {}) });

// ---------- structural checks (any MultiPoly, local frame) ----------

/** Open rings, >= 3 points, finite, no zero-length edge, no repeated vertex. Problems, at most `limit`. */
export const ringProblems = (m: MultiPoly, limit = 6): string[] => {
  const out: string[] = [];
  const add = (s: string) => {
    if (out.length < limit) out.push(s);
  };
  m.forEach((p, pi) => {
    if (!p || !Array.isArray(p.outer) || !Array.isArray(p.holes)) return add(`p${pi}: not { outer, holes }`);
    [p.outer, ...p.holes].forEach((r, ri) => {
      const at = `p${pi}r${ri}`;
      if (r.length < 3) add(`${at}: ${r.length} points`);
      if (r.some((q) => !Array.isArray(q) || q.length !== 2 || !Number.isFinite(q[0]) || !Number.isFinite(q[1]))) return add(`${at}: non-finite or malformed point`);
      if (r.length >= 2 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) add(`${at}: closed (first vertex repeated at the end)`);
      const seen = new Set<string>();
      for (let i = 0; i < r.length; i++) {
        const q = r[i];
        const nx = r[(i + 1) % r.length];
        if (r.length > 1 && q[0] === nx[0] && q[1] === nx[1]) add(`${at}e${i}: zero-length edge`);
        const k = `${q[0]},${q[1]}`;
        if (seen.has(k) && !(i === r.length - 1 && k === `${r[0][0]},${r[0][1]}`)) add(`${at}v${i}: repeated vertex ${k}`);
        seen.add(k);
      }
    });
  });
  return out;
};

/**
 * Every hole vertex inside its outer or within tol of it; hole area below the outer's; no hole inside another
 * hole of the same piece (an island must be its own piece: a nested "hole" reads as solid under even-odd, so
 * membership alone would pass it, and app consumers such as the triangulator would not).
 */
export const holeProblems = (m: MultiPoly, tol: number, limit = 6): string[] => {
  const out: string[] = [];
  m.forEach((p, pi) => {
    if (!p.holes.length) return;
    const outer = new EdgeIndex([{ outer: p.outer, holes: [] }], tol);
    const aOuter = Math.abs(signedRingArea(p.outer));
    p.holes.forEach((h, hi) => {
      if (out.length >= limit) return;
      const bad = h.find((q) => !outer.inside(q) && !outer.nearBoundary(q, tol));
      if (bad) out.push(`p${pi}h${hi + 1}: vertex ${bad[0]},${bad[1]} outside its outer`);
      else if (Math.abs(signedRingArea(h)) > aOuter + tol) out.push(`p${pi}h${hi + 1}: larger than its outer`);
    });
    if (p.holes.length < 2) return;
    const holeIdx = p.holes.map((h) => new EdgeIndex([{ outer: h, holes: [] }], tol));
    const boxes = p.holes.map((h) => bboxOf([h]));
    for (let i = 0; i < p.holes.length && out.length < limit; i++) {
      for (let j = 0; j < p.holes.length && out.length < limit; j++) {
        if (i === j || !bboxOverlap(boxes[i], boxes[j], tol)) continue;
        const v = p.holes[i].find((q) => holeIdx[j].inside(q) && !holeIdx[j].nearBoundary(q, tol));
        if (v) out.push(`p${pi}h${i + 1}: vertex ${v[0]},${v[1]} inside hole h${j + 1}`);
      }
    }
  });
  return out;
};

/**
 * Pieces overlapping by a vertex, or an outer-edge midpoint, of one strictly inside another (beyond tol).
 * Midpoints catch overlaps whose vertices all lie on the other piece's boundary: two squares sharing a
 * strip along collinear edges, or rotated wall bands overlapping at their ends (robust/crossing/lattice-45deg,
 * whose bands' bboxes are too large for sampledPieceOverlaps to hit the 200 x 200 mm overlaps).
 */
export const pieceOverlapProblems = (m: MultiPoly, tol: number, limit = 6): string[] => {
  const out: string[] = [];
  if (m.length < 2) return out;
  const boxes = m.map((p) => bboxOf([p.outer]));
  const idx = m.map((p) => new EdgeIndex([p], tol));
  const strictlyIn = (j: number, q: Vec2) => idx[j].inside(q) && !idx[j].nearBoundary(q, tol);
  for (let i = 0; i < m.length && out.length < limit; i++) {
    for (let j = 0; j < m.length && out.length < limit; j++) {
      if (i === j || !bboxOverlap(boxes[i], boxes[j], tol)) continue;
      const r = m[i].outer;
      const v = r.find((q) => strictlyIn(j, q));
      if (v) {
        out.push(`p${i} vertex ${v[0]},${v[1]} inside p${j}`);
        continue;
      }
      for (let k = 0; k < r.length; k++) {
        const q = r[(k + 1) % r.length];
        const mid: Vec2 = [(r[k][0] + q[0]) / 2, (r[k][1] + q[1]) / 2];
        if (strictlyIn(j, mid)) {
          out.push(`p${i} edge midpoint ${mid[0]},${mid[1]} inside p${j}`);
          break;
        }
      }
    }
  }
  return out;
};

/**
 * Samples inside more than one piece (beyond 2 tol of every boundary): catches overlaps whose vertices all
 * lie on the other piece's boundary (two squares sharing a strip along collinear edges), which the vertex
 * test cannot see.
 */
export const sampledPieceOverlaps = (m: MultiPoly, tol: number, seed: string, cap = 64): number => {
  if (m.length < 2) return 0;
  const idx = new EdgeIndex(m, 2 * tol);
  const rnd = mulberry32(seedOf(`${seed}|overlap`));
  let n = 0;
  for (const i of spreadIndices(m.length, cap)) {
    for (const p of stratifiedSamples(bboxOf([m[i].outer]), rnd)) {
      if (!idx.nearBoundary(p, 2 * tol) && idx.piecesContaining(p).length > 1) n++;
    }
  }
  return n;
};

/** A MultiPoly the kit can measure exactly: valid rings, simple, holes inside, disjoint pieces. */
export const isCleanMultiPoly = (m: MultiPoly, tol: number): boolean => {
  if (ringProblems(m, 1).length) return false;
  const d = segmentDefects(m, tol, 1);
  // Pieces sharing an edge (pieceOverlaps) still add up when their interiors are disjoint; the checks below decide.
  if (d.crossings.length || d.overlaps.length || d.selfTouches.length) return false;
  return holeProblems(m, tol, 1).length === 0 && pieceOverlapProblems(m, tol, 1).length === 0 && sampledPieceOverlaps(m, tol, 'clean') === 0;
};

const vertexCount = (m: MultiPoly): number => m.reduce((n, p) => n + p.outer.length + p.holes.reduce((k, h) => k + h.length, 0), 0);

const sameMulti = (a: MultiPoly, b: MultiPoly): boolean => JSON.stringify(a) === JSON.stringify(b);

// ---------- the check ----------

export interface Poly2DTruths {
  area?: Partial<Record<BoolOp, number>>;
  pieces?: Partial<Record<BoolOp, number>>;
}

export interface Poly2DCheckInput {
  subject: MultiPoly;
  clip: MultiPoly;
  /** Per op: the output MultiPoly, or null when that op returned ok:false. */
  outputs: Partial<Record<BoolOp, MultiPoly | null>>;
  tol: Tolerance;
  caps: { orientation?: string; quantumMm?: number };
  truths?: Poly2DTruths;
  /** Seeds the membership samples (the fixture id). */
  seed: string;
  samples: number;
  pieceSampleCap: number;
  /**
   * 'report' for invalid input (crossing rings, fixture tag `invalid-input`): the region such an input
   * means is a reading (even-odd, union of holes, ...), so membership is measured, not judged; the output
   * must still be a valid MultiPoly.
   */
  membership?: 'must' | 'report';
  /**
   * Membership also samples points just off every edge midpoint and vertex of the inputs and of each output
   * (geom/sample.ts boundarySamples, 4 tol away). Default true; false only in the kit self-test that shows why.
   */
  boundarySamples?: boolean;
}

export const checkPoly2D = (c: Poly2DCheckInput): InvariantResult[] => {
  const res: InvariantResult[] = [];
  const o: Vec2 = originOf(ringsOf(c.subject, c.clip));
  const A = localMulti(c.subject, o);
  const B = localMulti(c.clip, o);
  const len = c.tol.lengthMm;
  const areaTol = c.tol.areaMm2;
  const ops = OPS.filter((op) => c.outputs[op] != null);
  const out: Partial<Record<BoolOp, MultiPoly>> = {};
  for (const op of ops) out[op] = localMulti(c.outputs[op] as MultiPoly, o);

  // Structure of every output.
  const onInput = new EdgeIndex([...A, ...B], 4 * len);
  for (const op of ops) {
    const m = out[op] as MultiPoly;
    const rp = ringProblems(m);
    res.push(must(`valid-rings:${op}`, rp.length === 0, rp.length, 0, rp.join('; ')));
    if (rp.some((s) => s.includes('non-finite') || s.includes('not {'))) continue; // geometry below would be meaningless
    const d = segmentDefects(m, len);
    const simple = [
      ...d.crossings.map((s) => `cross ${s}`),
      ...d.overlaps.map((s) => `overlap ${s}`),
      ...d.selfTouches.map((s) => `self-touch ${s}`),
      ...ringSpurs(m, len).map((s) => `spur ${s}`),
    ];
    res.push(must(`simple:${op}`, simple.length === 0, simple.length, 0, simple.join('; ')));
    if (d.pieceOverlaps.length) res.push(report(`piece-edge-overlaps:${op}`, d.pieceOverlaps.length, d.pieceOverlaps.join('; ')));
    const hp = holeProblems(m, len);
    res.push(must(`holes-inside:${op}`, hp.length === 0, hp.length, 0, hp.join('; ')));
    const pp = pieceOverlapProblems(m, len);
    res.push(must(`pieces-disjoint:${op}`, pp.length === 0, pp.length, 0, pp.join('; ')));
    // Every output vertex is an input vertex or a crossing of input edges, so it lies on an input boundary.
    // (Not in the spec's list; added after a 1 um shift of every output escaped sampling on 104 of 122 fixtures.)
    let off = 0;
    let firstOff = '';
    for (const r of ringsOf(m))
      for (const p of r)
        if (!onInput.nearBoundary(p, 4 * len)) {
          off++;
          if (!firstOff) firstOff = `${p[0] + o[0]},${p[1] + o[1]}`;
        }
    res.push(must(`on-input-boundary:${op}`, off === 0, off, 0, firstOff ? `first vertex off the inputs: ${firstOff}` : undefined));
    // Contracts.
    if (c.caps.orientation === 'normalized') {
      // Orientation is judged only on rings wider than the tolerance (|area| > len * perimeter, a mean width
      // above ~2 len): a sub-tolerance sliver has no measurable orientation, and moving its vertices within
      // len can flip its sign (polygon-clipping returns such a CW sliver triangle of 3e-9 mm2 on
      // robust/collinear/opening-strip-flush-end-45deg).
      const bad: string[] = [];
      let slivers = 0;
      const judged = (r: Ring): boolean => {
        const ok = Math.abs(signedRingArea(r)) > len * ringPerimeter(r);
        if (!ok) slivers++;
        return ok;
      };
      m.forEach((p, pi) => {
        if (judged(p.outer) && signedRingArea(p.outer) <= 0) bad.push(`p${pi} outer not CCW`);
        p.holes.forEach((h, hi) => {
          if (judged(h) && signedRingArea(h) >= 0) bad.push(`p${pi}h${hi + 1} not CW`);
        });
      });
      res.push({ name: `orientation:${op}`, level: 'contract', ok: bad.length === 0, measured: bad.length, limit: 0, ...(bad.length ? { detail: bad.slice(0, 6).join('; ') } : {}) });
      if (slivers) res.push(report(`orientation-sub-tolerance-rings:${op}`, slivers, 'rings too thin to have a measurable orientation; not judged'));
    }
    const q = c.caps.quantumMm ?? 0;
    if (q > 0) {
      let worstOff = 0;
      for (const r of ringsOf(c.outputs[op] as MultiPoly))
        for (const p of r)
          for (const x of p) {
            const off = Math.abs(x / q - Math.round(x / q)) * q;
            if (off > Math.max(1e-9 * q, 4 * ulp(x, 52))) worstOff = Math.max(worstOff, off);
          }
      res.push({ name: `quantum-grid:${op}`, level: 'contract', ok: worstOff === 0, measured: worstOff, limit: 0 });
    }
    // Reports.
    let ccwOuter = 0;
    let cwHoles = 0;
    let holes = 0;
    for (const p of m) {
      if (signedRingArea(p.outer) > 0) ccwOuter++;
      for (const h of p.holes) {
        holes++;
        if (signedRingArea(h) < 0) cwHoles++;
      }
    }
    res.push(report(`orientation-observed:${op}`, `outer ccw ${ccwOuter}/${m.length}, holes cw ${cwHoles}/${holes}`));
    const vin = vertexCount(A) + vertexCount(B);
    res.push(report(`vertex-ratio:${op}`, vin ? vertexCount(m) / vin : 0));
  }

  // Areas and identities.
  const area: Partial<Record<BoolOp, number>> = {};
  for (const op of ops) area[op] = multiArea(out[op] as MultiPoly);
  const cleanA = isCleanMultiPoly(A, len);
  const cleanB = isCleanMultiPoly(B, len);
  const aA = cleanA ? multiArea(A) : NaN;
  const aB = cleanB ? multiArea(B) : NaN;
  const scale = Math.max(Number.isNaN(aA) ? 0 : aA, Number.isNaN(aB) ? 0 : aB, ...ops.map((op) => area[op] as number), 1);
  const lim = (terms: number) => terms * areaTol + 1e-12 * scale;
  const ident = (name: string, lhs: number, rhs: number, terms: number) => {
    const diff = Math.abs(lhs - rhs);
    res.push(must(name, diff <= lim(terms), diff, lim(terms)));
  };
  const has = (...k: BoolOp[]) => k.every((op) => area[op] !== undefined);
  if (has('union', 'intersection', 'xor')) ident('area:xor=union-intersection', area.xor as number, (area.union as number) - (area.intersection as number), 3);
  if (cleanA && cleanB && has('union', 'intersection')) ident('area:union+intersection=A+B', (area.union as number) + (area.intersection as number), aA + aB, 4);
  if (cleanA && has('difference', 'intersection')) ident('area:difference+intersection=A', (area.difference as number) + (area.intersection as number), aA, 3);
  if (!cleanA || !cleanB) res.push(report('area:inputs-measurable', `${cleanA ? 'A' : '-'}${cleanB ? 'B' : '-'}`, 'identities with |A| or |B| skipped: input not a valid MultiPoly'));
  if (sameMulti(c.subject, c.clip) && cleanA) {
    if (area.union !== undefined) ident('idempotence:union=A', area.union, aA, 2);
    if (area.intersection !== undefined) ident('idempotence:intersection=A', area.intersection, aA, 2);
    if (area.difference !== undefined) ident('idempotence:difference=0', area.difference, 0, 2);
    if (area.xor !== undefined) ident('idempotence:xor=0', area.xor, 0, 2);
  }
  for (const [op, want] of Object.entries(c.truths?.area ?? {}) as [BoolOp, number][]) {
    if (area[op] !== undefined) ident(`truth:area:${op}`, area[op] as number, want, 1);
  }
  for (const [op, want] of Object.entries(c.truths?.pieces ?? {}) as [BoolOp, number][]) {
    const m = out[op];
    if (m) res.push(must(`truth:pieces:${op}`, m.length === want, m.length, want));
  }

  // Membership oracle.
  const skip = 2 * len;
  const idxA = new EdgeIndex(A, skip);
  const idxB = new EdgeIndex(B, skip);
  const joint: Bbox = bboxOf(ringsOf(A, B));
  const rnd = mulberry32(seedOf(c.seed));
  const base: Vec2[] = bboxEmpty(joint) ? [] : uniformSamples(joint, c.samples, rnd);
  for (const m of [A, B]) for (const i of spreadIndices(m.length, c.pieceSampleCap)) base.push(...stratifiedSamples(bboxOf([m[i].outer]), rnd));
  // Points 4 tol off every input and output edge and vertex (beyond the 2 tol skip): a wrong region next to an
  // edge is hit however small it is against the joint bbox (deterministic, no seed needed).
  const near = 4 * len;
  const targeted = c.boundarySamples !== false;
  if (targeted) base.push(...boundarySamples([...A, ...B], near));
  const baseIn = base.map((p) => ({ p, near: idxA.nearBoundary(p, skip) || idxB.nearBoundary(p, skip), a: idxA.inside(p), b: idxB.inside(p) }));
  for (const op of ops) {
    const m = out[op] as MultiPoly;
    const idxO = new EdgeIndex(m, skip);
    const extra: Vec2[] = [];
    for (const i of spreadIndices(m.length, c.pieceSampleCap)) extra.push(...stratifiedSamples(bboxOf([m[i].outer]), mulberry32(seedOf(`${c.seed}|${op}|${i}`))));
    if (targeted) extra.push(...boundarySamples(m, near));
    const all = [...baseIn, ...extra.map((p) => ({ p, near: idxA.nearBoundary(p, skip) || idxB.nearBoundary(p, skip), a: idxA.inside(p), b: idxB.inside(p) }))];
    let checked = 0;
    let wrong = 0;
    let multi = 0;
    const examples: string[] = [];
    for (const s of all) {
      if (s.near || idxO.nearBoundary(s.p, skip)) continue;
      checked++;
      const want = MEMBER[op](s.a, s.b);
      const got = idxO.inside(s.p);
      if (want !== got) {
        wrong++;
        if (examples.length < 3) examples.push(`${got ? 'in' : 'out'} at ${s.p[0] + o[0]},${s.p[1] + o[1]} (want ${want ? 'in' : 'out'})`);
      }
      if (got && m.length > 1 && idxO.piecesContaining(s.p).length > 1) multi++;
    }
    if (c.membership === 'report') res.push(report(`membership-even-odd:${op}`, `${wrong}/${checked}`, examples.join('; ')));
    else res.push(must(`membership:${op}`, wrong === 0, `${wrong}/${checked}`, 0, examples.join('; ')));
    if (multi) res.push(must(`pieces-disjoint-samples:${op}`, false, multi, 0, 'samples inside more than one output piece'));
  }
  return res;
};

// ---------- metamorphic and differential relations ----------

/**
 * Do two MultiPolys describe the same region within tolerance? Membership on seeded samples (points within
 * 2 lenTol of either boundary skipped) and net area (within areaTol) are judged; the boundary Hausdorff
 * distance is reported only, because a sub-tolerance sliver (a float-rotated face a few ulp off its
 * neighbour) moves it by a whole feature width while the region is the same.
 *
 * Like the membership oracle, the samples include points 4 lenTol off every edge midpoint and vertex of both
 * (geom/sample.ts boundarySamples): uniform and per-piece samples thin out with the bbox, so a wrong region beside
 * a long edge (an opening moved along a 2e7 mm strip) is hit only there. `boundarySamples: false` only in the kit
 * self-test that shows the blind spot.
 */
export const sameRegion = (
  name: string,
  x: MultiPoly,
  y: MultiPoly,
  lenTol: number,
  areaTol: number,
  seed: string,
  samples = 256,
  cap = 64,
  opts: { boundarySamples?: boolean } = {},
): InvariantResult[] => {
  const o = originOf(ringsOf(x, y));
  const X = localMulti(x, o);
  const Y = localMulti(y, o);
  const skip = 2 * lenTol;
  const ix = new EdgeIndex(X, skip);
  const iy = new EdgeIndex(Y, skip);
  const rnd = mulberry32(seedOf(seed));
  const box = bboxOf(ringsOf(X, Y));
  const pts: Vec2[] = bboxEmpty(box) ? [] : uniformSamples(box, samples, rnd);
  for (const m of [X, Y]) for (const i of spreadIndices(m.length, cap)) pts.push(...stratifiedSamples(bboxOf([m[i].outer]), rnd));
  if (opts.boundarySamples !== false) pts.push(...boundarySamples([...X, ...Y], 4 * lenTol));
  let checked = 0;
  let wrong = 0;
  const examples: string[] = [];
  for (const p of pts) {
    if (ix.nearBoundary(p, skip) || iy.nearBoundary(p, skip)) continue;
    checked++;
    const a = ix.inside(p);
    if (a !== iy.inside(p)) {
      wrong++;
      if (examples.length < 3) examples.push(`${p[0] + o[0]},${p[1] + o[1]} in ${a ? 'first' : 'second'} only`);
    }
  }
  const dA = Math.abs(multiArea(X) - multiArea(Y));
  const limA = areaTol + 1e-12 * Math.max(multiArea(X), multiArea(Y), 1);
  return [
    must(`${name}:membership`, wrong === 0, `${wrong}/${checked}`, 0, examples.join('; ')),
    must(`${name}:area`, dA <= limA, dA, limA),
    report(`${name}:hausdorff`, hausdorffMulti(X, Y)),
  ];
};
