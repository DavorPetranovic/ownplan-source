/**
 * Pure conversion of DXF text into render-ready polylines, independent of React
 * and three.js so it can be unit-tested in isolation.
 *
 * Everything reducible to line work is converted to polylines (the renderer
 * merges them into a single LineSegments). Supported:
 *   - LINE, LWPOLYLINE, POLYLINE (incl. bulge arcs)
 *   - ARC, CIRCLE, ELLIPSE (tessellated)
 *   - SPLINE (approximated through its fit / control points)
 *   - SOLID, 3DFACE (drawn as outlines)
 *   - INSERT (block references) — block geometry, text, and points expanded with
 *     the insert's transform, recursively, including simple rectangular arrays
 *   - DIMENSION — its associated graphics block is expanded
 *   - TEXT / MTEXT — kept as labels (top level and inside expanded blocks)
 *   - POINT — drawn as a small "+" marker sized to the drawing
 *
 * Not drawn (counted in `skipped`): ATTDEF, INSERTs of empty/text-free blocks
 * that yield nothing, and any entity type dxf-parser itself doesn't understand
 * (e.g. HATCH, ATTRIB) which never reach us. Coordinates stay in the DXF's own
 * units; reference placement (origin/scale/rotation) is applied by the renderer.
 */

import type { EmbeddedImage } from '@core/index';
import DxfParser, {
  type IEntity,
  type IBlock,
  type ILineEntity,
  type ILwpolylineEntity,
  type IPolylineEntity,
  type IArcEntity,
  type ICircleEntity,
  type IEllipseEntity,
  type ISplineEntity,
  type ISolidEntity,
  type I3DfaceEntity,
  type IInsertEntity,
  type IDimensionEntity,
  type ITextEntity,
  type IMtextEntity,
  type IPointEntity,
  type ILayer,
} from 'dxf-parser';

export type Vec2 = [number, number];

/** A layer definition extracted from the DXF TABLES section. */
export interface DxfLayerDef {
  visible: boolean;
  /** 24-bit RGB resolved by dxf-parser (e.g. 0xFF0000 = red). */
  color: number;
}

/** Horizontal / vertical text anchor at (x,y) — drei `Text` semantics. */
export type TextAnchorX = 'left' | 'center' | 'right';
export type TextAnchorY = 'top' | 'middle' | 'bottom';

/** A text entity (TEXT / MTEXT) ready for display. */
export interface DxfText {
  text: string;
  x: number;
  y: number;
  /** Text height in DXF units. */
  height: number;
  /** Rotation in degrees, CCW. */
  rotation: number;
  layer: string;
  /** Explicit 24-bit RGB, or null meaning "inherit layer color". */
  color: number | null;
  /** Horizontal anchor at (x,y): MTEXT attachment column; TEXT defaults 'left'. */
  anchorX: TextAnchorX;
  /** Vertical anchor at (x,y): MTEXT attachment row; TEXT defaults 'bottom'. */
  anchorY: TextAnchorY;
  /** MTEXT reference-rectangle width for word-wrap, in DXF units; 0/undefined ⇒ no wrap. */
  width?: number;
}

/** What a polyline is drawn with: its layer and explicit colour, and for a PDF its pen and whether it only edges a fill. */
export interface PolylineMeta {
  layer: string;
  color: number | null;
  /** Stroke width in drawing units (a PDF's, in paper mm); 0 is the thinnest line the device draws. Absent: a hairline. */
  width?: number;
  /** The edge of a fill in `fills` (a PDF): kept for snapping, drawn only as the fill. */
  fillEdge?: boolean;
}

/** A filled area (a PDF fill), in paint order: polygons with holes, open rings, in drawing units. */
export interface PreparedFill {
  polys: Array<{ outer: Vec2[]; holes: Vec2[][] }>;
  /** Fill colour; null is the underlay's own ink (black), as for a polyline. */
  color: number | null;
  /** Constant opacity below 1 (ExtGState ca); absent: opaque. */
  alpha?: number;
  layer: string;
}

