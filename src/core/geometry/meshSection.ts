/**
 * Mesh ∩ vertical-plane sectioning (Sections stage 2). A section
 * plane is vertical (contains world Z), defined by a plan origin, a viewing
 * normal `n` (the direction the viewer looks along) and a horizontal drawing
 * axis `h` (the viewer's right — `rot-90(n)`, so the drawing is right-reading
 * for either viewing side). Section coordinates: `h` (horizontal), `v`
 * (world Z, vertical), `w` (depth in front of the plane along `n`).
 *
 * `meshSectionCut` slices a triangle mesh at `w = 0`: each crossing triangle
 * contributes one segment, chained by quantized endpoints into **loops**
 * (closed — watertight solids) and **chains** (open — boundary surfaces like
 * terrain TINs). Pure module, no three.js — directly node-testable.
 */
import { type Vec2 } from './vec2';
import { type MeshData } from '../mesh/extrude';

/** A section plane in plan terms; `h`/`n` are unit vectors, `h = rot-90(n)`. */
export interface SectionPlane {
  origin: Vec2;
  /** Drawing horizontal axis (the viewer's right). */
  h: Vec2;
  /** Viewing normal — the viewer looks along this; `w` grows this way. */
  n: Vec2;
  /** Far clip (mm along `n`); absent = infinite. */
  depth?: number;
}

/** Signed depth of plan point (x, y) in front of the plane. */
export const planeW = (plane: SectionPlane, x: number, y: number): number =>
  (x - plane.origin[0]) * plane.n[0] + (y - plane.origin[1]) * plane.n[1];

/** Drawing horizontal of plan point (x, y). */
export const planeH = (plane: SectionPlane, x: number, y: number): number =>
  (x - plane.origin[0]) * plane.h[0] + (y - plane.origin[1]) * plane.h[1];

export interface SectionCutResult {
  /** Closed cut outlines in (h, v) — poché candidates. First point not repeated. */
  loops: Vec2[][];
  /** Open cut polylines (surface meshes / tolerance leftovers) — outline only. */
  chains: Vec2[][];
}

/** Quantized key for chaining segment endpoints (1 µm grid). */
const key = (p: Vec2): string => `${Math.round(p[0] * 1000)}:${Math.round(p[1] * 1000)}`;

/**
 * Slice `mesh` at the plane's `w = 0`, returning cut outlines in (h, v).
 * Vertices exactly on the plane are nudged to the viewing side so every
 * crossing is a clean two-edge intersection (a face lying IN the plane then
 * sections as its neighbours' segments, not as a degenerate area).
 */
