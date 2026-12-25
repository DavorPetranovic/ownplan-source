/**
 * Master-layout content emitter (P-layouts). A master is a 2D Space whose
 * canvas IS the paper page at 1:1 (model-mm ≡ paper-mm, page bottom-left at the
 * world origin). This module walks a master's SceneModel and emits its 2D
 * content — filled-region fills, edge linework (pen buckets, native arcs, line
 * types) and text annotations — into paper space, for all three consumers:
 * the on-screen sheet renderer (SVG chunks), the SVG exporter (same chunks)
 * and the PDF exporter (content-stream ops). One description, screen = print.
 *
 * Autotext is resolved through the caller-supplied `resolve` so `{{Layout
 * Name}}` / `{{Project Name}}` tokens on the master resolve per layout against
 * the HOST model's project info + layout context, not the master's own copy.
 */
import type { SceneModel, Sheet, PaperSize, Id } from '../types';
import { isArc, arcFromChord, tessellateEdgePoints, PAPER_ARC_TOL_MM } from '../geometry/arc';
import { distance } from '../geometry/vec2';
import { resolveAppearance } from '../appearance/resolve';
import { paperDashArray, lineCap } from '../appearance/lineType';
import { resolveTextStyle } from '../annotation/measure';
import { sheetTextResolver, type IssueTextContext } from './sheetText';
import { pdfPageText } from '../export/pdfText';
import { filledRegionRings } from '../model';
import { textAdvance, type TextFace } from '../text/fonts';
import { svgFaceAttrs } from './svgText';
import type { TextAnno } from '../types';
import { hasRuns, layoutNote, underlineOf, UNDERLINE_WEIGHT } from '../text/richText';
import { hasBox, hiddenTextBoxEdgeIds, noteFrameBoundary } from '../text/textBox';

const MM2PT = 72 / 25.4;
const fpt = (n: number) => (n * MM2PT).toFixed(2);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// WinAnsi bytes, like every PDF page string (pdfText.ts, G31).
const escapePdfText = pdfPageText;

const hexToRgb = (hex: string): [number, number, number] => {
  const h = hex.replace('#', '');
  const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const r = parseInt(n.slice(0, 2), 16) / 255;
  const g = parseInt(n.slice(2, 4), 16) / 255;
  const b = parseInt(n.slice(4, 6), 16) / 255;
  return [Number.isFinite(r) ? r : 0, Number.isFinite(g) ? g : 0, Number.isFinite(b) ? b : 0];
};

/**
 * Paper-space text heights are calibrated to the nominal 1:100 plot scale
 * (render/scene2d/textSize.ts, export/annoPrint.ts): a 'paper' style of 250
 * reads 2.5 mm on the printed sheet.
 */
const PAPER_TEXT_PLOT_SCALE = 100;

/**
 * Paper-mm height of a text note drawn on a 1:1 page (a sheet template, where
 * model-mm equal paper-mm). A 'paper' note prints at its paper size (style 250
 * gives 2.5 mm); a 'model' note keeps its real mm height. The template canvas
 * draws the same value (textWorldHeight at plan scale 1), so screen = print.
 */
export const pageTextHeight = (styleHeight: number, space: 'model' | 'paper' | undefined): number =>
  space === 'paper' ? styleHeight / PAPER_TEXT_PLOT_SCALE : styleHeight;

/** Text annotations of a model (the master's notes / titleblock labels). */
const textAnnos = (m: SceneModel): TextAnno[] =>
  Object.values(m.annotations).filter((a): a is TextAnno => a.kind === 'text');

/**
 * A master note's styled runs laid out in paper mm (Dev Note c99c9f83), autotext resolved per layout, each line centred as a plain master note's.
 * A text box (v112) wraps inside its outline, lines flush left as the canvas draws them; the page is 1:1, so model mm are the layout's paper mm.
 * Its outline is real edges: a framed one prints with the edge linework, an unframed one not at all.
 */