/** A PDF page's pictures layer (see `PreparedDxf.pictures`). */
export interface PreparedPictures {
  image: EmbeddedImage;
  rect: [number, number, number, number];
}

export interface PreparedDxf {
  /** Each polyline is an open chain of points (a closed shape repeats its first point). */
  polylines: Vec2[][];
  /** Layer name + explicit color for each entry in `polylines` (parallel array). */
  polylineMeta: PolylineMeta[];
  /** Filled areas, in paint order, drawn under the polylines (a PDF page's fills). */
  fills?: PreparedFill[];
  /**
   * A PDF page's pictures (raster images, shadings) rendered on their own,
   * with its paths and text left out, on a transparent background: drawn
   * under the fills and lines. `rect` is the part of the page it covers,
   * [x0, y0, x1, y1] in drawing units (paper mm, y up); the image's bottom-left
   * pixel sits at (x0, y0).
   */
  pictures?: PreparedPictures;
  /** A PDF page: an explicit colour 0 draws black. Absent (a DXF): 0 falls back to the layer's colour, as before. */
  trueColor?: true;
  /** Text labels extracted from TEXT / MTEXT entities. */
  textLabels: DxfText[];
  /** DXF layer table: name → definition. Empty when no TABLES section is present. */
  layers: Record<string, DxfLayerDef>;
  /** Axis-aligned bounds of all points, in DXF units (null when empty). */
  bounds: { min: Vec2; max: Vec2 } | null;
  /** Total top-level entities found in the file. */
  entityCount: number;
  /** Top-level entities that produced at least one drawable polyline or text label. */
  renderedCount: number;
  /** Entity types that produced nothing, and how many of each. */
  skipped: Record<string, number>;
}

const CIRCLE_SEGMENTS = 64; // segments for a full turn; arcs/ellipses scale down by sweep
const MAX_DEPTH = 16; // guard against cyclic block references
const MAX_ARRAY = 10000; // guard against pathological INSERT arrays
const POINT_MARKER_FRACTION = 0.0025; // POINT "+" half-size as a fraction of the drawing diagonal

// --- 2D affine transforms: [a,b,c,d,e,f] => x' = a·x + c·y + e, y' = b·x + d·y + f ---
type Affine = [number, number, number, number, number, number];
const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];
const apply = (t: Affine, x: number, y: number): Vec2 => [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]];
const compose = (m: Affine, n: Affine): Affine => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

/** Tessellate a circular sweep (CCW from a0 to a1, radians) into a point chain. */
const arcPoints = (cx: number, cy: number, r: number, a0: number, a1: number): Vec2[] => {
  let sweep = a1 - a0;
  while (sweep <= 0) sweep += Math.PI * 2; // normalise to a positive CCW sweep (full circle when a0===a1)
  const segs = Math.max(2, Math.ceil((sweep / (Math.PI * 2)) * CIRCLE_SEGMENTS));
  const pts: Vec2[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = a0 + sweep * (i / segs);
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
};

/** Tessellate a polyline bulge segment (an arc from p1 to p2; bulge = tan(sweep/4), +CCW). */
const bulgeArcPoints = (p1: Vec2, p2: Vec2, bulge: number): Vec2[] => {
  const theta = 4 * Math.atan(Math.abs(bulge)); // unsigned included angle
  const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
  if (theta < 1e-9 || dist < 1e-12) return [p1, p2];
  const radius = dist / (2 * Math.sin(theta / 2));
  const gamma = (Math.PI - theta) / 2; // base angle of the isoceles triangle
  const chordAngle = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]);
  const phi = chordAngle + (bulge < 0 ? -gamma : gamma); // direction from p1 to centre
  const cx = p1[0] + radius * Math.cos(phi);
  const cy = p1[1] + radius * Math.sin(phi);
  let a0 = Math.atan2(p1[1] - cy, p1[0] - cx);
  let a1 = Math.atan2(p2[1] - cy, p2[0] - cx);
  if (bulge > 0 && a1 < a0) a1 += Math.PI * 2; // CCW
  if (bulge < 0 && a1 > a0) a1 -= Math.PI * 2; // CW
  const segs = Math.max(2, Math.ceil((Math.abs(a1 - a0) / (Math.PI * 2)) * CIRCLE_SEGMENTS));
  const pts: Vec2[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = a0 + (a1 - a0) * (i / segs);
    pts.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
  }
  return pts;
};

