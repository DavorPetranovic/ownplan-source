/**
 * Path geometry for vector PDF underlays (`pdfVector.ts`): pdf.js path buffers
 * through a transform as point chains, curves flattened at a tolerance, dash
 * patterns, and the affine helpers the walk shares.
 */
import type { Vec2 } from './dxf/prepareDxf';

/** pdf.js 6 path-buffer codes inside a constructPath op (`DrawOPS`). */
export const PDF_DRAW = { moveTo: 0, lineTo: 1, curveTo: 2, quadraticCurveTo: 3, closePath: 4 } as const;

/** Most segments one curve flattens into (holds the A1 tolerance on a quarter circle up to about 1 m radius). */
const MAX_CURVE_SEGMENTS = 256;
/** Most dashes one path is cut into before it is drawn solid instead. */
const MAX_DASHES = 4000;
/** 2D affine [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f (pdf.js order). */
export type Affine = [number, number, number, number, number, number];
/** m ∘ n: apply n first, then m. */
export const compose = (m: Affine, n: ArrayLike<number>): Affine => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
export const isAffine = (v: unknown): v is ArrayLike<number> =>
  !!v && typeof (v as ArrayLike<number>).length === 'number' && (v as ArrayLike<number>).length >= 6;

/**
 * Curve tolerance in paper mm for a page: about 1/50 000 of its diagonal,
 * between 0.01 mm (A4) and 0.05 mm (A0 and larger).
 */
export const curveTolerance = (widthMm: number, heightMm: number): number =>
  Math.min(0.05, Math.max(0.01, Math.hypot(widthMm, heightMm) * 2e-5));

/** A cubic Bézier flattened (from p0, excluded) into `out`, at tolerance `tol`. */
const flattenCubic = (out: Vec2[], p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, tol: number): void => {
  // Wang's bound for a cubic: n = sqrt(3/4 · M / tol), M = max second difference.
  const ddx = Math.max(Math.abs(p0[0] - 2 * p1[0] + p2[0]), Math.abs(p1[0] - 2 * p2[0] + p3[0]));
  const ddy = Math.max(Math.abs(p0[1] - 2 * p1[1] + p2[1]), Math.abs(p1[1] - 2 * p2[1] + p3[1]));
  const n = Math.min(MAX_CURVE_SEGMENTS, Math.max(1, Math.ceil(Math.sqrt((0.75 * Math.hypot(ddx, ddy)) / tol))));
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const c = 3 * u * t * t;
    const d = t * t * t;
    out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
  }
};

/** A pdf.js path buffer through a transform, as point chains (one per subpath). */
export const pathChains = (buf: ArrayLike<number>, m: Affine, tol: number): Vec2[][] => {
  const chains: Vec2[][] = [];
  let cur: Vec2[] | null = null;
  const at = (x: number, y: number): Vec2 => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const last = (): Vec2 => (cur && cur.length ? cur[cur.length - 1] : [m[4], m[5]]);
  for (let i = 0; i < buf.length; ) {
    switch (buf[i++]) {
      case PDF_DRAW.moveTo:
        cur = [at(buf[i], buf[i + 1])];
        chains.push(cur);
        i += 2;
        break;
      case PDF_DRAW.lineTo:
        if (!cur) chains.push((cur = [last()]));
        cur.push(at(buf[i], buf[i + 1]));
        i += 2;
        break;
      case PDF_DRAW.curveTo: {
        if (!cur) chains.push((cur = [last()]));
        flattenCubic(cur, last(), at(buf[i], buf[i + 1]), at(buf[i + 2], buf[i + 3]), at(buf[i + 4], buf[i + 5]), tol);
        i += 6;
        break;
      }
      case PDF_DRAW.quadraticCurveTo: {
        if (!cur) chains.push((cur = [last()]));
        const p0 = last();
        const q = at(buf[i], buf[i + 1]);
        const p3 = at(buf[i + 2], buf[i + 3]);
        // Degree elevation: the quadratic as a cubic.
        const p1: Vec2 = [p0[0] + (2 / 3) * (q[0] - p0[0]), p0[1] + (2 / 3) * (q[1] - p0[1])];
        const p2: Vec2 = [p3[0] + (2 / 3) * (q[0] - p3[0]), p3[1] + (2 / 3) * (q[1] - p3[1])];
        flattenCubic(cur, p0, p1, p2, p3, tol);
        i += 4;
        break;
      }
      case PDF_DRAW.closePath:
        if (cur && cur.length > 1) {
          const f: Vec2 = cur[0];
          const l: Vec2 = cur[cur.length - 1];
          if (f[0] !== l[0] || f[1] !== l[1]) cur.push([f[0], f[1]]);
          // A path drawing on after a close starts again at the subpath's start.
          cur = [[f[0], f[1]]];
          chains.push(cur);
        }
        break;
      default:
        return chains.filter((c) => c.length > 1); // unknown code: the rest cannot be read
    }
  }
  return chains.filter((c) => c.length > 1);
};

/** A chain cut into dashes (`dash` in output units, alternating on / off). */
export const dashChain = (pts: Vec2[], dash: number[], phase: number): Vec2[][] | null => {
  const period = dash.reduce((a, b) => a + b, 0);
  if (!(period > 0) || dash.some((d) => !(d >= 0))) return null;
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if ((length / period) * dash.length > MAX_DASHES) return null; // too fine to be worth cutting: solid
  const out: Vec2[][] = [];
  // Where in the pattern the path starts.
  let k = 0;
  let left = dash[0];
  let p = ((phase % period) + period) % period;
  while (p > 0) {
    if (p >= left) {
      p -= left;
      k = (k + 1) % dash.length;
      left = dash[k];
    } else {
      left -= p;
      p = 0;
    }
  }
  let on = k % 2 === 0;
  let run: Vec2[] | null = on ? [pts[0]] : null;
  for (let i = 1; i < pts.length; i++) {
    let a = pts[i - 1];
    const b = pts[i];
    let seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (seg > left) {
      const t = left / seg;
      const q: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (on && run) {
        run.push(q);
        if (run.length > 1) out.push(run);
        run = null;
      } else run = [q];
      on = !on;
      seg -= left;
      a = q;
      k = (k + 1) % dash.length;
      left = dash[k];
    }
    left -= seg;
    if (on && run) run.push(b);
  }
  if (on && run && run.length > 1) out.push(run);
  return out;
};

/**
 * The area the unit square covers through a transform (a picture's footprint),
 * clipped to the page rectangle when one is given: the parallelogram's area
 * times the share of its bounding box inside the page.
 */
export const unitSquareArea = (m: Affine, page?: { width: number; height: number }): number => {
  const area = Math.abs(m[0] * m[3] - m[1] * m[2]);
  if (!page || !(area > 0)) return area;
  const xs = [m[4], m[0] + m[4], m[2] + m[4], m[0] + m[2] + m[4]];
  const ys = [m[5], m[1] + m[5], m[3] + m[5], m[1] + m[3] + m[5]];
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const box = (x1 - x0) * (y1 - y0);
  if (!(box > 0)) return 0;
  const inside = Math.max(0, Math.min(x1, page.width) - Math.max(x0, 0)) * Math.max(0, Math.min(y1, page.height) - Math.max(y0, 0));
  return area * (inside / box);
};

/** The uniform scale a transform applies to lengths (dash lengths), from its determinant. */
export const lengthScale = (m: Affine): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
