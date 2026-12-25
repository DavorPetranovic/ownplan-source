/**
 * Translation-safe kit geometry (design section 5.4, D26). Every measure is
 * taken in the fixture's local frame: coordinates minus the bbox minimum of the
 * inputs. A naive shoelace at (3e8, 6.25e9) mm has an ulp near 256 mm², so the
 * kit would fail itself; recentred, its own error stays below the adapter's
 * tolerance. The kit never measures with src/core/geometry/polygon.ts.
 */
import type { Vec2 } from '@core/geometry/vec2';
import type { MultiPoly, Ring } from '@core/geometry/polyTypes';

/**
 * The shift for one axis whose coordinates span [lo, hi]: the bbox minimum when every coordinate is within a
 * factor of 2 of it, so each subtraction is exact (Sterbenz) - any site-sized extent at survey offsets;
 * otherwise 0 (no shift). The spec's "origin = bbox minimum" alone is not exact when the extent is comparable
 * to the magnitude (a model straddling 0, coordinates -8e3 .. 3e4): distinct vertices 1e-12 apart collapsed
 * onto one local point and read as zero-length edges. Without the shift nothing is lost there, because the
 * magnitudes are already of the order of the extent.
 */
const axisShift = (lo: number, hi: number): number => {
  if (!(Number.isFinite(lo) && Number.isFinite(hi))) return 0;
  if (lo > 0 && hi <= 2 * lo) return lo;
  if (hi < 0 && lo >= 2 * hi) return hi;
  return 0;
};

/** Origin of the local frame: per axis, the exact shift of {@link axisShift}. */
export const originOf = (rings: Iterable<Ring>): Vec2 => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rings) {
    for (const p of r) {
      if (p[0] < x0) x0 = p[0];
      if (p[1] < y0) y0 = p[1];
      if (p[0] > x1) x1 = p[0];
      if (p[1] > y1) y1 = p[1];
    }
  }
  return [axisShift(x0, x1), axisShift(y0, y1)];
};

export const local = (r: Ring, o: Vec2): Ring => r.map((p) => [p[0] - o[0], p[1] - o[1]] as Vec2);

export const localMulti = (m: MultiPoly, o: Vec2): MultiPoly =>
  m.map((p) => ({ outer: local(p.outer, o), holes: p.holes.map((h) => local(h, o)) }));

export function* ringsOf(...ms: MultiPoly[]): Generator<Ring> {
  for (const m of ms) {
    for (const p of m) {
      yield p.outer;
      yield* p.holes;
    }
  }
}

/** Shoelace relative to the first vertex: no 1e18-sized cross terms. */
export const signedRingArea = (r: Ring): number => {
  if (r.length < 3) return 0;
  const [ox, oy] = r[0];
  let a = 0;
  for (let i = 1; i + 1 < r.length; i++) a += (r[i][0] - ox) * (r[i + 1][1] - oy) - (r[i + 1][0] - ox) * (r[i][1] - oy);
  return a / 2;
};

/** Net area of a MultiPoly whose rings are simple and whose holes lie in their outer (call in the local frame). */
export const multiArea = (m: MultiPoly): number => {
  let a = 0;
  for (const p of m) {
    a += Math.abs(signedRingArea(p.outer));
    for (const h of p.holes) a -= Math.abs(signedRingArea(h));
  }
  return a;
};

export const ringPerimeter = (r: Ring): number => {
  let s = 0;
  for (let i = 0; i < r.length; i++) {
    const a = r[i];
    const b = r[(i + 1) % r.length];
    s += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return r.length < 2 ? 0 : s;
};

export interface Bbox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const bboxOf = (rings: Iterable<Ring>): Bbox => {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const r of rings) {
    for (const p of r) {
      if (p[0] < b.minX) b.minX = p[0];
      if (p[1] < b.minY) b.minY = p[1];
      if (p[0] > b.maxX) b.maxX = p[0];
      if (p[1] > b.maxY) b.maxY = p[1];
    }
  }
  return b;
};

export const bboxEmpty = (b: Bbox): boolean => !(b.minX <= b.maxX && b.minY <= b.maxY);

export const bboxOverlap = (a: Bbox, b: Bbox, pad = 0): boolean =>
  a.minX <= b.maxX + pad && b.minX <= a.maxX + pad && a.minY <= b.maxY + pad && b.minY <= a.maxY + pad;

/** Largest absolute coordinate (absolute frame: what the adapter's arithmetic sees). */
export const maxAbsOf = (rings: Iterable<Ring>): number => {
  let m = 0;
  for (const r of rings) for (const p of r) m = Math.max(m, Math.abs(p[0]), Math.abs(p[1]));
  return m;
};