/** Build a polyline point chain from vertices, expanding bulge arcs and optionally closing. */
const polylineChain = (verts: { x: number; y: number; bulge?: number }[], closed: boolean): Vec2[] => {
  const n = verts.length;
  if (n < 2) return verts.map((v) => [v.x, v.y] as Vec2);
  const pts: Vec2[] = [];
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const seg =
      a.bulge && Math.abs(a.bulge) > 1e-9
        ? bulgeArcPoints([a.x, a.y], [b.x, b.y], a.bulge)
        : [[a.x, a.y] as Vec2, [b.x, b.y] as Vec2];
    if (i === 0) pts.push(seg[0]);
    for (let k = 1; k < seg.length; k++) pts.push(seg[k]);
  }
  return pts;
};

/** Resolve an entity's explicit color, or null for "use layer color" (ByLayer / ByBlock). */
const resolveColor = (entity: IEntity): number | null => {
  const ci = entity.colorIndex;
  if (!ci || ci === 256 || ci === 0) return null;
  return entity.color ?? null;
};

/**
 * Strip MTEXT inline formatting so only the visible text remains. Runs are wrapped
 * in codes terminated by `;` — alignment `\A1;`, paragraph props `\pqc;`, font
 * `\fArial|b0|i0|c0|p0;` (note the `|` separators), width/height `\W0.9;` / `\H0.9x;`
 * (note the `.`), colour `\C1;` — plus grouping braces `{…}` and `\P` line breaks.
 * Each `\X…;` code is consumed wholesale up to its terminating `;`, so argument
 * characters like `|` and `.` can't leak through (the earlier per-char-class regex
 * stopped at them). `\P` is matched case-sensitively so it doesn't eat `\p` codes.
 */
const stripMtextCodes = (s: string): string =>
  s
    .replace(/\\P/g, '\n') // paragraph break → newline (case-sensitive: \p codes handled below)
    .replace(/\\~/g, ' ') // non-breaking space
    .replace(/\\S([^;]*);/g, '$1') // stacked fraction \S1/2; → keep the operands
    .replace(/\\[A-Za-z][^;\\{}]*;/g, '') // any \X…; formatting run (font / height / width / colour / align / para)
    .replace(/\\[A-Za-z]/g, '') // bare toggles with no argument: \L \l \O \o \K \k …
    .replace(/\\([{}])/g, '$1') // escaped braces → literal
    .replace(/[{}]/g, '') // drop grouping braces, keep their content
    .trim();

