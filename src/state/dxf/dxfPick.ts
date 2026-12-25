/**
 * Spatial queries over a parsed DXF underlay, for snapping (draw/measure) and
 * hover-picking. Pure and three/React-free so it can be unit-tested.
 *
 * The renderer draws all line work merged per layer, with no pick data, so this
 * module rebuilds a lightweight segment index to answer "what DXF geometry is
 * near the cursor?" fast — the survey underlay is ~77k chains / ~200k segments,
 * far too many to scan per pointer move.
 *
 * The index is built in the DXF's own (local) coordinates and cached by the
 * `PreparedDxf` identity, so it is unaffected by reference placement edits.
 * Queries convert the world cursor → local by inverting the placement
 * (`{x, y, scale, rotation°}`); results come back in world coordinates.
 */

import { DEFAULT_PLACEMENT, pointInPolygon, pointInRegion, type Reference, type ReferenceClip, type ReferencePlacement, type SnapEdge } from '@core/index';
import { type PreparedDxf, type Vec2 } from './prepareDxf';

const DEG2RAD = Math.PI / 180;
const GRID_DIVISIONS = 128; // target cells across the drawing's diagonal
const MAX_CELL_HALF_SPAN = 64; // cap cells scanned per axis (bounds zoomed-out cost)
const KEY_STRIDE = 100_000; // cell key = cx * STRIDE + cy (cy magnitude stays well under this)

export type DxfSnapKind = 'end' | 'mid' | 'line';
export interface DxfSnap {
  world: Vec2;
  kind: DxfSnapKind;
}
export interface DxfHover {
  index: number; // index into prepared.polylines
  layer: string;
  dist: number; // world-space distance from the cursor (for ranking vs model picks)
}

interface DxfIndex {
  cell: number;
  minX: number;
  minY: number;
  /** Segment endpoints + owning polyline index (parallel arrays). */
  sx: Float64Array;
  sy: Float64Array;
  ex: Float64Array;
  ey: Float64Array;
  poly: Int32Array;
  /** Cell id → segment ids overlapping that cell. */
  buckets: Map<number, number[]>;
}

const cache = new WeakMap<PreparedDxf, DxfIndex>();

const cellKey = (cx: number, cy: number): number => cx * KEY_STRIDE + cy;

/** Local → world through a reference placement (translate · rotate° · scale). */
export const localToWorld = (p: ReferencePlacement, pt: Vec2): Vec2 => {
  const r = p.rotation * DEG2RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const k = p.scale;
  return [p.x + k * (c * pt[0] - s * pt[1]), p.y + k * (s * pt[0] + c * pt[1])];
};

/** World → local: the inverse of `localToWorld`. */
export const worldToLocal = (p: ReferencePlacement, pt: Vec2): Vec2 => {
  const r = p.rotation * DEG2RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const k = p.scale || 1;
  const dx = (pt[0] - p.x) / k;
  const dy = (pt[1] - p.y) / k;
  return [c * dx + s * dy, -s * dx + c * dy];
};

/**
 * True when a world point lies on an image underlay's visible picture: inside
 * its crop outline and outside its holes, else inside the whole picture.
 */
export const imageUnderlayAt = (ref: Pick<Reference, 'image' | 'placement' | 'clip'>, worldPt: Vec2): boolean =>
  !!ref.image && underlaySheetAt(ref, ref.image.width, ref.image.height, worldPt);

/**
 * True when a world point lies on an underlay sheet of local size w x h (a
 * picture in pixels, a PDF page in paper mm): inside its crop outline and
 * outside its holes, else inside the whole sheet.
 */
export const underlaySheetAt = (ref: Pick<Reference, 'placement' | 'clip'>, w: number, h: number, worldPt: Vec2): boolean => {
  const q = worldToLocal(ref.placement ?? DEFAULT_PLACEMENT, worldPt);
  const clip = ref.clip;
  if (clip && clip.outer.length >= 3)
    return pointInPolygon(q, clip.outer) && !clip.holes.some((h) => h.length >= 3 && pointInPolygon(q, h));
  return q[0] >= 0 && q[1] >= 0 && q[0] <= w && q[1] <= h;
};

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Nearest point on segment a→b to p (clamped to the segment). */
const projectToSegment = (p: Vec2, a: Vec2, b: Vec2): Vec2 => {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const denom = abx * abx + aby * aby;
  if (denom === 0) return a;
  let t = ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / denom;
  t = Math.max(0, Math.min(1, t));
  return [a[0] + abx * t, a[1] + aby * t];
};