export const meshSectionCut = (mesh: MeshData, plane: SectionPlane): SectionCutResult => {
  const { positions, indices } = mesh;
  const nVerts = positions.length / 3;
  // Per-vertex (h, v, w) — computed once; w gets the on-plane nudge.
  const hArr = new Float64Array(nVerts);
  const vArr = new Float64Array(nVerts);
  const wArr = new Float64Array(nVerts);
  const EPS = 1e-6;
  for (let i = 0; i < nVerts; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    hArr[i] = planeH(plane, x, y);
    vArr[i] = positions[i * 3 + 2];
    const w = planeW(plane, x, y);
    wArr[i] = Math.abs(w) < EPS ? EPS : w;
  }

  // One segment per crossing triangle.
  const segs: [Vec2, Vec2][] = [];
  const cross = (a: number, b: number): Vec2 => {
    const t = wArr[a] / (wArr[a] - wArr[b]);
    return [hArr[a] + t * (hArr[b] - hArr[a]), vArr[a] + t * (vArr[b] - vArr[a])];
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t];
    const b = indices[t + 1];
    const c = indices[t + 2];
    const wa = wArr[a] > 0;
    const wb = wArr[b] > 0;
    const wc = wArr[c] > 0;
    if (wa === wb && wb === wc) continue; // fully one side
    // Exactly one vertex is on its own side; the two crossing edges meet it.
    const lone = wa !== wb ? (wa !== wc ? a : b) : c;
    const [p, q] = lone === a ? [b, c] : lone === b ? [c, a] : [a, b];
    const s: [Vec2, Vec2] = [cross(lone, p), cross(lone, q)];
    // Zero-length segments (plane through a vertex) add chaining noise — drop.
    if (Math.hypot(s[0][0] - s[1][0], s[0][1] - s[1][1]) < 1e-6) continue;
    segs.push(s);
  }

  // Chain segments end-to-end by quantized endpoint. Each endpoint of a
  // watertight solid's cut appears exactly twice, so walking both directions
  // from any unvisited segment closes a loop; boundary surfaces leave chains.
  const byEnd = new Map<string, { seg: number; end: 0 | 1 }[]>();
  const at = (si: number, end: 0 | 1): Vec2 => segs[si][end];
  for (let i = 0; i < segs.length; i++) {
    for (const end of [0, 1] as const) {
      const k = key(at(i, end));
      const list = byEnd.get(k);
      if (list) list.push({ seg: i, end });
      else byEnd.set(k, [{ seg: i, end }]);
    }
  }
  const used = new Uint8Array(segs.length);
  const loops: Vec2[][] = [];
  const chains: Vec2[][] = [];

  const walk = (start: number): { points: Vec2[]; closed: boolean } => {
    // Grow forward from the start segment; if the far end doesn't loop back,
    // reverse and grow the other way (open chain).
    const points: Vec2[] = [at(start, 0), at(start, 1)];
    used[start] = 1;
    let closed = false;
    for (const pass of [0, 1] as const) {
      for (;;) {
        const tipKey = key(points[points.length - 1]);
        const next = (byEnd.get(tipKey) ?? []).find((e) => !used[e.seg]);
        if (!next) break;
        used[next.seg] = 1;
        points.push(at(next.seg, next.end === 0 ? 1 : 0));
        if (key(points[points.length - 1]) === key(points[0])) {
          points.pop(); // closed — drop the duplicated first point
          closed = true;
          break;
        }
      }
      if (closed || pass === 1) break;
      points.reverse(); // grow the other direction from the original start
    }
    return { points, closed };
  };

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    const { points, closed } = walk(i);
    if (closed && points.length >= 3) loops.push(points);
    else if (!closed && points.length >= 2) chains.push(points);
  }
  return { loops, chains };
};

/**
 * A mesh clipped to the viewing slab, in **section-frame** coordinates:
 * positions are (h, v, w) triples — drawing-horizontal, drawing-vertical
 * (world Z), and depth in front of the cut plane. The renderer maps `w` to a
 * camera-depth axis so the depth buffer occludes farther bodies behind nearer
 * ones (solids read as solid without vector HLR).
 */
export interface SectionBody {
  positions: Float32Array;
  indices: Uint32Array;
}

/**
 * Clip `mesh` to the slab `0 ≤ w ≤ plane.depth` (far side open when no depth
 * is set) and transform it into section-frame (h, v, w). Sutherland–Hodgman
 * per triangle; clipped quads fan-triangulate. Returns null when nothing of
 * the mesh lies in the slab.
 */