/** Local (untransformed) polylines for a leaf entity, or null if its type isn't drawable. */
const leafPolylines = (entity: IEntity): Vec2[][] | null => {
  switch (entity.type) {
    case 'LINE': {
      const v = (entity as ILineEntity).vertices ?? [];
      return v.length < 2 ? [] : [v.map((p) => [p.x, p.y] as Vec2)];
    }
    case 'LWPOLYLINE': {
      const e = entity as ILwpolylineEntity;
      const v = e.vertices ?? [];
      return v.length < 2 ? [] : [polylineChain(v, !!e.shape && v.length >= 3)];
    }
    case 'POLYLINE': {
      const e = entity as IPolylineEntity;
      const v = e.vertices ?? [];
      return v.length < 2 ? [] : [polylineChain(v, !!e.shape && v.length >= 3)];
    }
    case 'ARC': {
      const e = entity as IArcEntity;
      return [arcPoints(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle)];
    }
    case 'CIRCLE': {
      const e = entity as ICircleEntity;
      return [arcPoints(e.center.x, e.center.y, e.radius, 0, Math.PI * 2)];
    }
    case 'ELLIPSE': {
      const e = entity as IEllipseEntity;
      // Major axis is a vector from the centre; the minor axis is its perpendicular × ratio.
      const mx = e.majorAxisEndPoint.x;
      const my = e.majorAxisEndPoint.y;
      const ratio = e.axisRatio ?? 1;
      let sweep = (e.endAngle ?? Math.PI * 2) - (e.startAngle ?? 0);
      while (sweep <= 0) sweep += Math.PI * 2;
      const a0 = e.startAngle ?? 0;
      const segs = Math.max(8, Math.ceil((sweep / (Math.PI * 2)) * CIRCLE_SEGMENTS));
      const pts: Vec2[] = [];
      for (let i = 0; i <= segs; i++) {
        const t = a0 + sweep * (i / segs);
        const ct = Math.cos(t);
        const st = Math.sin(t);
        pts.push([e.center.x + ct * mx - st * (my * ratio), e.center.y + ct * my + st * (mx * ratio)]);
      }
      return [pts];
    }
    case 'SPLINE': {
      // Approximate: a chain through fit points (the curve passes through these) when
      // present, else the control polygon. Good enough for an underlay.
      const e = entity as ISplineEntity;
      const src = e.fitPoints && e.fitPoints.length >= 2 ? e.fitPoints : e.controlPoints;
      if (!src || src.length < 2) return [];
      const pts = src.map((p) => [p.x, p.y] as Vec2);
      if (e.closed && pts.length >= 3) pts.push(pts[0]);
      return [pts];
    }
    case 'SOLID': {
      // Filled tri/quad — drawn as an outline. DXF quad order is p0,p1,p3,p2.
      const p = (entity as ISolidEntity).points ?? [];
      if (p.length < 3) return [];
      const v = p.map((pt) => [pt.x, pt.y] as Vec2);
      return [p.length >= 4 ? [v[0], v[1], v[3], v[2], v[0]] : [v[0], v[1], v[2], v[0]]];
    }
    case '3DFACE': {
      const v = ((entity as I3DfaceEntity).vertices ?? []).map((pt) => [pt.x, pt.y] as Vec2);
      return v.length < 3 ? [] : [[...v, v[0]]];
    }
    default:
      return null; // INSERT / DIMENSION / TEXT / MTEXT / POINT handled by the caller; others unsupported
  }
};

/** DXF MTEXT attachment point (group 71, 1..9) → drei text anchors. */
const mtextAnchor = (ap: number | undefined): [TextAnchorX, TextAnchorY] => {
  const a = ap && ap >= 1 && ap <= 9 ? ap : 1;
  const x: TextAnchorX = a % 3 === 1 ? 'left' : a % 3 === 2 ? 'center' : 'right';
  const y: TextAnchorY = a <= 3 ? 'top' : a <= 6 ? 'middle' : 'bottom';
  return [x, y];
};

/** A TEXT / MTEXT entity as an untransformed label (local coords), or null for other types. */
const leafText = (entity: IEntity): DxfText | null => {
  if (entity.type === 'TEXT') {
    const e = entity as ITextEntity;
    if (!e.text || !e.startPoint) return null;
    return { text: e.text, x: e.startPoint.x, y: e.startPoint.y, height: e.textHeight ?? 1, rotation: e.rotation ?? 0, layer: entity.layer ?? '0', color: resolveColor(entity), anchorX: 'left', anchorY: 'bottom' };
  }
  if (entity.type === 'MTEXT') {
    const e = entity as IMtextEntity;
    if (!e.text || !e.position) return null;
    // Orientation: explicit angle (group 50) when present, else derive from the
    // X-axis direction vector (group 11/21) — how most MTEXT encodes rotation.
    const rotation =
      e.rotation != null
        ? e.rotation
        : e.directionVector
          ? (Math.atan2(e.directionVector.y, e.directionVector.x) * 180) / Math.PI
          : 0;
    // MTEXT anchors at its attachment point (top-left … bottom-right), unlike
    // TEXT which anchors bottom-left; honour it so the text lands correctly.
    const [anchorX, anchorY] = mtextAnchor(e.attachmentPoint);
    // Group 41 is the column width MTEXT wraps within; pass it through so the
    // renderer word-wraps to match the authoring app (labels padded with spaces
    // to wrap onto separate lines otherwise render as one long line).
    return { text: stripMtextCodes(e.text), x: e.position.x, y: e.position.y, height: e.height ?? 1, rotation, layer: entity.layer ?? '0', color: resolveColor(entity), anchorX, anchorY, width: e.width };
  }
  return null;
};