const masterLayout = (m: SceneModel, anno: TextAnno, resolve: (raw: string) => string) => {
  const ring = noteFrameBoundary(m, anno, 1);
  return layoutNote(m, anno, (h) => pageTextHeight(h, anno.space), resolve, ring ? { align: 'left', boundary: ring } : { align: 'center' });
};

/**
 * A master note with styled runs as SVG: one `<text>` per span from the left
 * end of its baseline, in the span's face, size and colour, an underline as a
 * line under it, the whole block turned with the note.
 */
const masterRunsSvg = (m: SceneModel, anno: TextAnno, fy: (y: number) => number, resolve: (raw: string) => string): string => {
  const layout = masterLayout(m, anno, resolve);
  const [cx, cy] = anno.position;
  const rot = anno.rotation ?? 0;
  // The spans sit in the note's frame: x right, y down from the note's position.
  const transform = `translate(${cx.toFixed(3)} ${fy(cy).toFixed(3)})${rot ? ` rotate(${((-rot * 180) / Math.PI).toFixed(3)})` : ''}`;
  const parts: string[] = [];
  for (const s of layout.spans) {
    parts.push(
      `<text x="${s.x.toFixed(3)}" y="${(-s.y).toFixed(3)}" font-size="${+s.height.toFixed(3)}" fill="${s.color}"${svgFaceAttrs(s.face)}>${esc(s.text)}</text>`,
    );
    if (s.underline) {
      const u = underlineOf(s);
      parts.push(
        `<line x1="${u.a[0].toFixed(3)}" y1="${(-u.a[1]).toFixed(3)}" x2="${u.b[0].toFixed(3)}" y2="${(-u.b[1]).toFixed(3)}" stroke="${s.color}" stroke-width="${+(s.height * UNDERLINE_WEIGHT).toFixed(3)}"/>`,
      );
    }
  }
  return `<g transform="${transform}">${parts.join('')}</g>`;
};