const buildIndex = (prepared: PreparedDxf): DxfIndex => {
  const polylines = prepared.polylines;
  let segCount = 0;
  for (const pl of polylines) if (pl.length >= 2) segCount += pl.length - 1;

  const sx = new Float64Array(segCount);
  const sy = new Float64Array(segCount);
  const ex = new Float64Array(segCount);
  const ey = new Float64Array(segCount);
  const poly = new Int32Array(segCount);

  // Cell size from the drawing extent; a near-empty drawing falls back to 1 unit.
  const b = prepared.bounds;
  const diag = b ? Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1]) : 0;
  const cell = diag > 1e-9 ? diag / GRID_DIVISIONS : 1;
  const minX = b ? b.min[0] : 0;
  const minY = b ? b.min[1] : 0;

  const buckets = new Map<number, number[]>();
  const insert = (id: number, ax: number, ay: number, bx: number, by: number) => {
    const cx0 = Math.floor((Math.min(ax, bx) - minX) / cell);
    const cx1 = Math.floor((Math.max(ax, bx) - minX) / cell);
    const cy0 = Math.floor((Math.min(ay, by) - minY) / cell);
    const cy1 = Math.floor((Math.max(ay, by) - minY) / cell);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cy = cy0; cy <= cy1; cy++) {
        const key = cellKey(cx, cy);
        const arr = buckets.get(key);
        if (arr) arr.push(id);
        else buckets.set(key, [id]);
      }
    }
  };

  let k = 0;
  for (let pi = 0; pi < polylines.length; pi++) {
    const pl = polylines[pi];
    for (let i = 0; i + 1 < pl.length; i++) {
      const a = pl[i];
      const c = pl[i + 1];
      sx[k] = a[0];
      sy[k] = a[1];
      ex[k] = c[0];
      ey[k] = c[1];
      poly[k] = pi;
      insert(k, a[0], a[1], c[0], c[1]);
      k++;
    }
  }

  return { cell, minX, minY, sx, sy, ex, ey, poly, buckets };
};

const getIndex = (prepared: PreparedDxf): DxfIndex => {
  let idx = cache.get(prepared);
  if (!idx) {
    idx = buildIndex(prepared);
    cache.set(prepared, idx);
  }
  return idx;
};

