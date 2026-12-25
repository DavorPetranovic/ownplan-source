/**
 * Section profile geometry (v82): a profile record in, closed rings out.
 *
 * Profile frame (the IFC convention): x across (width b), y up (depth d), origin
 * at the centre of the bounding box for every parametric shape. A `custom`
 * profile's rings are used as stored. Outer ring CCW, holes CW on output.
 *
 * Fillets (root radius r1, hollow-section corner radii) are arcs split at a
 * 0.25 mm chord tolerance: the global 1 mm arc tolerance draws a 9 mm root
 * radius with about two segments, which reads as a chamfer at member scale.
 */
import type { Vec2 } from '../geometry/vec2';
import type { CardinalPoint, SectionDims, SectionProfile, SectionShape } from '../types';

/** Closed rings of a profile in its own frame (mm): outer CCW, holes CW. */
export interface SectionRings {
  outer: Vec2[];
  holes: Vec2[][];
}

export interface Bounds2 {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Chord tolerance of fillet arcs (mm). */
export const PROFILE_ARC_TOL_MM = 0.25;

/** Segments for an arc of radius `r` turning `angle` radians at the profile tolerance (1..16). */
const arcSegments = (r: number, angle: number): number => {
  if (!(r > PROFILE_ARC_TOL_MM)) return 1;
  const step = 2 * Math.acos(1 - PROFILE_ARC_TOL_MM / r);
  return Math.max(1, Math.min(16, Math.ceil(Math.abs(angle) / step)));
};

const signedArea = (pts: readonly Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

const wound = (pts: Vec2[], ccw: boolean): Vec2[] => ((signedArea(pts) > 0) === ccw ? pts : [...pts].reverse());

/**
 * A polygon with some corners rounded. `corners[i]` is the polygon corner and
 * `radii[i]` its fillet radius (0 = sharp). Each rounded corner is replaced by
 * an arc tangent to both neighbouring edges; the radius is clamped so the arc
 * never runs past the middle of either edge.
 */
export const filletPolygon = (corners: readonly Vec2[], radii: readonly number[]): Vec2[] => {
  const n = corners.length;
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const p = corners[i];
    const r0 = radii[i] ?? 0;
    if (!(r0 > 0)) {
      out.push([p[0], p[1]]);
      continue;
    }
    const a = corners[(i + n - 1) % n];
    const b = corners[(i + 1) % n];
    const la = Math.hypot(a[0] - p[0], a[1] - p[1]);
    const lb = Math.hypot(b[0] - p[0], b[1] - p[1]);
    if (la < 1e-9 || lb < 1e-9) {
      out.push([p[0], p[1]]);
      continue;
    }
    const ua: Vec2 = [(a[0] - p[0]) / la, (a[1] - p[1]) / la];
    const ub: Vec2 = [(b[0] - p[0]) / lb, (b[1] - p[1]) / lb];
    const cos = Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1]));
    const theta = Math.acos(cos); // interior angle at the corner
    if (theta < 1e-6 || Math.PI - theta < 1e-6) {
      out.push([p[0], p[1]]);
      continue;
    }
    // Tangent distance from the corner, clamped to half of each edge.
    const tanHalf = Math.tan(theta / 2);
    const r = Math.min(r0, (Math.min(la, lb) / 2) * tanHalf);
    const dist = r / tanHalf;
    const t0: Vec2 = [p[0] + ua[0] * dist, p[1] + ua[1] * dist];
    const t1: Vec2 = [p[0] + ub[0] * dist, p[1] + ub[1] * dist];
    const bis: Vec2 = [ua[0] + ub[0], ua[1] + ub[1]];
    const bl = Math.hypot(bis[0], bis[1]);
    const cd = r / Math.sin(theta / 2);
    const c: Vec2 = [p[0] + (bis[0] / bl) * cd, p[1] + (bis[1] / bl) * cd];
    const s0 = Math.atan2(t0[1] - c[1], t0[0] - c[0]);
    const s1 = Math.atan2(t1[1] - c[1], t1[0] - c[0]);
    // The short way round (the arc turns through PI - theta).
    let sweep = s1 - s0;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    const k = arcSegments(r, sweep);
    for (let j = 0; j <= k; j++) {
      const ang = s0 + (sweep * j) / k;
      out.push([c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)]);
    }
  }
  return out;
};