/** Re-place a label through an accumulated INSERT transform (position, size, angle). */
const transformText = (t: DxfText, tf: Affine): DxfText => {
  const [x, y] = apply(tf, t.x, t.y);
  const scale = Math.hypot(tf[0], tf[1]) || 1; // length of the transformed x-axis
  const addRot = (Math.atan2(tf[1], tf[0]) * 180) / Math.PI; // transform's rotation, in degrees
  return {
    ...t,
    x,
    y,
    height: t.height * scale,
    rotation: t.rotation + addRot,
    width: t.width != null ? t.width * scale : undefined,
  };
};

/** Internal: a polyline with its DXF layer name and explicit override color. */
interface RichPolyline { pts: Vec2[]; layer: string; color: number | null; }
/** Internal: a POINT marker location with its layer + override color. */
interface RichPoint { x: number; y: number; layer: string; color: number | null; }
/** Everything an entity contributes once blocks are expanded: line work, labels, point markers. */
interface Geometry { polylines: RichPolyline[]; texts: DxfText[]; points: RichPoint[]; }
const emptyGeometry = (): Geometry => ({ polylines: [], texts: [], points: [] });
const mergeGeometry = (dst: Geometry, src: Geometry): void => {
  for (const p of src.polylines) dst.polylines.push(p);
  for (const t of src.texts) dst.texts.push(t);
  for (const p of src.points) dst.points.push(p);
};

/** All world-space geometry an entity contributes, expanding blocks recursively. */
const geometryFor = (entity: IEntity, tf: Affine, blocks: Record<string, IBlock>, depth: number): Geometry => {
  if (entity.type === 'INSERT') {
    const out = emptyGeometry();
    if (depth > MAX_DEPTH) return out;
    const e = entity as IInsertEntity;
    const block = blocks[e.name];
    if (!block?.entities?.length || !e.position) return out;
    const base = block.position ?? { x: 0, y: 0, z: 0 };
    const sx = e.xScale ?? 1;
    const sy = e.yScale ?? 1;
    const rot = ((e.rotation ?? 0) * Math.PI) / 180; // INSERT rotation is in degrees
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const rs: Affine = [cos * sx, sin * sx, -sin * sy, cos * sy, 0, 0]; // rotate · scale
    const cols = Math.max(1, e.columnCount ?? 1);
    const rows = Math.max(1, e.rowCount ?? 1);
    const cs = e.columnSpacing ?? 0;
    const rsp = e.rowSpacing ?? 0;
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) {
        if (i * rows + j >= MAX_ARRAY) break;
        // Instance origin = insert position + array offset along the rotated axes.
        const ox = e.position.x + cos * (i * cs) - sin * (j * rsp);
        const oy = e.position.y + sin * (i * cs) + cos * (j * rsp);
        // childTf = parent · translate(origin) · (rotate·scale) · translate(-base)
        const local: Affine = [rs[0], rs[1], rs[2], rs[3], ox - (rs[0] * base.x + rs[2] * base.y), oy - (rs[1] * base.x + rs[3] * base.y)];
        const childTf = compose(tf, local);
        for (const sub of block.entities) mergeGeometry(out, geometryFor(sub, childTf, blocks, depth + 1));
      }
    }
    return out;
  }

  if (entity.type === 'DIMENSION') {
    const out = emptyGeometry();
    if (depth > MAX_DEPTH) return out;
    const e = entity as IDimensionEntity;
    const block = e.block ? blocks[e.block] : undefined;
    if (!block?.entities?.length) return out;
    // Dimension graphics blocks are defined in world coordinates → pass tf through.
    for (const sub of block.entities) mergeGeometry(out, geometryFor(sub, tf, blocks, depth + 1));
    return out;
  }

  const text = leafText(entity);
  if (text) return { polylines: [], texts: [transformText(text, tf)], points: [] };

  if (entity.type === 'POINT') {
    const e = entity as IPointEntity;
    if (!e.position) return emptyGeometry();
    const [x, y] = apply(tf, e.position.x, e.position.y);
    return { polylines: [], texts: [], points: [{ x, y, layer: entity.layer ?? '0', color: resolveColor(entity) }] };
  }

  const local = leafPolylines(entity);
  if (!local) return emptyGeometry();
  const layer = entity.layer ?? '0';
  const color = resolveColor(entity);
  return { polylines: local.map((poly) => ({ pts: poly.map(([x, y]) => apply(tf, x, y)), layer, color })), texts: [], points: [] };
};