export const clipMeshToSectionSlab = (mesh: MeshData, plane: SectionPlane): SectionBody | null => {
  const { positions, indices } = mesh;
  const nVerts = positions.length / 3;
  const hArr = new Float64Array(nVerts);
  const vArr = new Float64Array(nVerts);
  const wArr = new Float64Array(nVerts);
  for (let i = 0; i < nVerts; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    hArr[i] = planeH(plane, x, y);
    vArr[i] = positions[i * 3 + 2];
    wArr[i] = planeW(plane, x, y);
  }
  const far = plane.depth ?? Infinity;

  type P = [number, number, number]; // (h, v, w)
  // Clip a polygon against one half-space `keep(w) === true`.
  const clipHalf = (poly: P[], keep: (w: number) => boolean, at: number): P[] => {
    const out: P[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const ka = keep(a[2]);
      const kb = keep(b[2]);
      if (ka) out.push(a);
      if (ka !== kb) {
        const t = (at - a[2]) / (b[2] - a[2]);
        out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), at]);
      }
    }
    return out;
  };

  const outPos: number[] = [];
  const outIdx: number[] = [];
  for (let t = 0; t < indices.length; t += 3) {
    const ia = indices[t];
    const ib = indices[t + 1];
    const ic = indices[t + 2];
    let poly: P[] = [
      [hArr[ia], vArr[ia], wArr[ia]],
      [hArr[ib], vArr[ib], wArr[ib]],
      [hArr[ic], vArr[ic], wArr[ic]],
    ];
    if (poly.every((p) => p[2] >= 0) && (far === Infinity || poly.every((p) => p[2] <= far))) {
      // Fast path: fully inside the slab.
    } else {
      poly = clipHalf(poly, (w) => w >= 0, 0);
      if (far !== Infinity && poly.length >= 3) poly = clipHalf(poly, (w) => w <= far, far);
      if (poly.length < 3) continue;
    }
    const base = outPos.length / 3;
    for (const p of poly) outPos.push(p[0], p[1], p[2]);
    for (let i = 1; i < poly.length - 1; i++) outIdx.push(base, base + i, base + i + 1);
  }
  if (outIdx.length === 0) return null;
  return { positions: Float32Array.from(outPos), indices: Uint32Array.from(outIdx) };
};

/**
 * An axis-aligned crop of a section drawing (v84, elevation markers): the
 * kept `h` and/or `v` range, low to high. Absent range = unbounded.
 */
export interface SectionCrop {
  h?: [number, number];
  v?: [number, number];
}

/** One Sutherland–Hodgman pass: keep the side of `p[axis] = at` given by `above`. */
const clipPolyAxis = (poly: number[][], axis: 0 | 1, at: number, above: boolean): number[][] => {
  const keep = (p: number[]): boolean => (above ? p[axis] >= at : p[axis] <= at);
  const out: number[][] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ka = keep(a);
    const kb = keep(b);
    if (ka) out.push(a);
    if (ka !== kb) {
      const t = (at - a[axis]) / (b[axis] - a[axis]);
      out.push(a.map((c, k) => c + t * (b[k] - c)));
    }
  }
  return out;
};

const cropPoly = (poly: number[][], crop: SectionCrop): number[][] => {
  let out = poly;
  for (const axis of [0, 1] as const) {
    const r = axis === 0 ? crop.h : crop.v;
    if (!r) continue;
    out = clipPolyAxis(out, axis, r[0], true);
    if (out.length < 3) return [];
    out = clipPolyAxis(out, axis, r[1], false);
    if (out.length < 3) return [];
  }
  return out;
};

/** A closed (h, v) ring cropped to `crop`; empty when nothing is left. */
export const cropRing = (ring: Vec2[], crop: SectionCrop): Vec2[] => {
  const out = cropPoly(ring, crop) as Vec2[];
  return out.length >= 3 && Math.abs(loopArea(out)) > 1e-6 ? out : [];
};

/** A section body (h, v, w triples) cropped to `crop`; null when nothing is left. */
export const cropSectionBody = (body: SectionBody, crop: SectionCrop): SectionBody | null => {
  const { positions, indices } = body;
  const outPos: number[] = [];
  const outIdx: number[] = [];
  const at = (i: number): number[] => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
  for (let t = 0; t < indices.length; t += 3) {
    const poly = cropPoly([at(indices[t]), at(indices[t + 1]), at(indices[t + 2])], crop);
    if (poly.length < 3) continue;
    const base = outPos.length / 3;
    for (const p of poly) outPos.push(p[0], p[1], p[2]);
    for (let i = 1; i < poly.length - 1; i++) outIdx.push(base, base + i, base + i + 1);
  }
  if (outIdx.length === 0) return null;
  return { positions: Float32Array.from(outPos), indices: Uint32Array.from(outIdx) };
};