const circle = (r: number): Vec2[] => {
  // A multiple of 4 so the quadrant points (and the bounding box) are exact.
  const step = 2 * Math.acos(Math.max(-1, 1 - PROFILE_ARC_TOL_MM / Math.max(r, PROFILE_ARC_TOL_MM)));
  const n = Math.max(8, Math.min(96, Math.ceil((2 * Math.PI) / step / 4) * 4));
  const pts: Vec2[] = [];
  for (let k = 0; k < n; k++) pts.push([r * Math.cos((2 * Math.PI * k) / n), r * Math.sin((2 * Math.PI * k) / n)]);
  return pts;
};

const roundedRect = (hx: number, hy: number, r: number): Vec2[] =>
  filletPolygon([[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]], [r, r, r, r]);

const pos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const nonNeg = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The dimension keys each parametric shape needs (positive), then the optional ones. */
export const SECTION_SHAPE_DIMS: Record<Exclude<SectionShape, 'custom'>, { required: (keyof SectionDims)[]; optional: (keyof SectionDims)[] }> = {
  rectangle: { required: ['d', 'b'], optional: ['r'] },
  circle: { required: ['d'], optional: [] },
  ishape: { required: ['d', 'b', 'tf', 'tw'], optional: ['r1'] },
  channel: { required: ['d', 'b', 'tf', 'tw'], optional: ['r1'] },
  angle: { required: ['d', 'b', 't'], optional: ['r1'] },
  tee: { required: ['d', 'b', 'tf', 'tw'], optional: ['r1'] },
  rhs: { required: ['d', 'b', 't'], optional: ['ro', 'ri'] },
  chs: { required: ['d', 't'], optional: [] },
};

/** Display names of the shape families (UI). */
export const SECTION_SHAPE_LABELS: Record<SectionShape, string> = {
  rectangle: 'Rectangle',
  circle: 'Round',
  ishape: 'I section',
  channel: 'Channel',
  angle: 'Angle',
  tee: 'Tee',
  rhs: 'Hollow rectangle',
  chs: 'Hollow round',
  custom: 'Custom',
};

/** Display names of the dimension keys (UI). */
export const SECTION_DIM_LABELS: Record<keyof SectionDims, string> = {
  d: 'Depth',
  b: 'Width',
  tf: 'Flange',
  tw: 'Web',
  t: 'Thickness',
  r: 'Corner radius',
  r1: 'Root radius',
  ro: 'Outer radius',
  ri: 'Inner radius',
};

/**
 * Why a parametric profile cannot be drawn, or null when it can. The rules are
 * IFC's WHERE rules (a flange thinner than half the depth, a web narrower than
 * the flange, a wall thinner than half the section).
 */
export const sectionDimsProblem = (shape: SectionShape, dims: SectionDims | undefined): string | null => {
  if (shape === 'custom') return null;
  const spec = SECTION_SHAPE_DIMS[shape];
  if (!spec) return `Unknown shape "${shape}".`;
  const d = dims ?? {};
  for (const k of spec.required) if (!pos(d[k])) return `${SECTION_DIM_LABELS[k]} must be more than 0.`;
  const D = d.d!;
  const B = d.b!;
  switch (shape) {
    case 'ishape':
      if (2 * d.tf! >= D) return 'The flanges are thicker than the depth.';
      if (d.tw! >= B) return 'The web is wider than the flanges.';
      return null;
    case 'channel':
      if (2 * d.tf! >= D) return 'The flanges are thicker than the depth.';
      if (d.tw! >= B) return 'The web is wider than the flanges.';
      return null;
    case 'tee':
      if (d.tf! >= D) return 'The flange is thicker than the depth.';
      if (d.tw! >= B) return 'The web is wider than the flange.';
      return null;
    case 'angle':
      if (d.t! >= D || d.t! >= B) return 'The legs are thinner than their thickness.';
      return null;
    case 'rhs':
      if (2 * d.t! >= Math.min(D, B)) return 'The wall is thicker than half the section.';
      return null;
    case 'chs':
      if (2 * d.t! >= D) return 'The wall is thicker than the radius.';
      return null;
    default:
      return null;
  }
};

/**
 * The rings of a parametric shape in the profile frame. Null when the
 * dimensions cannot be drawn (see {@link sectionDimsProblem}).
 */
