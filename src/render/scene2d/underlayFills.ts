/**
 * Pure geometry for a vector underlay's fills and pen-weighted lines (a PDF
 * page drawn through the DXF underlay path). No React, no GPU objects: the
 * arrays here are wrapped into geometries by DxfUnderlay (References2D.tsx).
 *
 * Fills: every polygon of every fill, in paint order, triangulated into one
 * indexed mesh with a per-vertex RGBA colour. A crop cuts each polygon with the
 * clip region first. A polygon the boolean or the triangulator rejects is
 * skipped; the rest still draw.
 *
 * Lines: a fill's outline (meta.fillEdge) never draws. A polyline without a
 * width draws as today's 1px line per layer. A polyline with a width also gets
 * a place in a width bucket (quantised to WIDTH_STEP_MM) for the True Line
 * Weight mode, with its colour per vertex.
 */
import * as THREE from 'three';
import { triangulateFlat } from '@core/blocks/polygon-triangulation-2d';
import { polyBool } from '@core/blocks/polygon-boolean-2d';
import { type ClipRegion, clipPolylineToRegion } from '@core/index';
import type { PreparedDxf, Vec2 } from '@state/dxf/prepareDxf';
import { COLORS } from '../edgeStyle';

/** Resolves a layer and an explicit colour (null = inherit) to a CSS colour. */
export type UnderlayColorResolver = (layer: string, color: number | null) => string;

/** A 24-bit RGB integer as a CSS hex colour. */
const numToHex = (n: number): string => '#' + Math.abs(n).toString(16).padStart(6, '0');

/**
 * The render colour of an underlay entity (polyline, fill, text): its own
 * colour, else its layer's, else the muted underlay ink. A DXF's colour 0 means
 * "inherit" and falls through; a PDF page (`trueColor`) draws an explicit 0 black.
 */
export const resolveUnderlayColor = (
  prepared: Pick<PreparedDxf, 'layers' | 'trueColor'>,
  layer: string,
  entityColor: number | null,
): string => {
  if (entityColor != null && (entityColor > 0 || (entityColor === 0 && prepared.trueColor))) return numToHex(entityColor);
  const def = prepared.layers[layer];
  if (def && def.color > 0) return numToHex(def.color);
  return COLORS.underlay;
};

/**
 * A vector PDF page's pictures layer: after image and trace references (-3),
 * under the page's own fills.
 */
export const UNDERLAY_PICTURES_RENDER_ORDER = -2.4;

export interface UnderlayFillArrays {
  /** xyz per vertex, z = 0, local drawing units. */
  positions: Float32Array;
  /** RGBA per vertex (linear working colour space, as three reads a vertex colour). */
  colors: Float32Array;
  /** Three indices per triangle. */
  index: Uint32Array;
}

type Poly = { outer: Vec2[]; holes: Vec2[][] };

/** Cut one polygon with the crop; null when the boolean fails. */
const clipPoly = (poly: Poly, clip: ClipRegion): Poly[] | null => {
  const r = polyBool('intersection', [poly], [{ outer: clip.outer, holes: clip.holes }]);
  return r.ok ? r.value : null;
};

/**
 * Draw order of a vector underlay. three renders every opaque object (sorted by
 * renderOrder, then material id, then z) before every transparent one, so an
 * underlay whose materials are `transparent` paints over the model's opaque line
 * work whatever its renderOrder. The underlay's materials therefore stay opaque
 * to three (`transparent: false`, so they sort into the opaque list ahead of
 * model content at renderOrder -1 and 0, and before every transparent model fill
 * or shadow) yet still alpha-blend through CustomBlending. NormalBlending with
 * `transparent: false` would switch blending off (WebGLState.setMaterial), hence
 * the custom factors, which are NormalBlending's own (straight alpha):
 * colour = src * a + dst * (1 - a), alpha = a + dstAlpha * (1 - a).
 * MeshBasicMaterial and LineBasicMaterial write opacity x vertex alpha into the
 * fragment alpha; LineMaterial writes its opacity.
 */
export const UNDERLAY_BLEND = {
  transparent: false,
  blending: THREE.CustomBlending,
  blendEquation: THREE.AddEquation,
  blendSrc: THREE.SrcAlphaFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
  blendEquationAlpha: THREE.AddEquation,
  blendSrcAlpha: THREE.OneFactor,
  blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  depthTest: false,
  depthWrite: false,
} as const;

/** Set the underlay blend on a material built in code (LineMaterial). */
export const applyUnderlayBlend = <M extends THREE.Material>(m: M): M => Object.assign(m, UNDERLAY_BLEND);

/**
 * The fill mesh: after image and trace references (-3) and the page's
 * pictures (UNDERLAY_PICTURES_RENDER_ORDER), before plan shadows
 * (-2.2, Shadow2D) and the underlay's own line work.
 */
export const UNDERLAY_FILL_RENDER_ORDER = -2.3;
/** The underlay's line work (1px and pen-weighted): over its fills, under model content. */
export const UNDERLAY_LINE_RENDER_ORDER = -2;

/**
 * One indexed triangle mesh for all fills of `prepared`, in paint order. Fills
 * on a hidden layer are skipped. Returns null when nothing is left to draw.
 */
