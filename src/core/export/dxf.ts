/**
 * DXF writer (G28): a view in model space at 1:1 mm, or a sheet in paper
 * space at paper mm, from the same print primitives the SVG and PDF emitters
 * draw (dxfPrims.ts).
 *
 * Format: AutoCAD 2000 (AC1015) ASCII DXF. It is the oldest version that
 * keeps lineweights (group 370) and SOLID hatches, and AutoCAD, BricsCAD and
 * Archicad all read it. Entities:
 * - LWPOLYLINE for linework, with arc bulges for model arcs, a linetype per
 *   dash pattern (in drawing units) and the pen weight as the lineweight;
 * - HATCH (SOLID, even-odd polyline boundaries) for fills;
 * - TEXT for texts, the height being the cap height, with rotation and
 *   alignment. Characters outside ASCII are written as \U+XXXX escapes, the
 *   form AC1015 readers decode under the ANSI_1252 code page.
 * Colours: AC1015 has no true colour (group 420 came with AC1018), so each pen
 * colour is written as its nearest AutoCAD Color Index; near-black inks map
 * to colour 7 (black on paper, white on a dark screen).
 * Layers: the element's model layer, else a fallback per element kind.
 *
 * DWG is not written: there is no licence-clean DWG writer to build on.
 */
import type { SceneModel, Id, View, Sheet, PaperSize } from '../types';
import { scheduleDrawingPrintSet } from './annoPrint';
import { scheduleDrawingRect } from '../schedule/project';
import { PAPER_SIZES_MM } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { tessellateEdgePoints, PAPER_ARC_TOL_MM } from '../geometry/arc';
import { placeModelPointOnPaper, type PaperRect } from '../paper/scale';
import { view3dDrawing, VIEW3D_LINE_COLOR, VIEW3D_LINE_WEIGHT } from '../view/view3dDrawing';
import { viewScaleOf } from '../doc/viewSettings';
import { sheetMaster, effectiveSheetSize, type MasterRef } from '../layout/masterContent';
import {
  resolveDrawing,
  viewportBoundaryPaperRings,
  ringsPaperBounds,
  drawingTitleLine,
  titleLineIndex,
  TITLE_LINE_STEP,
  TITLE_LINE_OFFSET,
  DRAWING_TITLE_SIZE,
  titleStripRect,
  plainTitleStripLines,
  type SheetRenderOptions,
} from '../layout/drawings';
import { DXF_CAP_RATIO } from './svg';
import { drawingMarks, type PaperMarks } from '../layout/drawingMarks';
import { chainSegments } from '../geometry/chains';
import { viewDrawingPrims, underlayPrims, DXF_FALLBACK_LAYERS, type DrawingPrims, type DxfStroke, type DxfFill, type DxfLabel } from './dxfPrims';
import { clipFill, clipUnderlayFill, insideRings } from './dxfClip';
import { dxfFontFile, dxfStyleName } from '../text/fonts';

export { DXF_FALLBACK_LAYERS } from './dxfPrims';

/** A polyline in output units: dash lengths in drawing units. */
export interface DxfOutStroke extends Omit<DxfStroke, 'dash'> {
  dash: number[] | null;
}
/** A text in output units: `height` is the DXF cap height in drawing units. */
export type DxfOutText = DxfLabel;

/** Everything one DXF file holds, already placed in its space's units (mm). */
export interface DxfContent {
  space: 'model' | 'paper';
  strokes: DxfOutStroke[];
  fills: DxfFill[];
  texts: DxfOutText[];
  /** Paper space: the sheet size (mm) for the layout's limits. */
  paper?: { width: number; height: number };
}

// --- Encoding ------------------------------------------------------------

/** A number as DXF text: at most 6 decimals, no exponent, no negative zero. */
const num = (n: number): string => {
  if (!Number.isFinite(n)) return '0';
  const r = Math.round(n * 1e6) / 1e6;
  if (r === 0) return '0';
  return String(r);
};

/**
 * Text for a TEXT entity (AC1015, ANSI_1252): control characters dropped,
 * every character outside printable ASCII as \U+XXXX (UTF-16 units, so a
 * character beyond the BMP is its surrogate pair), and a literal "%%" doubled
 * up so it does not read as a control code.
 */
export const dxfEncodeText = (s: string): string => {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 32) continue;
    if (c < 127) out += s[i];
    else out += `\\U+${c.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return out.replace(/%%/g, '%%%%%%');
};

/** Characters a DXF symbol name cannot hold. */
const BAD_NAME = /[<>/\\":;?*|=,`]/g;
/**
 * A layer or linetype name DXF accepts: bad characters become "_", control
 * characters drop, and every character outside printable ASCII is written as
 * \U+XXXX (the file is ANSI_1252), as in {@link dxfEncodeText}.
 */