export const parametricRings = (shape: SectionShape, dims: SectionDims | undefined): SectionRings | null => {
  if (shape === 'custom' || sectionDimsProblem(shape, dims)) return null;
  const d = dims!;
  const D = d.d!;
  const H = D / 2;
  const B = (d.b ?? D) / 2;
  switch (shape) {
    case 'rectangle': {
      const r = Math.min(nonNeg(d.r), Math.min(B, H));
      return { outer: wound(roundedRect(B, H, r), true), holes: [] };
    }
    case 'circle':
      return { outer: circle(H), holes: [] };
    case 'ishape': {
      const tf = d.tf!;
      const w = d.tw! / 2;
      const r1 = nonNeg(d.r1);
      const corners: Vec2[] = [
        [-B, -H], [B, -H], [B, -H + tf], [w, -H + tf], [w, H - tf], [B, H - tf],
        [B, H], [-B, H], [-B, H - tf], [-w, H - tf], [-w, -H + tf], [-B, -H + tf],
      ];
      const radii = [0, 0, 0, r1, r1, 0, 0, 0, 0, r1, r1, 0];
      return { outer: wound(filletPolygon(corners, radii), true), holes: [] };
    }
    case 'channel': {
      const tf = d.tf!;
      const tw = d.tw!;
      const r1 = nonNeg(d.r1);
      const corners: Vec2[] = [[-B, -H], [B, -H], [B, -H + tf], [-B + tw, -H + tf], [-B + tw, H - tf], [B, H - tf], [B, H], [-B, H]];
      const radii = [0, 0, 0, r1, r1, 0, 0, 0];
      return { outer: wound(filletPolygon(corners, radii), true), holes: [] };
    }
    case 'angle': {
      const t = d.t!;
      const r1 = nonNeg(d.r1);
      const corners: Vec2[] = [[-B, -H], [B, -H], [B, -H + t], [-B + t, -H + t], [-B + t, H], [-B, H]];
      const radii = [0, 0, 0, r1, 0, 0];
      return { outer: wound(filletPolygon(corners, radii), true), holes: [] };
    }
    case 'tee': {
      const tf = d.tf!;
      const w = d.tw! / 2;
      const r1 = nonNeg(d.r1);
      const corners: Vec2[] = [[-w, -H], [w, -H], [w, H - tf], [B, H - tf], [B, H], [-B, H], [-B, H - tf], [-w, H - tf]];
      const radii = [0, 0, r1, 0, 0, 0, 0, r1];
      return { outer: wound(filletPolygon(corners, radii), true), holes: [] };
    }
    case 'rhs': {
      const t = d.t!;
      const ro = Math.min(nonNeg(d.ro), Math.min(B, H));
      // The inner corner is never sharper than the outer one less the wall
      // (concentric at least): a smaller inner radius pokes its corner out
      // through a large outer fillet and the rings cross.
      const ri = Math.min(Math.max(d.ri !== undefined ? nonNeg(d.ri) : 0, ro - t, 0), Math.min(B, H) - t);
      return { outer: wound(roundedRect(B, H, ro), true), holes: [wound(roundedRect(B - t, H - t, ri), false)] };
    }
    case 'chs':
      return { outer: circle(H), holes: [wound(circle(H - d.t!), false)] };
    default:
      return null;
  }
};

const finitePt = (p: unknown): p is Vec2 =>
  Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** A stored ring as clean points, or null when it is no polygon (fewer than 3 points, no area). */
const cleanRing = (ring: unknown): Vec2[] | null => {
  if (!Array.isArray(ring)) return null;
  const pts = ring.filter(finitePt).map((p): Vec2 => [p[0], p[1]]);
  return pts.length >= 3 && Math.abs(signedArea(pts)) > 1e-6 ? pts : null;
};

/** The rings of any profile record (null = nothing drawable). Never throws. */
export const sectionProfileRings = (p: Pick<SectionProfile, 'shape' | 'dims' | 'outer' | 'holes'> | undefined | null): SectionRings | null => {
  if (!p) return null;
  if (p.shape === 'custom') {
    const outer = cleanRing(p.outer);
    if (!outer) return null;
    const holes = (Array.isArray(p.holes) ? p.holes : []).map(cleanRing).filter((h): h is Vec2[] => !!h);
    return { outer: wound(outer, true), holes: holes.map((h) => wound(h, false)) };
  }
  return parametricRings(p.shape, p.dims);
};