/** Candidate segment ids whose cells overlap the query disc (local space). */
const gather = (idx: DxfIndex, localPt: Vec2, localR: number): number[] => {
  const { cell, minX, minY, buckets } = idx;
  const ccx = Math.floor((localPt[0] - minX) / cell);
  const ccy = Math.floor((localPt[1] - minY) / cell);
  const span = Math.min(MAX_CELL_HALF_SPAN, Math.ceil(localR / cell) + 1);
  const ids: number[] = [];
  const seen = new Set<number>();
  for (let cx = ccx - span; cx <= ccx + span; cx++) {
    for (let cy = ccy - span; cy <= ccy + span; cy++) {
      const arr = buckets.get(cellKey(cx, cy));
      if (!arr) continue;
      for (const id of arr) {
        if (seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
};

const layerOf = (prepared: PreparedDxf, polyIndex: number): string =>
  prepared.polylineMeta[polyIndex]?.layer ?? '0';

/**
 * Best snap point for `worldPt` within `worldRadius`: nearest endpoint, else
 * nearest segment midpoint, else nearest point along a line. Returns the snap in
 * world coordinates, or null when no visible DXF geometry is in range.
 */
export const dxfSnapAt = (
  prepared: PreparedDxf,
  placement: ReferencePlacement,
  worldPt: Vec2,
  worldRadius: number,
  hiddenLayers: Set<string>,
): DxfSnap | null => {
  if (worldRadius <= 0 || prepared.polylines.length === 0) return null;
  const idx = getIndex(prepared);
  const k = Math.abs(placement.scale) || 1;
  const localPt = worldToLocal(placement, worldPt);
  const localR = worldRadius / k;
  const ids = gather(idx, localPt, localR);

  let bestEnd: { d: number; pt: Vec2 } | null = null;
  let bestMid: { d: number; pt: Vec2 } | null = null;
  let bestLine: { d: number; pt: Vec2 } | null = null;
  const better = (cur: { d: number; pt: Vec2 } | null, d: number, pt: Vec2) =>
    d <= localR && (!cur || d < cur.d) ? { d, pt } : cur;

  for (const id of ids) {
    if (hiddenLayers.has(layerOf(prepared, idx.poly[id]))) continue;
    const a: Vec2 = [idx.sx[id], idx.sy[id]];
    const b: Vec2 = [idx.ex[id], idx.ey[id]];
    bestEnd = better(bestEnd, dist(localPt, a), a);
    bestEnd = better(bestEnd, dist(localPt, b), b);
    const m: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    bestMid = better(bestMid, dist(localPt, m), m);
    const proj = projectToSegment(localPt, a, b);
    bestLine = better(bestLine, dist(localPt, proj), proj);
  }

  const chosen = bestEnd ?? bestMid ?? bestLine;
  if (!chosen) return null;
  const kind: DxfSnapKind = chosen === bestEnd ? 'end' : chosen === bestMid ? 'mid' : 'line';
  return { world: localToWorld(placement, chosen.pt), kind };
};

/**
 * DXF segments near `worldPt` (within `worldRadius`), as world-space snap
 * candidates — fed to the Move/draw snap so the cursor can land on, extend, or
 * align to underlay geometry around the mouse. Spatially indexed, so only nearby
 * segments are returned (never the whole ~200k-segment drawing). Hidden layers are
 * dropped. Returns `SnapEdge[]` in world coordinates.
 */
export const dxfSnapCandidates = (
  prepared: PreparedDxf,
  placement: ReferencePlacement,
  worldPt: Vec2,
  worldRadius: number,
  hiddenLayers: Set<string>,
): SnapEdge[] => {
  if (worldRadius <= 0 || prepared.polylines.length === 0) return [];
  const idx = getIndex(prepared);
  const k = Math.abs(placement.scale) || 1;
  const localPt = worldToLocal(placement, worldPt);
  const localR = worldRadius / k;
  const out: SnapEdge[] = [];
  for (const id of gather(idx, localPt, localR)) {
    if (hiddenLayers.has(layerOf(prepared, idx.poly[id]))) continue;
    out.push({
      start: localToWorld(placement, [idx.sx[id], idx.sy[id]]),
      end: localToWorld(placement, [idx.ex[id], idx.ey[id]]),
    });
  }
  return out;
};

/**
 * The DXF polyline nearest `worldPt` within `worldRadius` (by on-line distance),
 * with its layer and world-space distance, or null when nothing visible is near.
 * With a crop (`clip`, local frame) a line counts only where it shows: the
 * nearest point on it must lie inside the crop.
 */
export const dxfHoverAt = (
  prepared: PreparedDxf,
  placement: ReferencePlacement,
  worldPt: Vec2,
  worldRadius: number,
  hiddenLayers: Set<string>,
  clip?: ReferenceClip,
): DxfHover | null => {
  if (worldRadius <= 0 || prepared.polylines.length === 0) return null;
  const idx = getIndex(prepared);
  const k = Math.abs(placement.scale) || 1;
  const localPt = worldToLocal(placement, worldPt);
  const localR = worldRadius / k;
  const ids = gather(idx, localPt, localR);

  let best: { d: number; poly: number } | null = null;
  for (const id of ids) {
    const polyIndex = idx.poly[id];
    if (hiddenLayers.has(layerOf(prepared, polyIndex))) continue;
    const proj = projectToSegment(localPt, [idx.sx[id], idx.sy[id]], [idx.ex[id], idx.ey[id]]);
    const d = dist(localPt, proj);
    if (d <= localR && (!best || d < best.d) && (!clip || clip.outer.length < 3 || pointInRegion(proj, clip)))
      best = { d, poly: polyIndex };
  }
  if (!best) return null;
  return { index: best.poly, layer: layerOf(prepared, best.poly), dist: best.d * k };
};
