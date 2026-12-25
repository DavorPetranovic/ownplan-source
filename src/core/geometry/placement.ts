/**
 * World ↔ reference-local coordinate conversions for a placed underlay.
 *
 * The renderer places a reference with a three.js group whose matrix is
 * `T · R · S`, so a local point maps to world as
 *   world = origin + R(rotation) · (scale · local).
 * These helpers invert / apply that, matching the `<group position rotation
 * scale>` used in `References2D`, so crop polygons drawn in the plan (world) can
 * be stored in the drawing's own frame and vice-versa.
 */

import { type Vec2 } from './vec2';
import { polygonArea } from './polygon';
import { DEFAULT_PLACEMENT, type EmbeddedImage, type Reference, type ReferencePlacement } from '../types';

const DEG2RAD = Math.PI / 180;

/** Reference-local → world point. */
export const refWorldFromLocal = (placement: ReferencePlacement, p: Vec2): Vec2 => {
  const a = placement.rotation * DEG2RAD;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const sx = p[0] * placement.scale;
  const sy = p[1] * placement.scale;
  return [placement.x + sx * c - sy * s, placement.y + sx * s + sy * c];
};

/** World → reference-local point (inverse of {@link refWorldFromLocal}). */
export const refLocalFromWorld = (placement: ReferencePlacement, p: Vec2): Vec2 => {
  const a = placement.rotation * DEG2RAD;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const dx = p[0] - placement.x;
  const dy = p[1] - placement.y;
  // Rotate by -a, then undo the scale. A zero scale collapses to the origin.
  const rx = dx * c + dy * s;
  const ry = -dx * s + dy * c;
  const inv = placement.scale !== 0 ? 1 / placement.scale : 0;
  return [rx * inv, ry * inv];
};

/**
 * Rotate a placement rigidly about a world `pivot` by `deltaDeg` (CCW). Both the
 * placement's world origin and its orientation change, so the whole drawing
 * orbits the pivot — matching `refWorldFromLocal`'s CCW convention. Pass the
 * space origin `[0, 0]` to spin a reference about (0,0) rather than its own anchor.
 */
export const rotatePlacementAround = (
  placement: ReferencePlacement,
  pivot: Vec2,
  deltaDeg: number,
): ReferencePlacement => {
  const a = deltaDeg * DEG2RAD;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const dx = placement.x - pivot[0];
  const dy = placement.y - pivot[1];
  return {
    ...placement,
    x: pivot[0] + dx * c - dy * s,
    y: pivot[1] + dx * s + dy * c,
    rotation: placement.rotation + deltaDeg,
  };
};

/**
 * Signed angle (degrees, CCW) swept from the ray `pivot → from` to `pivot → to`,
 * normalised to (-180, 180]. Used by the rotate tool: `from` is the start line,
 * `to` the live cursor, and the result is the rotation to apply about `pivot`.
 */
export const rotationDegrees = (pivot: Vec2, from: Vec2, to: Vec2): number => {
  const a1 = Math.atan2(from[1] - pivot[1], from[0] - pivot[0]);
  const a2 = Math.atan2(to[1] - pivot[1], to[0] - pivot[0]);
  let d = ((a2 - a1) * 180) / Math.PI;
  while (d > 180) d -= 360;
  while (d <= -180) d += 360;
  return d;
};

/**
 * Whether a reference draws as vector line work through the DXF path: a DXF,
 * or a PDF reference that names its page (v109; an older PDF record without
 * one is metadata only).
 */
export const drawsAsVector = (r: { kind: string; page?: number }): boolean =>
  r.kind === 'dxf' || (r.kind === 'pdf' && r.page != null);

const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/**
 * The boundary rings of a placed underlay in its local frame, outer first: its
 * crop (outer, then holes) when cropped, else its frame rectangle. An image's
 * frame is its pixels, a vector PDF page's its paper size (else the drawn
 * bounds' far corner), a DXF's the drawn bounds. Null when the underlay draws
 * nothing to bound (a DXF not read yet, a PDF without a page).
 */
export const underlayRings = (
  ref: Pick<Reference, 'kind' | 'clip' | 'image' | 'page' | 'pageSize'>,
  prepared?: { bounds: { min: Vec2; max: Vec2 } | null } | null,
): Vec2[][] | null => {
  if (ref.clip && ref.clip.outer.length >= 3) return [ref.clip.outer, ...ref.clip.holes.filter((h) => h.length >= 3)];
  if (ref.kind === 'image') return ref.image ? [rect(0, 0, ref.image.width, ref.image.height)] : null;
  const b = prepared?.bounds ?? null;
  if (ref.kind === 'pdf') {
    if (!drawsAsVector(ref)) return null;
    const size = ref.pageSize ?? (b ? b.max : null);
    return size && size[0] > 0 && size[1] > 0 ? [rect(0, 0, size[0], size[1])] : null;
  }
  if (ref.kind === 'dxf' && b && b.max[0] > b.min[0] && b.max[1] > b.min[1]) return [rect(b.min[0], b.min[1], b.max[0], b.max[1])];
  return null;
};