/** A segment cropped to `crop` (Liang–Barsky); null when it lies outside. */
export const cropSegment = (a: Vec2, b: Vec2, crop: SectionCrop): [Vec2, Vec2] | null => {
  let t0 = 0;
  let t1 = 1;
  const d: Vec2 = [b[0] - a[0], b[1] - a[1]];
  for (const axis of [0, 1] as const) {
    const r = axis === 0 ? crop.h : crop.v;
    if (!r) continue;
    for (const [p, q] of [
      [-d[axis], a[axis] - r[0]],
      [d[axis], r[1] - a[axis]],
    ]) {
      if (Math.abs(p) < 1e-12) {
        if (q < 0) return null;
        continue;
      }
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return null;
    }
  }
  return [
    [a[0] + t0 * d[0], a[1] + t0 * d[1]],
    [a[0] + t1 * d[0], a[1] + t1 * d[1]],
  ];
};

/** An open (h, v) polyline cropped to `crop`: the pieces that stay inside. */
export const cropPolyline = (points: Vec2[], crop: SectionCrop): Vec2[][] => {
  const out: Vec2[][] = [];
  let cur: Vec2[] | null = null;
  for (let i = 0; i + 1 < points.length; i++) {
    const s = cropSegment(points[i], points[i + 1], crop);
    if (!s) {
      cur = null;
      continue;
    }
    const last = cur?.[cur.length - 1];
    if (cur && last && Math.hypot(last[0] - s[0][0], last[1] - s[0][1]) < 1e-6) cur.push(s[1]);
    else {
      cur = [s[0], s[1]];
      out.push(cur);
    }
  }
  return out;
};

/** Signed area of a (h, v) loop — used to classify outers vs holes. */
export const loopArea = (loop: Vec2[]): number => {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i];
    const q = loop[(i + 1) % loop.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

/** One fillable cut region: an outer loop plus the holes directly inside it. */
export interface CutRegion {
  outer: Vec2[];
  holes: Vec2[][];
}

/** Point-in-polygon (ray cast) for loop containment tests. */
const inLoop = (p: Vec2, loop: Vec2[]): boolean => {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, yi] = loop[i];
    const [xj, yj] = loop[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/**
 * Group cut loops into fillable regions: a loop contained in an odd number of
 * other loops is a hole of its smallest container; even-depth loops are
 * outers. Handles nesting (a solid inside another solid's void) without
 * relying on loop orientation, which mesh winding doesn't guarantee here.
 */
export const classifyCutLoops = (loops: Vec2[][]): CutRegion[] => {
  const n = loops.length;
  if (n === 0) return [];
  const areas = loops.map((l) => Math.abs(loopArea(l)));
  // containers[i] = indices of loops strictly containing loop i.
  const containers: number[][] = loops.map((loop, i) =>
    loops
      .map((_, j) => j)
      .filter((j) => j !== i && areas[j] > areas[i] && inLoop(loop[0], loops[j])),
  );
  const regions: CutRegion[] = [];
  const regionOf = new Map<number, CutRegion>();
  // Outers first (even containment depth), then attach each hole (odd depth)
  // to its smallest container.
  for (let i = 0; i < n; i++) {
    if (containers[i].length % 2 === 0) {
      const r: CutRegion = { outer: loops[i], holes: [] };
      regions.push(r);
      regionOf.set(i, r);
    }
  }
  for (let i = 0; i < n; i++) {
    if (containers[i].length % 2 === 1) {
      const smallest = containers[i].reduce((a, b) => (areas[a] <= areas[b] ? a : b));
      regionOf.get(smallest)?.holes.push(loops[i]);
    }
  }
  return regions;
};
