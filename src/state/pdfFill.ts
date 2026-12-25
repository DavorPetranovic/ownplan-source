/**
 * A PDF fill as polygons the renderer and the paper writers can fill: each an
 * outer ring with its holes, no two overlapping (so an even-odd reader, paper
 * or a page cut, paints what the fill paints). The rings of one fill (a glyph
 * run, a wall with openings, a region a clip cut) are sorted out under the
 * fill's own rule, nonzero or even-odd, by the winding just either side of
 * each ring: a ring with paint on its inside is an outer, one with paint on
 * its outside is a hole of the smallest outer around it, and one with paint
 * (or none) on both sides all along bounds nothing and goes. Outers that
 * overlap (a nonzero plus sign, a quad as two triangles) are unioned. A grid
 * over the rings' boxes keeps a run of thousands of glyphs near linear.
 */
import { polyBool } from '@core/blocks/polygon-boolean-2d';
import type { Vec2 } from './dxf/prepareDxf';

/** One filled polygon: an outer ring and its holes, open rings (the last point is not repeated). */
export interface FillPoly {
  outer: Vec2[];
  holes: Vec2[][];
}

/** A safety cap: above this many rings a fill is taken ring by ring, each its own polygon (no holes). */
const MAX_RINGS = 200000;
/** Most polygons one union of overlapping outers takes; a bigger group is kept as it is. */
const MAX_UNION = 400;
/** Most edges of a ring tried (longest first) when sorting out which side it paints. */
const MAX_EDGES_TRIED = 8;
/** Where along an edge the sides are sampled, in order. */
const SAMPLE_AT = [0.5, 0.25, 0.75];

type Box = [number, number, number, number];

const open = (r: Vec2[]): Vec2[] => {
  const n = r.length;
  return n > 1 && r[0][0] === r[n - 1][0] && r[0][1] === r[n - 1][1] ? r.slice(0, -1) : r;
};

const area2 = (r: Vec2[]): number => {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return s;
};

const boxOf = (r: Vec2[]): Box => {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of r) {
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  return b;
};

const inBox = (p: Vec2, b: Box): boolean => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];

/** Winding number of an open ring around p (counter-clockwise counts +1). */
const winding = (r: Vec2[], p: Vec2): number => {
  let w = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[j];
    const b = r[i];
    if (a[1] <= p[1]) {
      if (b[1] > p[1] && (b[0] - a[0]) * (p[1] - a[1]) - (p[0] - a[0]) * (b[1] - a[1]) > 0) w++;
    } else if (b[1] <= p[1] && (b[0] - a[0]) * (p[1] - a[1]) - (p[0] - a[0]) * (b[1] - a[1]) < 0) w--;
  }
  return w;
};

/** A uniform grid over the rings' boxes (about sqrt(n) cells a side): each cell lists the rings whose box touches it. */
const ringGrid = (boxes: Box[]) => {
  const all: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    all[0] = Math.min(all[0], b[0]);
    all[1] = Math.min(all[1], b[1]);
    all[2] = Math.max(all[2], b[2]);
    all[3] = Math.max(all[3], b[3]);
  }
  const side = Math.max(1, Math.min(1024, Math.ceil(Math.sqrt(boxes.length))));
  const cw = (all[2] - all[0]) / side || 1;
  const ch = (all[3] - all[1]) / side || 1;
  const col = (x: number) => Math.max(0, Math.min(side - 1, Math.floor((x - all[0]) / cw)));
  const row = (y: number) => Math.max(0, Math.min(side - 1, Math.floor((y - all[1]) / ch)));
  const cells: number[][] = Array.from({ length: side * side }, () => []);
  boxes.forEach((b, k) => {
    const c1 = col(b[2]);
    const r1 = row(b[3]);
    for (let r = row(b[1]); r <= r1; r++) for (let c = col(b[0]); c <= c1; c++) cells[r * side + c].push(k);
  });
  /** The rings whose box may hold p (none outside the grid). */
  return (p: Vec2): readonly number[] => (inBox(p, all) ? cells[row(p[1]) * side + col(p[0])] : []);
};

/** Indices grouped by overlapping boxes (sort and sweep on x, union-find). */
const overlapGroups = (ids: number[], boxes: Box[]): number[][] => {
  const parent = new Map<number, number>(ids.map((i) => [i, i]));
  const find = (i: number): number => {
    let r = i;
    while (parent.get(r) !== r) r = parent.get(r)!;
    while (parent.get(i) !== r) {
      const n = parent.get(i)!;
      parent.set(i, r);
      i = n;
    }
    return r;
  };
  const sorted = [...ids].sort((a, b) => boxes[a][0] - boxes[b][0]);
  let active: number[] = [];
  for (const i of sorted) {
    const b = boxes[i];
    active = active.filter((j) => boxes[j][2] >= b[0]);
    for (const j of active) {
      const o = boxes[j];
      if (o[1] <= b[3] && b[1] <= o[3]) parent.set(find(i), find(j));
    }
    active.push(i);
  }
  const groups = new Map<number, number[]>();
  for (const i of ids) {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(i);
    else groups.set(r, [i]);
  }
  return [...groups.values()];
};

