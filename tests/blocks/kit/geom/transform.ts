/**
 * Metamorphic transforms (design section 5.3): each real or robust fixture
 * can get transformed copies, checked as out(T(x)) ~ T(out(x)) under scaled
 * tolerance. Geometric transforms map points; the combinatorial ones
 * (ring start shift, ring reversal, piece shuffle, operand swap) change the
 * encoding of the same region.
 */
import type { Vec2 } from '@core/geometry/vec2';
import type { MultiPoly, Ring } from '@core/geometry/polyTypes';
import { mulberry32 } from '../prng';

export type Transform2D =
  | { kind: 'translate'; dx: number; dy: number }
  | { kind: 'rotate90'; k: 1 | 2 | 3 } // exact: (x, y) -> (-y, x), k times
  | { kind: 'mirror-x' } // (x, y) -> (-x, y); orientation flips
  | { kind: 'scale'; s: number }
  | { kind: 'ring-shift'; by: number } // cyclic start shift of every ring
  | { kind: 'ring-reverse' }
  | { kind: 'shuffle-pieces'; seed: number }
  | { kind: 'swap-operands' }; // A op B -> B op A; only commuting ops are compared

export const isGeometric = (t: Transform2D): boolean =>
  t.kind === 'translate' || t.kind === 'rotate90' || t.kind === 'mirror-x' || t.kind === 'scale';

/** Length scale factor of a transform (tolerance scaling). */
export const lengthScale = (t: Transform2D): number => (t.kind === 'scale' ? Math.abs(t.s) : 1);

export const mapPoint = (t: Transform2D, p: Vec2): Vec2 => {
  switch (t.kind) {
    case 'translate':
      return [p[0] + t.dx, p[1] + t.dy];
    case 'rotate90': {
      let q: Vec2 = [p[0], p[1]];
      for (let i = 0; i < t.k; i++) q = [-q[1], q[0]];
      return q;
    }
    case 'mirror-x':
      return [-p[0], p[1]];
    case 'scale':
      return [p[0] * t.s, p[1] * t.s];
    default:
      return [p[0], p[1]];
  }
};

const shiftRing = (r: Ring, by: number): Ring => {
  if (r.length === 0) return [];
  const k = ((by % r.length) + r.length) % r.length;
  return [...r.slice(k), ...r.slice(0, k)].map((p) => [p[0], p[1]] as Vec2);
};

/** Apply a transform to one MultiPoly (operand swap is applied by the caller, on the pair). */
export const transformMulti = (t: Transform2D, m: MultiPoly): MultiPoly => {
  if (isGeometric(t)) return m.map((p) => ({ outer: p.outer.map((q) => mapPoint(t, q)), holes: p.holes.map((h) => h.map((q) => mapPoint(t, q))) }));
  if (t.kind === 'ring-shift') return m.map((p) => ({ outer: shiftRing(p.outer, t.by), holes: p.holes.map((h) => shiftRing(h, t.by)) }));
  if (t.kind === 'ring-reverse') return m.map((p) => ({ outer: [...p.outer].reverse(), holes: p.holes.map((h) => [...h].reverse()) }));
  if (t.kind === 'shuffle-pieces') {
    const rnd = mulberry32(t.seed);
    const out = m.map((p) => ({ outer: p.outer.map((q) => [q[0], q[1]] as Vec2), holes: p.holes.map((h) => h.map((q) => [q[0], q[1]] as Vec2)) }));
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  return m.map((p) => ({ outer: p.outer.map((q) => [q[0], q[1]] as Vec2), holes: p.holes.map((h) => h.map((q) => [q[0], q[1]] as Vec2)) }));
};

export const describeTransform = (t: Transform2D): string => {
  switch (t.kind) {
    case 'translate':
      return `translate(${t.dx},${t.dy})`;
    case 'rotate90':
      return `rot${90 * t.k}`;
    case 'scale':
      return `scale${t.s}`;
    case 'ring-shift':
      return `shift${t.by}`;
    case 'shuffle-pieces':
      return `shuffle${t.seed}`;
    default:
      return t.kind;
  }
};