export const dxfSymbolName = (s: string): string => {
  const clean = s
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(BAD_NAME, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 255);
  let out = '';
  for (let i = 0; i < clean.length; i++) {
    const c = clean.charCodeAt(i);
    out += c < 127 ? clean[i] : `\\U+${c.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return out;
};

/** Lineweights DXF allows, in 1/100 mm. */
const LINEWEIGHTS = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];
/** A pen weight (mm) as the nearest DXF lineweight (1/100 mm). */
export const dxfLineweight = (mm: number): number => {
  const v = mm * 100;
  let best = LINEWEIGHTS[0];
  for (const w of LINEWEIGHTS) if (Math.abs(w - v) < Math.abs(best - v)) best = w;
  return best;
};

/** RGB of AutoCAD Color Index `i` (1..255): the standard palette's construction. */
export const aciRgb = (i: number): [number, number, number] => {
  const basic: Record<number, [number, number, number]> = {
    1: [255, 0, 0],
    2: [255, 255, 0],
    3: [0, 255, 0],
    4: [0, 255, 255],
    5: [0, 0, 255],
    6: [255, 0, 255],
    7: [255, 255, 255],
    8: [128, 128, 128],
    9: [192, 192, 192],
  };
  if (basic[i]) return basic[i];
  if (i >= 250) {
    const g = [51, 91, 132, 173, 214, 255][i - 250];
    return [g, g, g];
  }
  // 10..249: 24 hues 15 degrees apart; per hue five values, full then half saturation.
  const k = i - 10;
  const hue = Math.floor(k / 10) * 15;
  const j = k % 10;
  const v = [255, 204, 153, 127, 76][Math.floor(j / 2)];
  const s = j % 2 === 0 ? 1 : 0.5;
  const f = (n: number) => {
    const kk = (n + hue / 60) % 6;
    return Math.floor(v - v * s * Math.max(0, Math.min(kk, 4 - kk, 1)));
  };
  return [f(5), f(3), f(1)];
};

const parseHex = (hex: string): [number, number, number] | null => {
  let h = hex.trim().replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** A CSS hex colour as the nearest AutoCAD Color Index; dark inks are colour 7. */
const aciMemo = new Map<string, number>();
let palette: [number, number, number][] | null = null;
export const dxfAci = (hex: string): number => {
  const memo = aciMemo.get(hex);
  if (memo !== undefined) return memo;
  const v = nearestAci(hex);
  aciMemo.set(hex, v);
  return v;
};
const nearestAci = (hex: string): number => {
  palette ??= Array.from({ length: 256 }, (_, i) => (i ? aciRgb(i) : [0, 0, 0]));
  const rgb = parseHex(hex);
  if (!rgb) return 7;
  const [r, g, b] = rgb;
  // Black and white inks are colour 7, which follows the background.
  if (Math.max(r, g, b) < 80 || Math.min(r, g, b) > 240) return 7;
  let best = 7;
  let bestD = Infinity;
  for (let i = 1; i <= 255; i++) {
    if (i === 7) continue;
    const [cr, cg, cb] = palette[i];
    const d = (cr - r) ** 2 * 0.3 + (cg - g) ** 2 * 0.59 + (cb - b) ** 2 * 0.11;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
};

// --- Writer ------------------------------------------------------------------

/** Serialise placed content as an AC1015 DXF document. */
export const writeDxf = (c: DxfContent): string => {
  const out: string[] = [];
  const g = (code: number, v: string | number) => {
    out.push(String(code).padStart(3, ' '), typeof v === 'number' ? num(v) : v);
  };
  let next = 1;
  const H = () => (next++).toString(16).toUpperCase();
  const paper = c.space === 'paper';

  // Fixed objects first, so every reference is known before it is written.
  const hRoot = H();
  const hGroupDict = H();
  const hLayoutDict = H();
  const hPlotDict = H();
  const hPlaceholder = H();
  const t = {
    VPORT: H(),
    LTYPE: H(),
    LAYER: H(),
    STYLE: H(),
    VIEW: H(),
    UCS: H(),
    APPID: H(),
    DIMSTYLE: H(),
    BLOCK_RECORD: H(),
  };
  const hBrMs = H();
  const hBrPs = H();
  const hLayoutMs = H();
  const hLayoutPs = H();

  // Layers and linetypes, registered as the entities use them.
  const layers = new Map<string, string>(); // lower-case key -> name
  const layer = (raw: string): string => {
    const name = dxfSymbolName(raw) || '0';
    const key = name.toLowerCase();
    if (!layers.has(key)) layers.set(key, name);
    return layers.get(key)!;
  };
  layer('0');
  const ltypes = new Map<string, { name: string; pattern: number[] }>(); // pattern key -> def
  const ltNames = new Set(['byblock', 'bylayer', 'continuous']);
  const ltype = (dash: number[] | null, preferred?: string): string | null => {
    if (!dash || dash.length < 2) return null;
    const pattern = dash.map((d) => Math.max(0, d));
    if (pattern.every((d) => d === 0)) return null;
    const key = pattern.map(num).join(',');
    const have = ltypes.get(key);
    if (have) return have.name;
    let base = dxfSymbolName(preferred ?? '') || `Dash ${ltypes.size + 1}`;
    if (ltNames.has(base.toLowerCase())) base = `${base} ${ltypes.size + 1}`;
    let name = base;
    for (let i = 2; ltNames.has(name.toLowerCase()); i++) name = `${base} ${i}`;
    ltNames.add(name.toLowerCase());
    ltypes.set(key, { name, pattern });
    return name;
  };

  // Text styles, registered as the texts use them: one per face, by its name
  // ("Serif Bold"). A text without a face, or a regular Sans one, keeps
  // Standard (arial.ttf), so a drawing without styled fonts is unchanged.
  const styles = new Map<string, string>(); // name -> font file
  const textStyle = (tx: DxfOutText): string => {
    if (!tx.face) return 'Standard';
    const name = dxfStyleName(tx.face);
    if (name === 'Sans') return 'Standard';
    if (!styles.has(name)) styles.set(name, dxfFontFile(tx.face));
    return name;
  };

  // Extents of everything written.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const track = (p: Vec2) => {
    if (p[0] < minX) minX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] > maxY) maxY = p[1];
  };

  // ENTITIES, written to their own buffer.
  const ents: string[] = [];
  const e = (code: number, v: string | number) => {
    ents.push(String(code).padStart(3, ' '), typeof v === 'number' ? num(v) : v);
  };
  const owner = paper ? hBrPs : hBrMs;
  const head = (type: string, layerName: string, color: string, lt: string | null, weight: number | null, aci?: number) => {
    e(0, type);
    e(5, H());
    e(330, owner);
    e(100, 'AcDbEntity');
    if (paper) e(67, 1);
    e(8, layer(layerName));
    if (lt) e(6, lt);
    e(62, aci ?? dxfAci(color));
    if (weight !== null) e(370, dxfLineweight(weight));
  };

  // Fills first: a CAD draws in file order, so linework sits over its fill.
  const writeFill = (f: DxfFill): void => {
    const rings = f.rings.filter((r) => r.length >= 3);
    if (!rings.length) return;
    head('HATCH', f.layer, f.color, null, null, f.aci);
    e(100, 'AcDbHatch');
    e(10, 0);
    e(20, 0);
    e(30, 0);
    e(210, 0);
    e(220, 0);
    e(230, 1);
    e(2, 'SOLID');
    e(70, 1);
    e(71, 0);
    e(91, rings.length);
    rings.forEach((ring, i) => {
      e(92, i === 0 ? 3 : 2); // polyline path; the first is the external one
      e(72, 0);
      e(73, 1);
      e(93, ring.length);
      for (const p of ring) {
        track(p);
        e(10, p[0]);
        e(20, p[1]);
      }
      e(97, 0);
    });
    e(75, 0); // odd parity: holes stay empty
    e(76, 1);
    e(98, 0);
  };

  const writeStroke = (s: DxfOutStroke): void => {
    if (s.pts.length < 2) return;
    const lt = ltype(s.dash, s.lineTypeName);
    head('LWPOLYLINE', s.layer, s.color, lt, s.weight);
    e(100, 'AcDbPolyline');
    e(90, s.pts.length);
    e(70, (s.closed ? 1 : 0) | (lt ? 128 : 0));
    e(43, 0);
    s.pts.forEach((p, i) => {
      track(p);
      e(10, p[0]);
      e(20, p[1]);
      const b = s.bulges?.[i] ?? 0;
      if (b) e(42, b);
    });
  };

  const writeText = (tx: DxfOutText): void => {
    const text = dxfEncodeText(tx.text);
    if (!text.trim() || !(tx.height > 0)) return;
    track(tx.at);
    head('TEXT', tx.layer, tx.color, null, null);
    const h = tx.anchor === 'middle' ? 1 : tx.anchor === 'end' ? 2 : 0;
    const v = tx.valign === 'bottom' ? 1 : tx.valign === 'middle' ? 2 : tx.valign === 'top' ? 3 : 0;
    e(100, 'AcDbText');
    e(10, tx.at[0]);
    e(20, tx.at[1]);
    e(30, 0);
    e(40, tx.height);
    e(1, text);
    if (tx.rotation) e(50, (tx.rotation * 180) / Math.PI);
    e(7, textStyle(tx));
    if (h) e(72, h);
    if (h || v) {
      e(11, tx.at[0]);
      e(21, tx.at[1]);
      e(31, 0);
    }
    e(100, 'AcDbText');
    if (v) e(73, v);
  };

  // Entities by draw sequence (v106): a display order's units behind the
  // model first (seq < 0), then everything else (fills, then strokes, then
  // texts), then the units in front (seq > 0). Each sequence writes its
  // fills, strokes and texts in that order. Without a seq it is one group.
  const seqOf = (x: { seq?: number }): number => x.seq ?? 0;
  const seqs = [...new Set([...c.fills, ...c.strokes, ...c.texts].map(seqOf))].sort((a, b) => a - b);
  if (seqs.length === 0) seqs.push(0);
  for (const q of seqs) {
    for (const f of c.fills) if (seqOf(f) === q) writeFill(f);
    for (const s of c.strokes) if (seqOf(s) === q) writeStroke(s);
    for (const tx of c.texts) if (seqOf(tx) === q) writeText(tx);
  }

  if (!Number.isFinite(minX)) {
    minX = minY = 0;
    maxX = maxY = 0;
  }
  const pw = c.paper?.width ?? 420;
  const ph = c.paper?.height ?? 297;

  // HEADER (written last into place: it needs the handle seed).
  const blockHandles = { blkMs: H(), endMs: H(), blkPs: H(), endPs: H() };
  const tableEntryHandles = { vport: H(), style: H(), appid: H(), dimstyle: H(), byBlock: H(), byLayer: H(), continuous: H() };
  const layerHandles = [...layers.values()].map((n) => ({ n, h: H() }));
  const ltypeHandles = [...ltypes.values()].map((d) => ({ ...d, h: H() }));
  const styleHandles = [...styles].map(([n, file]) => ({ n, file, h: H() }));

  g(0, 'SECTION');
  g(2, 'HEADER');
  g(9, '$ACADVER');
  g(1, 'AC1015');
  g(9, '$DWGCODEPAGE');
  g(3, 'ANSI_1252');
  g(9, '$INSBASE');
  g(10, 0);
  g(20, 0);
  g(30, 0);
  g(9, paper ? '$PEXTMIN' : '$EXTMIN');
  g(10, minX);
  g(20, minY);
  g(30, 0);
  g(9, paper ? '$PEXTMAX' : '$EXTMAX');
  g(10, maxX);
  g(20, maxY);
  g(30, 0);
  g(9, '$LTSCALE');
  g(40, 1);
  g(9, '$PSLTSCALE');
  g(70, 0);
  g(9, '$TEXTSTYLE');
  g(7, 'Standard');
  g(9, '$CLAYER');
  g(8, '0');
  g(9, '$LUNITS');
  g(70, 2);
  g(9, '$INSUNITS');
  g(70, 4);
  g(9, '$MEASUREMENT');
  g(70, 1);
  g(9, '$LWDISPLAY');
  g(290, 1);
  g(9, '$TILEMODE');
  g(70, paper ? 0 : 1);
  g(9, '$PLIMMIN');
  g(10, 0);
  g(20, 0);
  g(9, '$PLIMMAX');
  g(10, pw);
  g(20, ph);
  g(9, '$HANDSEED');
  const seedAt = out.length;
  g(5, 'FFFF'); // replaced below
  g(0, 'ENDSEC');

  g(0, 'SECTION');
  g(2, 'CLASSES');
  g(0, 'ENDSEC');

  // TABLES
  g(0, 'SECTION');
  g(2, 'TABLES');
  const table = (name: keyof typeof t, count: number, extra?: () => void) => {
    g(0, 'TABLE');
    g(2, name);
    g(5, t[name]);
    g(330, 0);
    g(100, 'AcDbSymbolTable');
    g(70, count);
    extra?.();
  };
  const record = (type: string, handle: string, owner: keyof typeof t, subclass: string, name: string, handleCode = 5) => {
    g(0, type);
    g(handleCode, handle);
    g(330, t[owner]);
    g(100, 'AcDbSymbolTableRecord');
    g(100, subclass);
    g(2, name);
    g(70, 0);
  };

  table('VPORT', 1);
  record('VPORT', tableEntryHandles.vport, 'VPORT', 'AcDbViewportTableRecord', '*Active');
  g(10, 0);
  g(20, 0);
  g(11, 1);
  g(21, 1);
  g(12, paper ? pw / 2 : (minX + maxX) / 2);
  g(22, paper ? ph / 2 : (minY + maxY) / 2);
  g(13, 0);
  g(23, 0);
  g(14, 10);
  g(24, 10);
  g(15, 10);
  g(25, 10);
  g(16, 0);
  g(26, 0);
  g(36, 1);
  g(17, 0);
  g(27, 0);
  g(37, 0);
  g(40, Math.max(1, paper ? ph : (maxY - minY) * 1.1));
  g(41, paper ? pw / ph : Math.max(0.2, Math.min(5, (maxX - minX) / Math.max(1e-6, maxY - minY))));
  g(42, 50);
  g(43, 0);
  g(44, 0);
  g(50, 0);
  g(51, 0);
  g(71, 0);
  g(72, 1000);
  g(73, 1);
  g(74, 3);
  g(75, 0);
  g(76, 0);
  g(77, 0);
  g(78, 0);
  g(0, 'ENDTAB');

  table('LTYPE', 3 + ltypeHandles.length);
  const ltRecord = (h: string, name: string, desc: string, pattern: number[]) => {
    record('LTYPE', h, 'LTYPE', 'AcDbLinetypeTableRecord', name);
    g(3, desc);
    g(72, 65);
    g(73, pattern.length);
    g(40, pattern.reduce((a, b) => a + b, 0));
    pattern.forEach((d, i) => {
      g(49, i % 2 === 0 ? d : -d);
      g(74, 0);
    });
  };
  ltRecord(tableEntryHandles.byBlock, 'ByBlock', '', []);
  ltRecord(tableEntryHandles.byLayer, 'ByLayer', '', []);
  ltRecord(tableEntryHandles.continuous, 'Continuous', 'Solid line', []);
  for (const d of ltypeHandles) ltRecord(d.h, d.name, d.pattern.map(num).join(' '), d.pattern);
  g(0, 'ENDTAB');

  table('LAYER', layerHandles.length);
  for (const l of layerHandles) {
    record('LAYER', l.h, 'LAYER', 'AcDbLayerTableRecord', l.n);
    g(62, 7);
    g(6, 'Continuous');
    g(370, -3);
    g(390, hPlaceholder);
  }
  g(0, 'ENDTAB');

  table('STYLE', 1 + styleHandles.length);
  const styleRecord = (h: string, name: string, file: string) => {
    record('STYLE', h, 'STYLE', 'AcDbTextStyleTableRecord', name);
    g(40, 0);
    g(41, 1);
    g(50, 0);
    g(71, 0);
    g(42, 2.5);
    g(3, file);
    g(4, '');
  };
  styleRecord(tableEntryHandles.style, 'Standard', 'arial.ttf');
  for (const st of styleHandles) styleRecord(st.h, st.n, st.file);
  g(0, 'ENDTAB');

  table('VIEW', 0);
  g(0, 'ENDTAB');
  table('UCS', 0);
  g(0, 'ENDTAB');

  table('APPID', 1);
  record('APPID', tableEntryHandles.appid, 'APPID', 'AcDbRegAppTableRecord', 'ACAD');
  g(0, 'ENDTAB');

  table('DIMSTYLE', 1, () => {
    g(100, 'AcDbDimStyleTable');
    g(71, 0);
  });
  record('DIMSTYLE', tableEntryHandles.dimstyle, 'DIMSTYLE', 'AcDbDimStyleTableRecord', 'Standard', 105);
  g(0, 'ENDTAB');

  table('BLOCK_RECORD', 2);
  g(0, 'BLOCK_RECORD');
  g(5, hBrMs);
  g(330, t.BLOCK_RECORD);
  g(100, 'AcDbSymbolTableRecord');
  g(100, 'AcDbBlockTableRecord');
  g(2, '*Model_Space');
  g(340, hLayoutMs);
  g(0, 'BLOCK_RECORD');
  g(5, hBrPs);
  g(330, t.BLOCK_RECORD);
  g(100, 'AcDbSymbolTableRecord');
  g(100, 'AcDbBlockTableRecord');
  g(2, '*Paper_Space');
  g(340, hLayoutPs);
  g(0, 'ENDTAB');
  g(0, 'ENDSEC');

  // BLOCKS: the two layout blocks, empty (their entities live in ENTITIES).
  g(0, 'SECTION');
  g(2, 'BLOCKS');
  const block = (hb: string, he: string, br: string, name: string, ps: boolean) => {
    g(0, 'BLOCK');
    g(5, hb);
    g(330, br);
    g(100, 'AcDbEntity');
    if (ps) g(67, 1);
    g(8, '0');
    g(100, 'AcDbBlockBegin');
    g(2, name);
    g(70, 0);
    g(10, 0);
    g(20, 0);
    g(30, 0);
    g(3, name);
    g(1, '');
    g(0, 'ENDBLK');
    g(5, he);
    g(330, br);
    g(100, 'AcDbEntity');
    if (ps) g(67, 1);
    g(8, '0');
    g(100, 'AcDbBlockEnd');
  };
  block(blockHandles.blkMs, blockHandles.endMs, hBrMs, '*Model_Space', false);
  block(blockHandles.blkPs, blockHandles.endPs, hBrPs, '*Paper_Space', true);
  g(0, 'ENDSEC');

  g(0, 'SECTION');
  g(2, 'ENTITIES');
  // A loop, not a spread: a large drawing has more pairs than a call takes arguments.
  for (const s of ents) out.push(s);
  g(0, 'ENDSEC');

  // OBJECTS: the root dictionary, groups, layouts and the plot style placeholder.
  g(0, 'SECTION');
  g(2, 'OBJECTS');
  g(0, 'DICTIONARY');
  g(5, hRoot);
  g(330, 0);
  g(100, 'AcDbDictionary');
  g(281, 1);
  g(3, 'ACAD_GROUP');
  g(350, hGroupDict);
  g(3, 'ACAD_LAYOUT');
  g(350, hLayoutDict);
  g(3, 'ACAD_PLOTSTYLENAME');
  g(350, hPlotDict);
  g(0, 'DICTIONARY');
  g(5, hGroupDict);
  g(330, hRoot);
  g(100, 'AcDbDictionary');
  g(281, 1);
  g(0, 'DICTIONARY');
  g(5, hLayoutDict);
  g(330, hRoot);
  g(100, 'AcDbDictionary');
  g(281, 1);
  g(3, 'Layout1');
  g(350, hLayoutPs);
  g(3, 'Model');
  g(350, hLayoutMs);
  g(0, 'ACDBDICTIONARYWDFLT');
  g(5, hPlotDict);
  g(330, hRoot);
  g(100, 'AcDbDictionary');
  g(281, 1);
  g(3, 'Normal');
  g(350, hPlaceholder);
  g(100, 'AcDbDictionaryWithDefault');
  g(340, hPlaceholder);
  g(0, 'ACDBPLACEHOLDER');
  g(5, hPlaceholder);
  g(330, hPlotDict);
  const layout = (h: string, name: string, tab: number, br: string, w: number, hh: number, ext: [number, number, number, number]) => {
    g(0, 'LAYOUT');
    g(5, h);
    g(330, hLayoutDict);
    g(100, 'AcDbPlotSettings');
    g(1, '');
    g(2, 'none_device');
    g(4, '');
    g(6, '');
    g(40, 0);
    g(41, 0);
    g(42, 0);
    g(43, 0);
    g(44, w);
    g(45, hh);
    g(46, 0);
    g(47, 0);
    g(48, 0);
    g(49, 0);
    g(140, 0);
    g(141, 0);
    g(142, 1);
    g(143, 1);
    g(70, 688);
    g(72, 1);
    g(73, 0);
    g(74, tab === 0 ? 1 : 5);
    g(7, '');
    g(75, 16);
    g(147, 1);
    g(148, 0);
    g(149, 0);
    g(100, 'AcDbLayout');
    g(1, name);
    g(70, 1);
    g(71, tab);
    g(10, 0);
    g(20, 0);
    g(11, w);
    g(21, hh);
    g(12, 0);
    g(22, 0);
    g(32, 0);
    g(14, ext[0]);
    g(24, ext[1]);
    g(34, 0);
    g(15, ext[2]);
    g(25, ext[3]);
    g(35, 0);
    g(146, 0);
    g(13, 0);
    g(23, 0);
    g(33, 0);
    g(16, 1);
    g(26, 0);
    g(36, 0);
    g(17, 0);
    g(27, 1);
    g(37, 0);
    g(76, 0);
    g(330, br);
  };
  const ext: [number, number, number, number] = [minX, minY, maxX, maxY];
  layout(hLayoutMs, 'Model', 0, hBrMs, 420, 297, paper ? [0, 0, 0, 0] : ext);
  layout(hLayoutPs, 'Layout1', 1, hBrPs, pw, ph, paper ? ext : [0, 0, pw, ph]);
  g(0, 'ENDSEC');
  g(0, 'EOF');

  out[seedAt + 1] = H();
  return out.join('\n') + '\n';
};

// --- Placing primitives -------------------------------------------------------

/** Paper mm em height (as SVG and PDF print it) to a DXF cap height in output units. */
const capHeight = (em: number, unitsPerPaperMm: number): number => em * DXF_CAP_RATIO * unitsPerPaperMm;

/** A drawing's primitives at 1:1 in their own frame (model space). */
const primsToModelSpace = (p: DrawingPrims): Pick<DxfContent, 'strokes' | 'fills' | 'texts'> => ({
  strokes: p.strokes.map((s) => ({ ...s, dash: s.dash ? s.dash.map((d) => d * p.scale) : null })),
  fills: p.fills,
  texts: p.texts.map((t) => ({ ...t, height: capHeight(t.height, p.scale) })),
});

/** What {@link viewToDxf} needs beyond the model (the caller owns the HLR engine). */
export interface ViewDxfOptions {
  sectionBeyond?: Record<Id, Float32Array>;
  planCut?: boolean;
  planProjections?: Record<Id, Float32Array>;
  /** Each issued sheet's current revision, for a drawing index on the plan. */
  issueBySheet?: SheetRenderOptions['issueBySheet'];
}

/**
 * A plan, section or elevation view as a model-space DXF at 1:1 mm: the plan
 * in model coordinates, a section or elevation in its drawing plane (h, v).
 * Text heights and dash lengths are the printed ones at the view's scale.
 * Empty string for a 3D view or an empty drawing.
 */
export const viewToDxf = (m: SceneModel, view: View, opts: ViewDxfOptions = {}): string => {
  const prims = viewDrawingPrims(m, view, {
    sectionBeyond: opts.sectionBeyond,
    plan: { planCut: opts.planCut, planProjections: opts.planProjections, issueBySheet: opts.issueBySheet },
  });
  if (!prims) return '';
  return writeDxf({ space: 'model', ...primsToModelSpace(prims) });
};

// Clipping to a drawing's boundary on paper.

/** Parameters along a->b where it crosses a ring edge (0 < t < 1). */
const crossings = (a: Vec2, b: Vec2, rings: Vec2[][]): number[] => {
  const ts: number[] = [];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const c = ring[i];
      const d = ring[(i + 1) % ring.length];
      const ex = d[0] - c[0];
      const ey = d[1] - c[1];
      const den = dx * ey - dy * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / den;
      const u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / den;
      if (t > 1e-9 && t < 1 - 1e-9 && u >= 0 && u <= 1) ts.push(t);
    }
  return ts.sort((x, y) => x - y);
};

/** A polyline's pieces inside `rings` (even-odd); `whole` when nothing was cut away. */
export const clipPolyline = (pts: Vec2[], closed: boolean, rings: Vec2[][]): { pieces: Vec2[][]; whole: boolean } => {
  const path = closed ? [...pts, pts[0]] : pts;
  const pieces: Vec2[][] = [];
  let cur: Vec2[] | null = null;
  let whole = true;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i];
    const b = path[i + 1];
    const at = (t: number): Vec2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const ts = [0, ...crossings(a, b, rings), 1];
    if (ts.length > 2) whole = false;
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k];
      const t1 = ts[k + 1];
      if (t1 - t0 < 1e-12) continue;
      if (!insideRings(at((t0 + t1) / 2), rings)) {
        whole = false;
        cur = null;
        continue;
      }
      const p0 = at(t0);
      const p1 = at(t1);
      if (cur && Math.hypot(cur[cur.length - 1][0] - p0[0], cur[cur.length - 1][1] - p0[1]) < 1e-9) cur.push(p1);
      else {
        cur = [p0, p1];
        pieces.push(cur);
      }
    }
  }
  return { pieces, whole: whole && pieces.length > 0 };
};

/** A stroke's points (paper mm) with its arc spans tessellated at the paper tolerance (for clipping). */
const denseStroke = (s: DxfOutStroke): Vec2[] => {
  if (!s.bulges?.some((b) => b)) return s.pts;
  const n = s.closed ? s.pts.length : s.pts.length - 1;
  const outPts: Vec2[] = [s.pts[0]];
  for (let i = 0; i < n; i++) {
    const a = s.pts[i];
    const b = s.pts[(i + 1) % s.pts.length];
    const bulge = s.bulges[i] ?? 0;
    const seg = bulge ? tessellateEdgePoints({ start: a, end: b, sweep: 4 * Math.atan(bulge) }, PAPER_ARC_TOL_MM) : [a, b];
    outPts.push(...seg.slice(1));
  }
  if (s.closed) outPts.pop();
  return outPts;
};

const clipStroke = (s: DxfOutStroke, rings: Vec2[][]): DxfOutStroke[] => {
  const dense = denseStroke(s);
  const { pieces, whole } = clipPolyline(dense, !!s.closed, rings);
  if (whole) return [s];
  return pieces.map((pts) => ({ ...s, pts, closed: false, bulges: undefined }));
};

/** Draw sequence of a 2D drawing's underlays: before everything, so the drawing's own content paints over them. */
const UNDERLAY_SEQ = -1_000_000;

/** What {@link sheetToDxf} takes beyond the sheet renderers' options. */
export interface SheetDxfOptions extends SheetRenderOptions {
  masters?: Record<Id, MasterRef>;
  sectionBeyond?: Record<Id, Float32Array>;
}

/** Paper marks' lines, chained per pen into polylines on the Marks layer. */
const pushMarkLines = (out: DxfOutStroke[], lines: PaperMarks['lines']): void => {
  const byPen = new Map<string, { color: string; weight: number; segs: [Vec2, Vec2][] }>();
  for (const l of lines) {
    const key = `${l.color}|${l.weight}`;
    const b = byPen.get(key) ?? { color: l.color, weight: l.weight, segs: [] };
    b.segs.push([l.a, l.b]);
    byPen.set(key, b);
  }
  for (const b of byPen.values())
    for (const c of chainSegments(b.segs)) out.push({ layer: DXF_FALLBACK_LAYERS.marks, color: b.color, weight: b.weight, dash: null, pts: c.pts, closed: c.closed });
};

const FRAME_INK = '#94a3b8';
const TITLE_INK = '#64748b';
const BORDER_INK = '#1e293b';

const rectRing = (r: PaperRect): Vec2[] => [
  [r.x, r.y],
  [r.x + r.w, r.y],
  [r.x + r.w, r.y + r.h],
  [r.x, r.y + r.h],
];

/**
 * A sheet as a paper-space DXF at paper mm: the page border, every drawing
 * placed at its scale and clipped to its frame (or its crop), its frame and
 * its title line, and the plain title strip of a sheet without a template.
 * A template's own content is not written. Empty string for a missing sheet.
 */
export const sheetToDxf = (m: SceneModel, sheetId: Id, opts: SheetDxfOptions = {}): string => {
  const sheet: Sheet | undefined = m.sheets[sheetId];
  if (!sheet) return '';
  const size: PaperSize = effectiveSheetSize(sheet, opts.masters);
  const page = PAPER_SIZES_MM[size];
  const L = DXF_FALLBACK_LAYERS;
  const content: DxfContent = { space: 'paper', strokes: [], fills: [], texts: [], paper: page };
  const pen = (color: string, weight: number) => ({ color, weight, dash: null });

  if (sheet.pageBorder !== false) content.strokes.push({ layer: L.frame, ...pen(BORDER_INK, 0.4), pts: rectRing({ x: 0, y: 0, w: page.width, h: page.height }), closed: true });

  for (const vp of Object.values(sheet.viewports)) {
    // A schedule (v111): its frame and table in paper mm (svg.ts / pdf.ts parity).
    if (vp.scheduleId) {
      const set = scheduleDrawingPrintSet(m, vp, opts.issueBySheet, sheet, ' - ');
      if (!set) continue;
      content.strokes.push({ layer: L.frame, ...pen(FRAME_INK, 0.3), pts: rectRing(scheduleDrawingRect(m, vp)), closed: true });
      for (const l of set.lines) content.strokes.push({ layer: L.annotation, ...pen(l.color, l.weight), pts: [l.a, l.b], closed: false });
      for (const t of set.texts)
        content.texts.push({ layer: L.annotation, color: t.color, at: t.at, text: t.text, height: capHeight(t.height, 1), anchor: t.anchor, ...(t.face ? { face: t.face } : {}) });
      continue;
    }
    const d = resolveDrawing(m, sheet, vp, opts.items);
    if (!d) continue;
    const r = d.into.rect;
    const prims = viewDrawingPrims(d.model, d.view, {
      sectionBeyond: opts.sectionBeyond,
      plan: { planCut: opts.planCut, planProjections: opts.planProjections, issueBySheet: opts.issueBySheet },
      originOverride: d.into.origin ?? undefined,
      frame: r,
    });
    const boundary = (d.origin ? viewportBoundaryPaperRings(d.model, d.view, vp, d.origin) : null) ?? [rectRing(r)];
    // Frame: the crop boundary when cropped, else the placed rectangle.
    for (const ring of boundary) if (ring.length >= 3) content.strokes.push({ layer: L.frame, ...pen(FRAME_INK, 0.3), pts: ring, closed: true });
    if (!prims) {
      // A 3D view (G22): its visible edges from the saved camera, centred in
      // the frame and clipped to it, as svg.ts and pdf.ts print them.
      // Printed as a picture (v129) it leaves its frame and title: a DXF holds no image.
      if (d.view.kind === '3d' && !vp.picture) {
        const v3 = view3dDrawing(d.model, d.view, r, opts.view3d?.[d.view.id]);
        if (v3) {
          const s3 = viewScaleOf(d.view, d.model);
          for (const [a, b] of v3.segments) {
            const seg: DxfOutStroke = {
              layer: L.projection,
              ...pen(VIEW3D_LINE_COLOR, VIEW3D_LINE_WEIGHT),
              pts: [placeModelPointOnPaper(a, v3.origin, s3, r), placeModelPointOnPaper(b, v3.origin, s3, r)],
              closed: false,
            };
            content.strokes.push(...clipStroke(seg, boundary));
          }
        }
      }
    } else {
      const scale = prims.scale;
      const place = (p: Vec2): Vec2 => placeModelPointOnPaper(p, prims.origin, scale, r);
      const strokes = [...prims.strokes];
      const texts = [...prims.texts];
      if (d.item && d.origin) {
        // Vector underlays sit in the drawing's frame, under it: their sequence goes first and
        // writeDxf writes a sequence's fills, strokes, texts in turn (PDF paint order kept).
        for (const u of d.item.underlays) {
          // Loops, not spreads: a survey underlay can hold more lines than a call takes arguments.
          const up = underlayPrims(u, scale);
          for (const f of up.fills) content.fills.push(...clipUnderlayFill({ ...f, rings: f.rings.map((ring) => ring.map(place)), seq: UNDERLAY_SEQ }, boundary));
          for (const s of up.strokes) strokes.push({ ...s, seq: UNDERLAY_SEQ });
          for (const t of up.texts) texts.push({ ...t, seq: UNDERLAY_SEQ });
        }
      }
      for (const f of prims.fills) content.fills.push(...clipFill({ ...f, rings: f.rings.map((ring) => ring.map(place)) }, boundary));
      for (const s of strokes) {
        const placed: DxfOutStroke = { ...s, pts: s.pts.map(place) };
        content.strokes.push(...clipStroke(placed, boundary));
      }
      for (const t of texts) {
        const at = place(t.at);
        if (insideRings(at, boundary)) content.texts.push({ ...t, at, height: capHeight(t.height, 1) });
      }
    }
    // Scale bar and north point (G20), over the frame and unclipped, as the SVG draws them.
    const marks = drawingMarks(m, sheet, vp, opts.items);
    for (const f of marks.fills) content.fills.push({ layer: L.marks, color: f.color, rings: [f.ring] });
    pushMarkLines(content.strokes, marks.lines);
    for (const t of marks.texts) content.texts.push({ layer: L.marks, color: t.color, at: t.at, text: t.text, height: capHeight(t.height, 1), anchor: t.anchor });
    const title = drawingTitleLine(m, sheet, vp, opts.items, ' - ', size); // ASCII, as the PDF prints it
    if (title) {
      const bb = ringsPaperBounds(boundary);
      const dy = TITLE_LINE_STEP * titleLineIndex(m, sheet, vp);
      content.texts.push({ layer: L.title, color: TITLE_INK, at: [bb.min[0] + 1, bb.min[1] - TITLE_LINE_OFFSET - dy], text: title, height: capHeight(DRAWING_TITLE_SIZE, 1), anchor: 'start' });
    }
  }

  if (!sheetMaster(sheet, opts.masters)) {
    const strip = titleStripRect(page, sheet);
    content.strokes.push({ layer: L.title, ...pen(BORDER_INK, 0.4), pts: rectRing(strip), closed: true });
    // The strip lines are laid out from the strip's top edge downward (y-down in SVG).
    for (const l of plainTitleStripLines(m, sheet, opts.issueBySheet?.[sheet.id] ?? opts.issue))
      content.texts.push({ layer: L.title, color: l.heading ? BORDER_INK : TITLE_INK, at: [strip.x + 4, strip.y + strip.h - l.y], text: l.text, height: capHeight(l.size, 1), anchor: 'start' });
  }
  return writeDxf(content);
};

/** A DXF file name from a sheet number and name, or a view name. */
export const dxfFileName = (...parts: string[]): string => `${parts.map((p) => p.trim()).filter(Boolean).join(' ').replace(BAD_NAME, '_') || 'drawing'}.dxf`;