/** The key of a vector underlay's bytes in the device's reference store (the id for a DXF). */
export const referenceBytesKey = (r: Pick<Reference, 'id' | 'bytesKey'>): string => r.bytesKey ?? r.id;

/**
 * A ring cut to the rectangle [0, w] x [0, h] (Sutherland-Hodgman against its
 * four half-planes; the window is convex, so any ring cuts correctly). Null
 * when less than a ring with area is left.
 */
export const clipRingToRect = (ring: Vec2[], w: number, h: number): Vec2[] | null => {
  const edges: [number, 0 | 1, 1 | -1][] = [
    [0, 0, 1], // x >= 0
    [w, 0, -1], // x <= w
    [0, 1, 1], // y >= 0
    [h, 1, -1], // y <= h
  ];
  let pts = ring;
  for (const [c, axis, sign] of edges) {
    if (pts.length === 0) break;
    const inside = (p: Vec2) => sign * (p[axis] - c) >= 0;
    const cut = (a: Vec2, b: Vec2): Vec2 => {
      const t = (c - a[axis]) / (b[axis] - a[axis]);
      const q: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      q[axis] = c; // exactly on the edge
      return q;
    };
    const next: Vec2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i];
      const prev = pts[(i + pts.length - 1) % pts.length];
      const ci = inside(cur);
      if (ci !== inside(prev)) next.push(cut(prev, cur));
      if (ci) next.push(cur);
    }
    pts = next;
  }
  return pts.length >= 3 && polygonArea(pts) > 0 ? pts : null;
};

const picturesCache = new WeakMap<Reference, { pictures: object; out: Reference | null }>();
/**
 * A vector PDF page's pictures layer (its raster images rendered on their
 * own, covering `rect` of the page in paper mm) as an image reference drawn
 * under the page's line work: the reference's placement and crop, moved to the
 * rect's corner and rescaled from paper mm to the picture's pixels. Kept per
 * reference record and pictures object, so a redraw sees the same object.
 * The crop is cut to the picture (a texture smears its edge pixels past it);
 * null when the crop misses the picture, which then draws nothing.
 */
export const pdfPicturesImage = (
  r: Reference,
  pictures: { image: EmbeddedImage; rect: [number, number, number, number] },
): Reference | null => {
  const [x0, y0, x1] = pictures.rect;
  if (!(pictures.image.width > 0) || !(x1 > x0)) return null;
  const hit = picturesCache.get(r);
  if (hit && hit.pictures === pictures) return hit.out;
  const k = (x1 - x0) / pictures.image.width; // paper mm per pixel
  const pl = r.placement ?? DEFAULT_PLACEMENT;
  const a = (pl.rotation * Math.PI) / 180;
  const ox = pl.scale * x0;
  const oy = pl.scale * y0;
  const px = (p: Vec2): Vec2 => [(p[0] - x0) / k, (p[1] - y0) / k];
  let clip: Reference['clip'];
  if (r.clip) {
    const { width: w, height: h } = pictures.image;
    const outer = clipRingToRect(r.clip.outer.map(px), w, h);
    if (!outer) {
      picturesCache.set(r, { pictures, out: null });
      return null;
    }
    const holes: Vec2[][] = [];
    for (const hole of r.clip.holes) {
      const cut = clipRingToRect(hole.map(px), w, h);
      if (cut) holes.push(cut);
    }
    clip = { outer, holes };
  }
  const out: Reference = {
    ...r,
    kind: 'image',
    image: pictures.image,
    placement: {
      ...pl,
      x: pl.x + ox * Math.cos(a) - oy * Math.sin(a),
      y: pl.y + ox * Math.sin(a) + oy * Math.cos(a),
      scale: pl.scale * k,
    },
    clip,
  };
  if (!out.clip) delete out.clip;
  picturesCache.set(r, { pictures, out });
  return out;
};

const fallbackCache = new WeakMap<Reference, Reference>();
/**
 * A vector PDF page's picture as an image reference, for a device that does
 * not hold the PDF's bytes: the same placement and crop, rescaled from paper
 * mm to the picture's pixels. Null when the reference carries no picture.
 * Kept per reference record, so a redraw sees the same object.
 */
export const pdfFallbackImage = (r: Reference): Reference | null => {
  if (r.kind !== 'pdf' || !r.image || !r.pageSize || !(r.image.width > 0)) return null;
  const hit = fallbackCache.get(r);
  if (hit) return hit;
  const k = r.pageSize[0] / r.image.width; // paper mm per pixel
  const pl = r.placement ?? DEFAULT_PLACEMENT;
  const px = (p: Vec2): Vec2 => [p[0] / k, p[1] / k];
  const out: Reference = {
    ...r,
    kind: 'image',
    placement: { ...pl, scale: pl.scale * k },
    clip: r.clip ? { outer: r.clip.outer.map(px), holes: r.clip.holes.map((h) => h.map(px)) } : undefined,
  };
  if (!out.clip) delete out.clip;
  fallbackCache.set(r, out);
  return out;
};