export const prepareDxf = (text: string): PreparedDxf => {
  const dxf = new DxfParser().parseSync(text);
  if (!dxf) throw new Error('Could not parse DXF.');

  const entities = dxf.entities ?? [];
  const blocks = dxf.blocks ?? {};
  const polylines: Vec2[][] = [];
  const polylineMeta: Array<{ layer: string; color: number | null }> = [];
  const textLabels: DxfText[] = [];
  const pointMarks: RichPoint[] = [];
  const skipped: Record<string, number> = {};
  let renderedCount = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  // Extract layer table (absent in minimal DXF files; safe to optional-chain).
  const dxfLayers: Record<string, DxfLayerDef> = {};
  const rawLayers = (dxf.tables as any)?.layer?.layers as Record<string, ILayer> | undefined ?? {};
  for (const [name, def] of Object.entries(rawLayers)) {
    dxfLayers[name] = { visible: def.visible !== false, color: def.color > 0 ? def.color : 0x808080 };
  }

  const trackBounds = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const entity of entities) {
    const geom = geometryFor(entity, IDENTITY, blocks, 0);
    let drew = false;
    for (const { pts, layer, color } of geom.polylines) {
      if (pts.length < 2) continue;
      polylines.push(pts);
      polylineMeta.push({ layer, color });
      drew = true;
      for (const [x, y] of pts) trackBounds(x, y);
    }
    for (const t of geom.texts) {
      textLabels.push(t);
      trackBounds(t.x, t.y);
      drew = true;
    }
    for (const pt of geom.points) {
      pointMarks.push(pt);
      trackBounds(pt.x, pt.y);
      drew = true;
    }
    if (drew) renderedCount++;
    else skipped[entity.type] = (skipped[entity.type] ?? 0) + 1;
  }

  // POINT entities carry no line work — draw each as a small "+" sized to the
  // whole drawing, so they read as markers at any reference scale. Generated
  // after bounds are known; the markers themselves are excluded from bounds.
  if (pointMarks.length > 0) {
    const diag = Math.hypot(maxX - minX, maxY - minY);
    const h = (diag > 1e-9 ? diag : 1) * POINT_MARKER_FRACTION;
    for (const pt of pointMarks) {
      polylines.push([[pt.x - h, pt.y], [pt.x + h, pt.y]]);
      polylineMeta.push({ layer: pt.layer, color: pt.color });
      polylines.push([[pt.x, pt.y - h], [pt.x, pt.y + h]]);
      polylineMeta.push({ layer: pt.layer, color: pt.color });
    }
  }

  const bounds =
    polylines.length > 0 || textLabels.length > 0
      ? { min: [minX, minY] as Vec2, max: [maxX, maxY] as Vec2 }
      : null;
  return { polylines, polylineMeta, textLabels, layers: dxfLayers, bounds, entityCount: entities.length, renderedCount, skipped };
};