export const buildUnderlayFillArrays = (
  prepared: PreparedDxf,
  hiddenSet: ReadonlySet<string>,
  clip: ClipRegion | undefined,
  resolve: UnderlayColorResolver,
): UnderlayFillArrays | null => {
  const fills = prepared.fills;
  if (!fills || fills.length === 0) return null;
  const positions: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  const c = new THREE.Color();
  for (const f of fills) {
    if (hiddenSet.has(f.layer)) continue;
    c.set(resolve(f.layer, f.color));
    const alpha = f.alpha ?? 1;
    for (const poly0 of f.polys) {
      if (poly0.outer.length < 3) continue;
      const pieces = clip ? clipPoly(poly0, clip) : [poly0];
      if (!pieces) continue;
      for (const poly of pieces) {
        if (poly.outer.length < 3) continue;
        const flat: number[] = [];
        for (const p of poly.outer) flat.push(p[0], p[1]);
        const holeStarts: number[] = [];
        let cursor = poly.outer.length;
        for (const h of poly.holes) {
          if (h.length < 3) continue;
          holeStarts.push(cursor);
          for (const p of h) flat.push(p[0], p[1]);
          cursor += h.length;
        }
        if (!flat.every(Number.isFinite)) continue; // earcut does not reject NaN; it would draw garbage
        let tris: ArrayLike<number>;
        try {
          tris = triangulateFlat(flat, holeStarts);
        } catch {
          continue; // a polygon the triangulator rejects is skipped; the others still draw
        }
        if (tris.length === 0) continue;
        const base = positions.length / 3;
        for (let i = 0; i < flat.length; i += 2) {
          positions.push(flat[i], flat[i + 1], 0);
          colors.push(c.r, c.g, c.b, alpha);
        }
        for (let i = 0; i < tris.length; i++) index.push(base + tris[i]);
      }
    }
  }
  if (index.length === 0) return null;
  return {
    positions: new Float32Array(positions),
    colors: new Float32Array(colors),
    index: new Uint32Array(index),
  };
};

/** Pen widths are grouped in steps of this many drawing units (paper mm for a PDF). */
export const WIDTH_STEP_MM = 0.005;

/** The bucket key of a pen width: the width in WIDTH_STEP_MM steps. */
export const widthBucketKey = (width: number): number => Math.round(Math.max(0, width) / WIDTH_STEP_MM);

export interface UnderlayLineLayer {
  layer: string;
  color: string;
  /** Segment pairs (xyz, xyz) of the polylines without a pen width. */
  plain: Float32Array;
  /** Segment pairs of the polylines with a pen width (drawn 1px in Thin mode). */
  weighted: Float32Array;
}

export interface UnderlayWideBucket {
  /** Pen width of the bucket in drawing units (the quantised width). */
  width: number;
  /** Segment pairs (xyz, xyz), as LineSegmentsGeometry.setPositions takes them. */
  positions: Float32Array;
  /** RGB per vertex, parallel to `positions`. */
  colors: Float32Array;
}

export interface UnderlayLineArrays {
  layers: UnderlayLineLayer[];
  /** Pen-weighted polylines grouped by width, ascending. */
  wide: UnderlayWideBucket[];
}

/**
 * The line work of an underlay: per layer, the plain and the pen-weighted
 * segments, and the pen-weighted segments again grouped by width. A fill's
 * outline is left out; hidden layers are left out; a crop keeps only the
 * spans inside it.
 */
export const buildUnderlayLineArrays = (
  prepared: PreparedDxf,
  hiddenSet: ReadonlySet<string>,
  clip: ClipRegion | undefined,
  resolve: UnderlayColorResolver,
): UnderlayLineArrays => {
  const layers = new Map<string, { color: string; plain: number[]; weighted: number[] }>();
  const wide = new Map<number, { positions: number[]; colors: number[] }>();
  const c = new THREE.Color();
  for (let i = 0; i < prepared.polylines.length; i++) {
    const meta = prepared.polylineMeta?.[i];
    if (meta?.fillEdge) continue;
    const layer = meta?.layer ?? '0';
    if (hiddenSet.has(layer)) continue;
    const pts = prepared.polylines[i];
    const segs: Array<[Vec2, Vec2]> = [];
    if (clip) {
      for (const [a, b] of clipPolylineToRegion(pts, clip)) segs.push([a, b]);
    } else {
      for (let j = 0; j + 1 < pts.length; j++) segs.push([pts[j], pts[j + 1]]);
    }
    if (segs.length === 0) continue;
    const color = resolve(layer, meta?.color ?? null);
    let entry = layers.get(layer);
    if (!entry) {
      // The layer's own pen colour (first entity's resolved colour, as before).
      entry = { color, plain: [], weighted: [] };
      layers.set(layer, entry);
    }
    const width = meta?.width;
    const target = width == null ? entry.plain : entry.weighted;
    for (const [a, b] of segs) target.push(a[0], a[1], 0, b[0], b[1], 0);
    if (width == null) continue;
    const key = widthBucketKey(width);
    let bucket = wide.get(key);
    if (!bucket) {
      bucket = { positions: [], colors: [] };
      wide.set(key, bucket);
    }
    c.set(color);
    for (const [a, b] of segs) {
      bucket.positions.push(a[0], a[1], 0, b[0], b[1], 0);
      bucket.colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
  }
  const outLayers: UnderlayLineLayer[] = [];
  for (const [layer, e] of layers) {
    if (e.plain.length === 0 && e.weighted.length === 0) continue;
    outLayers.push({ layer, color: e.color, plain: new Float32Array(e.plain), weighted: new Float32Array(e.weighted) });
  }
  const outWide: UnderlayWideBucket[] = [...wide.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([key, b]) => ({ width: key * WIDTH_STEP_MM, positions: new Float32Array(b.positions), colors: new Float32Array(b.colors) }));
  return { layers: outLayers, wide: outWide };
};