export const ringsBounds = (r: SectionRings): Bounds2 => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of r.outer) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
};

/** Area-weighted centroid of the rings (holes subtracted), in the profile frame. */
export const ringsCentroid = (r: SectionRings): Vec2 => {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (const ring of [r.outer, ...r.holes]) {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      const cross = p[0] * q[1] - q[0] * p[1];
      a += cross;
      cx += (p[0] + q[0]) * cross;
      cy += (p[1] + q[1]) * cross;
    }
  }
  if (Math.abs(a) < 1e-9) {
    const b = ringsBounds(r);
    return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  }
  return [cx / (3 * a), cy / (3 * a)];
};

/** Net area of the rings (mm²). Outer CCW, holes CW, so the signed sum is the net area. */
export const ringsArea = (r: SectionRings): number =>
  [r.outer, ...r.holes].reduce((s, ring) => s + signedArea(ring), 0);

/** The point of a cardinal reference on the rings (profile frame). Unknown values read as 5 (centre). */
export const cardinalPointOf = (r: SectionRings, cp: CardinalPoint | number | undefined): Vec2 => {
  if (cp === 10) return ringsCentroid(r);
  const b = ringsBounds(r);
  const k = typeof cp === 'number' && Number.isInteger(cp) && cp >= 1 && cp <= 9 ? cp : 5;
  const col = (k - 1) % 3; // 0 left, 1 centre, 2 right
  const row = Math.floor((k - 1) / 3); // 0 bottom, 1 middle, 2 top
  const x = col === 0 ? b.minX : col === 1 ? (b.minX + b.maxX) / 2 : b.maxX;
  const y = row === 0 ? b.minY : row === 1 ? (b.minY + b.maxY) / 2 : b.maxY;
  return [x, y];
};

/** The cardinal points the UI offers, in a 3 x 3 grid read top row first, then the centroid. */
export const CARDINAL_GRID: readonly CardinalPoint[] = [7, 8, 9, 4, 5, 6, 1, 2, 3];

/**
 * The rings as a member places them: mirrored (x negated) when asked, moved so
 * the cardinal point sits on the origin, then turned by `roll` about it.
 * The result is still outer CCW, holes CW.
 */
export const placedSectionRings = (
  r: SectionRings,
  opts: { anchor?: CardinalPoint | number; roll?: number; mirrored?: boolean },
): SectionRings => {
  const mir = (ring: Vec2[]): Vec2[] => (opts.mirrored ? ring.map(([x, y]): Vec2 => [-x, y]) : ring);
  const m: SectionRings = { outer: wound(mir(r.outer), true), holes: r.holes.map((h) => wound(mir(h), false)) };
  const a = cardinalPointOf(m, opts.anchor);
  const roll = typeof opts.roll === 'number' && Number.isFinite(opts.roll) ? opts.roll : 0;
  const c = Math.cos(roll);
  const s = Math.sin(roll);
  const tx = (ring: Vec2[]): Vec2[] =>
    ring.map(([x, y]): Vec2 => {
      const u = x - a[0];
      const v = y - a[1];
      return [u * c - v * s, u * s + v * c];
    });
  return { outer: tx(m.outer), holes: m.holes.map(tx) };
};

/** A short size label for a parametric profile ("200 x 133", "Ø 101.6 x 3.2"); custom = ''. */
export const sectionSizeLabel = (p: Pick<SectionProfile, 'shape' | 'dims'>): string => {
  const d = p.dims ?? {};
  const f = (v: number | undefined): string => (v === undefined ? '?' : String(Math.round(v * 10) / 10));
  switch (p.shape) {
    case 'circle':
      return `Ø ${f(d.d)}`;
    case 'chs':
      return `Ø ${f(d.d)} x ${f(d.t)}`;
    case 'rhs':
      return `${f(d.d)} x ${f(d.b)} x ${f(d.t)}`;
    case 'angle':
      return `${f(d.d)} x ${f(d.b)} x ${f(d.t)}`;
    case 'custom':
      return '';
    default:
      return `${f(d.d)} x ${f(d.b)}`;
  }
};