/** Polygons that may overlap, as polygons that do not: each group of overlapping boxes unioned (kept as is if that fails or is too big). */
const unionOverlaps = (polys: FillPoly[]): FillPoly[] => {
  if (polys.length < 2) return polys;
  const boxes = polys.map((p) => boxOf(p.outer));
  const out: FillPoly[] = [];
  for (const g of overlapGroups(
    polys.map((_, i) => i),
    boxes,
  )) {
    if (g.length < 2 || g.length > MAX_UNION) {
      for (const i of g) out.push(polys[i]);
      continue;
    }
    const r = polyBool(
      'union',
      [polys[g[0]]],
      g.slice(1).map((i) => polys[i]),
    );
    if (r.ok) for (const p of r.value) out.push({ outer: p.outer as Vec2[], holes: p.holes as Vec2[][] });
    else for (const i of g) out.push(polys[i]);
  }
  return out;
};

/**
 * The polygons a fill paints: its closed rings under nonzero or even-odd.
 * Rings too small or flat to bound anything go.
 */
export const fillPolys = (rings: Vec2[][], evenOdd: boolean): FillPoly[] => {
  const rs = rings.map(open).filter((r) => r.length >= 3 && area2(r) !== 0);
  if (!rs.length) return [];
  if (rs.length === 1) return [{ outer: rs[0], holes: [] }];
  if (rs.length > MAX_RINGS) return rs.map((outer) => ({ outer, holes: [] }));
  const boxes = rs.map(boxOf);
  const areas = rs.map(area2);
  const near = ringGrid(boxes);
  const filled = (w: number) => (evenOdd ? (w & 1) !== 0 : w !== 0);
  const windingAt = (p: Vec2): number => {
    let w = 0;
    for (const k of near(p)) if (inBox(p, boxes[k])) w += winding(rs[k], p);
    return w;
  };
  const outers: number[] = [];
  const holes: number[] = [];
  const isOuter = new Uint8Array(rs.length);
  rs.forEach((r, i) => {
    // The longest edges first, sampled just either side at a few points along each,
    // until one sample has paint on one side only (a shared edge has paint on both).
    const n = r.length;
    const order = Array.from({ length: n }, (_, k) => k);
    const lens = order.map((k) => Math.hypot(r[(k + 1) % n][0] - r[k][0], r[(k + 1) % n][1] - r[k][1]));
    order.sort((a, b) => lens[b] - lens[a]);
    for (let e = 0; e < Math.min(n, MAX_EDGES_TRIED); e++) {
      const k = order[e];
      const len = lens[k];
      if (!(len > 0)) break;
      const a = r[k];
      const b = r[(k + 1) % n];
      const eps = Math.max(len * 1e-4, 1e-9);
      const nx = (-(b[1] - a[1]) / len) * eps;
      const ny = ((b[0] - a[0]) / len) * eps;
      for (const t of SAMPLE_AT) {
        const mx = a[0] + (b[0] - a[0]) * t;
        const my = a[1] + (b[1] - a[1]) * t;
        const left = filled(windingAt([mx + nx, my + ny]));
        const right = filled(windingAt([mx - nx, my - ny]));
        if (left === right) continue;
        // A counter-clockwise ring has its inside on the left.
        const insidePainted = areas[i] > 0 ? left : right;
        if (insidePainted) {
          outers.push(i);
          isOuter[i] = 1;
        } else holes.push(i);
        return;
      }
    }
  });
  const polys = new Map<number, FillPoly>();
  for (const i of outers) polys.set(i, { outer: rs[i], holes: [] });
  for (const h of holes) {
    const p = rs[h][0];
    let home = -1;
    for (const o of near(p)) {
      if (!isOuter[o] || o === h || !inBox(p, boxes[o])) continue;
      if (winding(rs[o], p) === 0) continue;
      if (home < 0 || Math.abs(areas[o]) < Math.abs(areas[home])) home = o;
    }
    if (home >= 0) polys.get(home)!.holes.push(rs[h]);
  }
  return unionOverlaps(outers.map((i) => polys.get(i)!));
};

/** The polygons' rings as one closed even-odd ring list (outer rings and holes), for a clip boolean or paper. */
export const polyRings = (polys: FillPoly[]): Vec2[][] =>
  polys.flatMap((p) => [p.outer, ...p.holes]).map((r) => [...r, r[0]]);