/** A master note with styled runs as PDF ops: each span in its own font, an underline stroked under it. */
const masterRunsPdf = (
  m: SceneModel,
  anno: TextAnno,
  resolve: (raw: string) => string,
  out: string[],
  fontRes?: (face: TextFace) => string,
): void => {
  const layout = masterLayout(m, anno, resolve);
  const rot = anno.rotation ?? 0;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const [cx, cy] = anno.position;
  const place = (x: number, y: number): [number, number] => [cx + x * cos - y * sin, cy + x * sin + y * cos];
  const lines: string[] = [];
  out.push('BT');
  for (const s of layout.spans) {
    const [r, g, b] = hexToRgb(s.color);
    const [px, py] = place(s.x, s.y);
    out.push(
      `${fontRes ? fontRes(s.face) : '/F1'} ${(s.height * MM2PT).toFixed(2)} Tf ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`,
      `${cos.toFixed(4)} ${sin.toFixed(4)} ${(-sin).toFixed(4)} ${cos.toFixed(4)} ${fpt(px)} ${fpt(py)} Tm`,
      `(${escapePdfText(s.text)}) Tj`,
    );
    if (s.underline) {
      const u = underlineOf(s);
      const [ax, ay] = place(u.a[0], u.a[1]);
      const [bx, by] = place(u.b[0], u.b[1]);
      lines.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG ${(s.height * UNDERLINE_WEIGHT * MM2PT).toFixed(3)} w ${fpt(ax)} ${fpt(ay)} m ${fpt(bx)} ${fpt(by)} l S`);
    }
  }
  out.push('ET', ...lines);
};

/**
 * A filled region's paint colour + opacity for the flat (non-hatched) pass.
 * `solid` paints its colour; patterned fills paint their background when given,
 * else the hatch colour knocked back — the hatch lines themselves are a later
 * polish, so the region still reads as a toned area everywhere it renders.
 */
const regionPaint = (m: SceneModel, fillId?: string): { color: string; opacity: number } | null => {
  const fill = fillId ? m.fills[fillId] : undefined;
  if (!fill) return null;
  const opacity = fill.opacity ?? 1;
  if (fill.pattern === 'solid') return { color: fill.color, opacity };
  if (fill.background) return { color: fill.background, opacity };
  return { color: fill.color, opacity: opacity * 0.3 };
};

/**
 * Emit a master's content as SVG chunks in page coordinates (paper-mm,
 * y-down: `y_svg = pageH - y_model`). Order: fills → edges → text.
 */
export const emitMasterSvg = (
  m: SceneModel,
  pageH: number,
  resolve: (raw: string) => string,
  chunks: string[],
): void => {
  const fy = (y: number) => pageH - y;

  // Filled-region fills (their outline edges are real edges — the bucket pass
  // below strokes them; here we only paint the interior, under the linework).
  for (const fr of Object.values(m.filledRegions)) {
    const paint = regionPaint(m, fr.fillId);
    if (!paint) continue;
    const { outer, holes } = filledRegionRings(m, fr.id, PAPER_ARC_TOL_MM);
    if (outer.length < 3) continue;
    let d = '';
    for (const ring of [outer, ...holes]) {
      ring.forEach((p, i) => {
        d += `${i === 0 ? 'M' : 'L'}${p[0].toFixed(3)} ${fy(p[1]).toFixed(3)}`;
      });
      d += 'Z';
    }
    chunks.push(
      `<path d="${d}" fill="${paint.color}" fill-opacity="${paint.opacity}" fill-rule="evenodd" stroke="none"/>`,
    );
  }

  // Edge linework: one <g> per resolved pen bucket, native SVG arcs (the
  // `sheetToSvg` plan pass at scale 1 — model-mm land directly in paper-mm).
  interface Bucket {
    color: string;
    weight: number;
    dash: string | null;
    cap: 'round' | 'butt';
    d: string[];
  }
  const buckets = new Map<string, Bucket>();
  const unframed = hiddenTextBoxEdgeIds(m); // an unframed text box's outline does not print
  for (const e of Object.values(m.edges)) {
    if (unframed.has(e.id)) continue;
    const a = resolveAppearance(m, e.id);
    if (a.hidden) continue;
    const key = `${a.color}|${a.weight}|${a.lineType.id}`;
    let b = buckets.get(key);
    if (!b) {
      const arr = paperDashArray(a.lineType, 1);
      b = { color: a.color, weight: a.weight, dash: arr ? arr.join(' ') : null, cap: lineCap(a.lineType), d: [] };
      buckets.set(key, b);
    }
    const [x1, y1] = e.start;
    const [x2, y2] = e.end;
    const g = isArc(e.sweep) ? arcFromChord(e.start, e.end, e.sweep) : null;
    if (g && distance(e.start, e.end) > 0) {
      const large = Math.abs(g.sweep) > Math.PI ? 1 : 0;
      const sf = g.sweep > 0 ? 0 : 1; // y-flip mirrors the sweep direction
      b.d.push(
        `M${x1.toFixed(3)} ${fy(y1).toFixed(3)}A${g.radius.toFixed(3)} ${g.radius.toFixed(3)} 0 ${large} ${sf} ${x2.toFixed(3)} ${fy(y2).toFixed(3)}`,
      );
    } else {
      b.d.push(`M${x1.toFixed(3)} ${fy(y1).toFixed(3)}L${x2.toFixed(3)} ${fy(y2).toFixed(3)}`);
    }
  }
  for (const b of buckets.values()) {
    const dash = b.dash ? ` stroke-dasharray="${b.dash}"` : '';
    const cap = b.dash && b.cap === 'round' ? ` stroke-linecap="round"` : '';
    chunks.push(
      `<g stroke="${b.color}" stroke-width="${b.weight}" fill="none"${dash}${cap}><path d="${b.d.join('')}"/></g>`,
    );
  }

  // Text annotations: centre-anchored at their position (matching the canvas),
  // height in paper-mm (pageTextHeight: 'paper' notes at their paper size,
  // 'model' notes at their mm height, which is paper-mm at 1:1), autotext
  // resolved per layout.
  for (const anno of textAnnos(m)) {
    if (hasRuns(anno) || hasBox(m, anno)) {
      chunks.push(masterRunsSvg(m, anno, fy, resolve));
      continue;
    }
    const st = resolveTextStyle(m, anno);
    const text = resolve(anno.text);
    const lines = text.split('\n');
    const [cx, cy] = anno.position;
    const h = pageTextHeight(st.height, anno.space);
    const lineH = h * 1.4;
    const rot = anno.rotation ?? 0;
    // Model CCW (y-up) appears CW after the y-flip; SVG rotate() is CW-on-screen
    // in the y-down frame, so the angle negates to keep the on-screen direction.
    const transform = rot ? ` transform="rotate(${((-rot * 180) / Math.PI).toFixed(3)} ${cx.toFixed(3)} ${fy(cy).toFixed(3)})"` : '';
    const y0 = fy(cy) - ((lines.length - 1) / 2) * lineH;
    const tspans = lines
      .map((ln, i) => `<tspan x="${cx.toFixed(3)}" y="${(y0 + i * lineH).toFixed(3)}">${esc(ln)}</tspan>`)
      .join('');
    chunks.push(
      `<text font-size="${+h.toFixed(3)}" fill="${st.color}" text-anchor="middle" dominant-baseline="central"${svgFaceAttrs(st)}${transform}>${tspans}</text>`,
    );
  }
};

/**
 * Emit a master's content as PDF content-stream ops (points, y-up — paper-mm
 * feed straight through `MM2PT`). Same order as the SVG pass. `fontRes` names
 * the page's font resource for a face (`/F1`); without it every note prints in
 * the `/F1` Helvetica. Each line centres on its AFM advance in the face it
 * prints with (fonts.ts textAdvance); rotation uses the text matrix.
 */
export const emitMasterPdf = (
  m: SceneModel,
  resolve: (raw: string) => string,
  out: string[],
  fontRes?: (face: TextFace) => string,
): void => {
  // Filled-region fills.
  for (const fr of Object.values(m.filledRegions)) {
    const paint = regionPaint(m, fr.fillId);
    if (!paint) continue;
    const { outer, holes } = filledRegionRings(m, fr.id, PAPER_ARC_TOL_MM);
    if (outer.length < 3) continue;
    const [r, g, b] = hexToRgb(paint.color);
    out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
    for (const ring of [outer, ...holes]) {
      ring.forEach((p, i) => out.push(`${fpt(p[0])} ${fpt(p[1])} ${i === 0 ? 'm' : 'l'}`));
      out.push('h');
    }
    out.push('f*');
  }

  // Edge linework: pen buckets, arcs tessellated (the pdf.ts plan pass at 1:1).
  // Line types bucket like the SVG pass, each bucket setting its own dash
  // (the same pattern pdf.ts writes for plan edges) and the last one reset.
  const buckets = new Map<string, { color: string; weight: number; dash: string; ops: string[] }>();
  const unframed = hiddenTextBoxEdgeIds(m);
  for (const e of Object.values(m.edges)) {
    if (unframed.has(e.id)) continue;
    const a = resolveAppearance(m, e.id);
    if (a.hidden) continue;
    const key = `${a.color}|${a.weight}|${a.lineType.id}`;
    let b = buckets.get(key);
    if (!b) {
      const arr = paperDashArray(a.lineType, 1);
      const dash = arr
        ? `[${arr.map((n) => (n * MM2PT).toFixed(3)).join(' ')}] 0 d ${lineCap(a.lineType) === 'round' ? 1 : 0} J`
        : '[] 0 d 0 J';
      b = { color: a.color, weight: a.weight, dash, ops: [] };
      buckets.set(key, b);
    }
    const chain = tessellateEdgePoints(e, PAPER_ARC_TOL_MM);
    let op = `${fpt(chain[0][0])} ${fpt(chain[0][1])} m`;
    for (let i = 1; i < chain.length; i++) op += ` ${fpt(chain[i][0])} ${fpt(chain[i][1])} l`;
    b.ops.push(op);
  }
  for (const b of buckets.values()) {
    const [r, g, bl] = hexToRgb(b.color);
    out.push(`${r.toFixed(3)} ${g.toFixed(3)} ${bl.toFixed(3)} RG`, `${(b.weight * MM2PT).toFixed(3)} w`, b.dash);
    out.push(...b.ops, 'S');
  }
  if (buckets.size) out.push('[] 0 d 0 J');

  // Text annotations.
  for (const anno of textAnnos(m)) {
    if (hasRuns(anno) || hasBox(m, anno)) {
      masterRunsPdf(m, anno, resolve, out, fontRes);
      continue;
    }
    const st = resolveTextStyle(m, anno);
    const text = resolve(anno.text);
    const lines = text.split('\n');
    const h = pageTextHeight(st.height, anno.space);
    const size = h * MM2PT;
    const lineH = h * 1.4;
    const [r, g, b] = hexToRgb(st.color);
    const rot = anno.rotation ?? 0;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const [cx, cy] = anno.position;
    // The face the note prints in: its style's when the page has that font, else regular Helvetica.
    const face: TextFace = fontRes ? st : {};
    out.push('BT', `${fontRes ? fontRes(st) : '/F1'} ${size.toFixed(2)} Tf`, `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
    lines.forEach((ln, i) => {
      // Centre on the line's advance and stack lines from the block's
      // vertical centre, in the rotated frame.
      const dx = -textAdvance(ln, face, h) / 2;
      const dy = ((lines.length - 1) / 2 - i) * lineH - h * 0.35;
      const px = cx + dx * cos - dy * sin;
      const py = cy + dx * sin + dy * cos;
      out.push(
        `${cos.toFixed(4)} ${sin.toFixed(4)} ${(-sin).toFixed(4)} ${cos.toFixed(4)} ${fpt(px)} ${fpt(py)} Tm`,
        `(${escapePdfText(ln)}) Tj`,
      );
    });
    out.push('ET');
  }
};

/**
 * The layout-context autotext tokens a sheet passes when rendering its master
 * (callers merge these into `resolveAutotext`'s `extra`). Kept in core so the
 * screen renderer, both exporters and tests agree on the vocabulary.
 */
export const layoutAutotextTokens = (args: {
  layoutName: string;
  layoutNumber: number | string;
  sheetSize: string;
  scale?: string;
}): Record<string, string> => ({
  'Layout Name': args.layoutName,
  'Layout Number': String(args.layoutNumber),
  'Sheet Size': args.sheetSize,
  Scale: args.scale ?? '',
});

/**
 * A resolved master reference handed to the sheet renderer / exporters: the
 * master Space's paper size + its model. Callers with store access build the
 * map (`Record<Id, MasterRef>`) — core stays store-free.
 */
export interface MasterRef {
  size: PaperSize;
  model: SceneModel;
}

/** The sheet's master, or null when unset / dangling (master deleted). */
export const sheetMaster = (sheet: Sheet, masters?: Record<Id, MasterRef>): MasterRef | null =>
  (sheet.masterId && masters?.[sheet.masterId]) || null;

/** Effective page size: the master's when assigned, else the sheet's own. */
export const effectiveSheetSize = (sheet: Sheet, masters?: Record<Id, MasterRef>): PaperSize =>
  sheetMaster(sheet, masters)?.size ?? sheet.size;

/**
 * The text resolver for one sheet: built-in sheet tokens ({{Sheet Number}},
 * {{Sheet Name}}, {{Scale}} = the first placed drawing's scale, ...), then
 * the sheet's and its groups' fields, the issue context, and project
 * information (DM-33, `sheetTextResolver`). `layoutNumber` is the sheet's
 * stored number (v71; `sheetNumberOf`); `issue` is the publish context
 * (absent on screen and in a draft export: issue tokens print blank).
 * `template` is the sheet's master model: the fields it declares print blank
 * until filled. The publish check leaves it out so an unfilled field still
 * reports as having no value.
 */
export const layoutResolver = (
  host: SceneModel,
  sheet: Sheet,
  layoutNumber: number | string,
  size: PaperSize,
  issue?: IssueTextContext,
  template?: SceneModel | null,
): ((raw: string) => string) => sheetTextResolver(host, sheet, size, { sheetNumber: layoutNumber, issue, template });
