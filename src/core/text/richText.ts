import type { Id, SceneModel, TextAnno, TextRun, TextStyle } from '../types';
import type { Vec2 } from '../geometry/vec2';
import { resolveTextStyle } from '../annotation/measure';
import { resolveAutotext } from '../annotation/autotext';
import { textAdvance, type TextFace } from './fonts';
import { rowInterval, TEXT_BOX_INSET } from './textBox';

/**
 * Styled text in a note (Dev Note c99c9f83, 2026-12-06): a note's words as runs,
 * each with its own text style plus bold / italic / underline / colour, laid out
 * once here and drawn from the result by the canvas, the PDF, the SVG and the DXF.
 *
 * The layout is in the note's own frame: origin at the note's position, x to the
 * right, y up, before the note's rotation; lengths in the unit `height` maps a
 * style's text height to (paper mm for print, world mm on the canvas). The block
 * is centred on the origin both ways, as a one-style note has always been drawn
 * on screen (troika anchorX center, anchorY middle). Its lines start at the
 * block's left edge (`align: 'left'`, troika's default textAlign, the canvas and
 * plan print) or are each centred on x = 0 (`align: 'center'`, a master note).
 */

/** One piece of a line drawn in one face, size and colour. */
export interface TextSpanLayout {
  text: string;
  face: TextFace;
  /** Glyph height (the font size), in the layout unit. */
  height: number;
  color: string;
  underline: boolean;
  /** Left end of the span's baseline, note frame. */
  x: number;
  /** Baseline, note frame. */
  y: number;
  /** Advance width of the span. */
  width: number;
}

export interface TextLineLayout {
  /** The line's advance width. */
  width: number;
  /** The line's tallest glyph height. */
  height: number;
  /** Top and bottom of the line's band (1.2 x its tallest glyph), note frame. */
  top: number;
  bottom: number;
}

export interface NoteLayout {
  spans: TextSpanLayout[];
  lines: TextLineLayout[];
  /** Half width and half height of the block (widest line, all lines; a box's ring and its text). */
  half: [number, number];
  /** Centre of the block in the note frame ([0, 0] for a free note). */
  centre: [number, number];
  /** Bounding box of the laid-out text alone, note frame. */
  textMin: [number, number];
  textMax: [number, number];
  /** A text box's lines run below its boundary. */
  overflow: boolean;
}

/** Line pitch as a share of a line's tallest glyph (the master and the box estimates use it). */
export const LINE_PITCH = 1.2;
/** Baseline below a line's centre, as a share of its tallest glyph (masterContent's offset). */
export const BASELINE_DROP = 0.35;

/** Whether a note draws as styled text (it has runs). */
export const hasRuns = (a: Pick<TextAnno, 'runs'>): boolean => !!a.runs && a.runs.length > 0;

/** The note's runs, or its whole text as one run. */
export const noteRuns = (a: Pick<TextAnno, 'runs' | 'text'>): TextRun[] => (hasRuns(a) ? a.runs! : [{ text: a.text }]);

/** The plain text of runs (what `TextAnno.text` holds alongside them). */
export const runsText = (runs: readonly TextRun[]): string => runs.map((r) => r.text).join('');

/** The text style a run draws with: its own style, else the note's (with the note's height override). */
export const runStyle = (m: SceneModel, anno: TextAnno, run: TextRun): TextStyle =>
  run.styleId && m.textStyles[run.styleId] ? m.textStyles[run.styleId] : resolveTextStyle(m, anno);

/** A run's face: its style's font, its own weight and slant over the style's. */
export const runFace = (st: TextStyle, run: TextRun): TextFace => ({
  ...(st.font ? { font: st.font } : {}),
  ...((run.bold ?? st.bold) ? { bold: true } : {}),
  ...((run.italic ?? st.italic) ? { italic: true } : {}),
});

/**
 * Lay a note out. `height` maps a style's text height (model mm) to the layout
 * unit; `resolveText` turns a run's raw text into what prints (autotext), the
 * model's project fields by default; `opts.align` lines up the lines (left by default).
 */
export const layoutNote = (
  m: SceneModel,
  anno: TextAnno,
  height: (styleHeightMm: number) => number,
  resolveText: (raw: string) => string = (raw) => resolveAutotext(m, raw),
  opts: { align?: 'left' | 'center'; boundary?: Vec2[] } = {},
): NoteLayout => {
  // Split the runs at line breaks into lines of pieces.
  const rows: Piece[][] = [[]];
  const base = resolveTextStyle(m, anno);
  for (const run of noteRuns(anno)) {
    const st = runStyle(m, anno, run);
    const piece = {
      face: runFace(st, run),
      height: height(st.height),
      color: run.color ?? st.color,
      underline: !!run.underline,
    };
    resolveText(run.text)
      .split('\n')
      .forEach((part, i) => {
        if (i > 0) rows.push([]);
        if (part) rows[rows.length - 1].push({ ...piece, text: part });
      });
  }
  const emptyH = height(base.height);
  if (opts.boundary && opts.boundary.length >= 3) return layoutBox(rows, emptyH, opts.boundary, opts.align === 'center');
  const measured = rows.map((pieces) => {
    const h = pieces.length ? Math.max(...pieces.map((p) => p.height)) : emptyH;
    const widths = pieces.map((p) => textAdvance(p.text, p.face, p.height));
    return { pieces, widths, width: widths.reduce((a, b) => a + b, 0), height: h };
  });
  const total = measured.reduce((a, r) => a + r.height * LINE_PITCH, 0);
  const widest = Math.max(textAdvance('n', {}, emptyH), ...measured.map((r) => r.width));
  const centred = opts.align === 'center';
  const spans: TextSpanLayout[] = [];
  const lines: TextLineLayout[] = [];
  let top = total / 2;
  for (const r of measured) {
    const pitch = r.height * LINE_PITCH;
    const centre = top - pitch / 2;
    const baseline = centre - r.height * BASELINE_DROP;
    let x = centred ? -r.width / 2 : -widest / 2;
    r.pieces.forEach((p, i) => {
      spans.push({ ...p, x, y: baseline, width: r.widths[i] });
      x += r.widths[i];
    });
    lines.push({ width: r.width, height: r.height, top, bottom: top - pitch });
    top -= pitch;
  }
  const half: [number, number] = [widest / 2, total / 2];
  return { spans, lines, half, centre: [0, 0], textMin: [-half[0], -half[1]], textMax: [half[0], half[1]], overflow: false };
};

type Piece = { text: string; face: TextFace; height: number; color: string; underline: boolean };
/** A piece of a word or a gap: its source piece, its text and advance. */
type Frag = { src: Piece; text: string; width: number };
/** A word (no break inside) or the spaces between words. */
type Token = { frags: Frag[]; width: number; height: number; space: boolean };

const tokenize = (pieces: Piece[]): Token[] => {
  const out: Token[] = [];
  for (const p of pieces) {
    for (const text of p.text.match(/\s+|\S+/g) ?? []) {
      const space = /^\s/.test(text);
      const frag = { src: p, text, width: textAdvance(text, p.face, p.height) };
      const last = out[out.length - 1];
      if (last && last.space === space) {
        last.frags.push(frag);
        last.width += frag.width;
        last.height = Math.max(last.height, p.height);
      } else out.push({ frags: [frag], width: frag.width, height: p.height, space });
    }
  }
  return out;
};

/** Split a token at character level: the longest head that fits `room` (at least one character). */
const splitToken = (t: Token, room: number): [Token, Token | null] => {
  const head: Frag[] = [];
  let w = 0;
  for (let fi = 0; fi < t.frags.length; fi++) {
    const f = t.frags[fi];
    const chars = [...f.text];
    for (let ci = 0; ci < chars.length; ci++) {
      const cw = textAdvance(chars[ci], f.src.face, f.src.height);
      if (w + cw > room + 1e-9 && (w > 0 || fi > 0 || ci > 0)) {
        const restText = chars.slice(ci).join('');
        const restFrags = [{ src: f.src, text: restText, width: textAdvance(restText, f.src.face, f.src.height) }, ...t.frags.slice(fi + 1)];
        const pre = chars.slice(0, ci).join('');
        if (pre) head.push({ src: f.src, text: pre, width: textAdvance(pre, f.src.face, f.src.height) });
        const mk = (frags: Frag[]): Token => ({
          frags,
          width: frags.reduce((a, x) => a + x.width, 0),
          height: Math.max(...frags.map((x) => x.src.height)),
          space: false,
        });
        return [mk(head), mk(restFrags)];
      }
      w += cw;
    }
    head.push(f);
  }
  return [t, null];
};

/** Lay rows out inside a boundary ring (note frame, layout units): see the WRAP rules in the docs above. */
const layoutBox = (rows: Piece[][], baseH: number, ring: Vec2[], centred: boolean): NoteLayout => {
  const inset = TEXT_BOX_INSET * baseH;
  let rx0 = Infinity;
  let rx1 = -Infinity;
  let ry0 = Infinity;
  let ry1 = -Infinity;
  for (const [x, y] of ring) {
    rx0 = Math.min(rx0, x);
    rx1 = Math.max(rx1, x);
    ry0 = Math.min(ry0, y);
    ry1 = Math.max(ry1, y);
  }
  const shrink = (iv: [number, number]): [number, number] => [iv[0] + inset, iv[1] - inset];
  let lastInside: [number, number] | null = null;
  let overflow = false;
  /** The row a line of height h at `top` may fill; `inside` = its band is inside the ring. */
  const intervalAt = (top: number, h: number): { iv: [number, number]; inside: boolean } | null => {
    const bottom = top - h * LINE_PITCH;
    if (bottom >= ry0 - 1e-9) {
      const iv = rowInterval(ring, top, bottom);
      if (iv && iv[1] - iv[0] > 2 * inset) return { iv: shrink(iv), inside: true };
      if (!lastInside) return null; // nothing fitted yet: the caller steps down
    }
    return { iv: lastInside ?? shrink([rx0, rx1]), inside: false };
  };
  const spans: TextSpanLayout[] = [];
  const lines: TextLineLayout[] = [];
  let top = ry1 - inset;
  const emit = (toks: Token[], h: number, iv: [number, number]) => {
    while (toks.length > 1 && toks[toks.length - 1].space) toks.pop(); // trailing spaces never count
    const width = toks.reduce((a, t) => a + t.width, 0);
    const pitch = h * LINE_PITCH;
    const baseline = top - pitch / 2 - h * BASELINE_DROP;
    let x = centred ? (iv[0] + iv[1]) / 2 - width / 2 : iv[0];
    for (const t of toks)
      for (const f of t.frags) {
        const prev = spans[spans.length - 1];
        if (prev && prev.y === baseline && (prev as SpanSrc)._src === f.src && Math.abs(prev.x + prev.width - x) < 1e-9) {
          prev.text += f.text;
          prev.width += f.width;
        } else {
          const { text: _t, ...look } = f.src;
          const s: SpanSrc = { ...look, text: f.text, x, y: baseline, width: f.width, _src: f.src };
          spans.push(s);
        }
        x += f.width;
      }
    if (top - pitch < ry0 - 1e-9) overflow = true;
    lines.push({ width, height: h, top, bottom: top - pitch });
    top -= pitch;
  };
  /**
   * The row a line of height h fills. Once a line has fitted, lines follow one
   * pitch apart. Before that (a pointed top) it steps down past rows too narrow
   * for `need`; reaching the bottom, it takes the widest inside row it passed.
   */
  const placeLine = (h: number, need: number): [number, number] => {
    if (lastInside) {
      const r = intervalAt(top, h)!; // never null once a line fitted
      if (r.inside) lastInside = r.iv;
      return r.iv;
    }
    let best: { top: number; iv: [number, number] } | null = null;
    for (let guard = 0; guard < 400; guard++) {
      const r = intervalAt(top, h);
      if (r && !r.inside) break; // the band left the ring
      if (r) {
        if (r.iv[1] - r.iv[0] >= need - 1e-9) return (lastInside = r.iv);
        if (!best || r.iv[1] - r.iv[0] > best.iv[1] - best.iv[0]) best = { top, iv: r.iv };
      }
      if (top - h * LINE_PITCH < ry0) break;
      top -= h * LINE_PITCH * 0.25;
    }
    if (!best) return shrink([rx0, rx1]);
    top = best.top;
    return (lastInside = best.iv);
  };
  for (const row of rows) {
    const queue = tokenize(row);
    if (!queue.length) {
      placeLine(baseH, 0);
      emit([], baseH, lastInside ?? shrink([rx0, rx1]));
      continue;
    }
    let first = true;
    while (queue.length) {
      if (!first) while (queue.length && queue[0].space) queue.shift();
      if (!queue.length) break;
      first = false;
      let h = queue[0].height;
      // Step down past rows too narrow for the first word (a box's pointed top).
      let iv = placeLine(h, Math.min(queue[0].width, rx1 - rx0 - 2 * inset));
      const line: Token[] = [];
      let w = 0; // width up to the last word
      let wAll = 0; // width including trailing spaces
      while (queue.length) {
        const t = queue[0];
        if (t.space) {
          line.push(queue.shift()!);
          wAll += t.width;
          continue;
        }
        // A taller word deepens the band: re-check the row it may fill.
        const rT = t.height > h ? intervalAt(top, t.height) : null;
        const ivT = rT ? rT.iv : iv;
        if (wAll + t.width <= ivT[1] - ivT[0] + 1e-9) {
          if (t.height > h) {
            h = t.height;
            iv = ivT;
            if (rT?.inside) lastInside = rT.iv;
          }
          line.push(queue.shift()!);
          wAll += t.width;
          w = wAll;
          continue;
        }
        if (w === 0) {
          // A word wider than an empty line: break it at characters.
          const [head, rest] = splitToken(t, ivT[1] - ivT[0] - wAll);
          queue.shift();
          if (rest) queue.unshift(rest);
          line.push(head);
          if (head.height > h) [h, iv] = [head.height, ivT];
          wAll += head.width;
          w = wAll;
        }
        break;
      }
      emit(line, h, iv);
    }
  }
  // Bounding boxes: the text alone, then with the ring.
  let tx0 = Infinity;
  let tx1 = -Infinity;
  let ty0 = Infinity;
  let ty1 = -Infinity;
  for (const s of spans) {
    tx0 = Math.min(tx0, s.x);
    tx1 = Math.max(tx1, s.x + s.width);
  }
  for (const l of lines) {
    ty0 = Math.min(ty0, l.bottom);
    ty1 = Math.max(ty1, l.top);
  }
  if (!Number.isFinite(tx0)) [tx0, tx1] = [(rx0 + rx1) / 2, (rx0 + rx1) / 2];
  if (!Number.isFinite(ty0)) [ty0, ty1] = [ry1, ry1];
  const x0 = Math.min(rx0, tx0);
  const x1 = Math.max(rx1, tx1);
  const y0 = Math.min(ry0, ty0);
  const y1 = Math.max(ry1, ty1);
  for (const s of spans) delete (s as SpanSrc)._src;
  return {
    spans,
    lines,
    half: [(x1 - x0) / 2, (y1 - y0) / 2],
    centre: [(x0 + x1) / 2, (y0 + y1) / 2],
    textMin: [tx0, ty0],
    textMax: [tx1, ty1],
    overflow,
  };
};

type SpanSrc = TextSpanLayout & { _src?: Piece };

/** Underline of a span: from its left end to its right, a little under the baseline. */
export const underlineOf = (s: TextSpanLayout): { a: [number, number]; b: [number, number] } => {
  const y = s.y - s.height * 0.12;
  return { a: [s.x, y], b: [s.x + s.width, y] };
};

/** Stroke weight of an underline as a share of its glyph height. */
export const UNDERLINE_WEIGHT = 0.06;

/**
 * Replace the text of the runs over [from, to) with styled pieces: the edit the
 * note editor makes when B / I / U, a colour or a style is applied to a selection.
 * `patch` is merged into every run piece in the range; a key set to undefined
 * clears it. Adjacent runs that end up alike are merged.
 */
export const styleRange = (runs: readonly TextRun[], from: number, to: number, patch: Partial<Omit<TextRun, 'text'>>): TextRun[] => {
  const out: TextRun[] = [];
  let at = 0;
  for (const r of runs) {
    const start = at;
    const end = at + r.text.length;
    at = end;
    const a = Math.max(start, from);
    const b = Math.min(end, to);
    if (a >= b) {
      out.push(r);
      continue;
    }
    if (a > start) out.push({ ...r, text: r.text.slice(0, a - start) });
    out.push(clean({ ...r, ...patch, text: r.text.slice(a - start, b - start) }));
    if (b < end) out.push({ ...r, text: r.text.slice(b - start) });
  }
  return mergeRuns(out);
};

/** The `{{...}}` field references of a text, as [start, end) offsets. */
const fieldTokens = (text: string): [number, number][] => {
  const out: [number, number][] = [];
  const re = /\{\{[^}]+\}\}/g; // autotext's TOKEN
  for (let mt = re.exec(text); mt; mt = re.exec(text)) out.push([mt.index, mt.index + mt[0].length]);
  return out;
};

/**
 * Widen [from, to) so neither end falls inside a `{{...}}` field reference: a
 * field split across runs would print raw, since autotext resolves run by run.
 * Use it on a selection before {@link styleRange}.
 */
export const snapRangeToFields = (text: string, from: number, to: number): [number, number] => {
  let a = Math.min(from, to);
  let b = Math.max(from, to);
  for (const [s, e] of fieldTokens(text)) {
    if (a > s && a < e) a = s;
    if (b > s && b < e) b = e;
  }
  return [a, b];
};

const KEYS: (keyof Omit<TextRun, 'text'>)[] = ['styleId', 'bold', 'italic', 'underline', 'color'];

/**
 * Drop unset keys so equal runs compare equal: undefined, an empty value and a
 * false underline. A false bold or italic stays: it turns off a bold or italic style.
 */
const clean = (r: TextRun): TextRun => {
  const out: TextRun = { text: r.text };
  for (const k of KEYS) {
    const v = r[k];
    if (v === undefined || v === '' || (v === false && k !== 'bold' && k !== 'italic')) continue;
    (out as unknown as Record<string, unknown>)[k] = v;
  }
  return out;
};

const sameLook = (a: TextRun, b: TextRun): boolean => KEYS.every((k) => (a[k] ?? undefined) === (b[k] ?? undefined));

/** Merge neighbouring runs that look the same and drop empty ones. */
export const mergeRuns = (runs: readonly TextRun[]): TextRun[] => {
  const out: TextRun[] = [];
  for (const raw of runs) {
    const r = clean(raw);
    if (!r.text) continue;
    const last = out[out.length - 1];
    if (last && sameLook(last, r)) out[out.length - 1] = { ...last, text: last.text + r.text };
    else out.push(r);
  }
  return out;
};

/** Whether runs carry any styling (else the note is plain one-style text). */
export const runsStyled = (runs: readonly TextRun[]): boolean => mergeRuns(runs).some((r) => KEYS.some((k) => r[k] !== undefined));

/** The run look at a character offset (the one before it, as a caret takes): what the editor's toggles show. */
export const lookAt = (runs: readonly TextRun[], offset: number): Omit<TextRun, 'text'> => {
  let at = 0;
  let last: TextRun | undefined;
  for (const r of runs) {
    last = r;
    if (offset <= at + r.text.length && offset > at) break;
    at += r.text.length;
  }
  if (!last) return {};
  const { text: _t, ...look } = last;
  return look;
};

/**
 * Carry runs over a plain-text edit (the note editor types into a plain text
 * field): the common start and end keep their runs, the removed middle goes and
 * the inserted text takes the look of the first character it replaces, else of
 * the character before it (or after it, at the very start), as typing in a word
 * processor does.
 */
export const spliceRunsText = (runs: readonly TextRun[], before: string, after: string): TextRun[] => {
  if (before === after) return [...runs];
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  const cutEnd = before.length - s;
  const inserted = after.slice(p, after.length - s);
  // Typing over a selection keeps the look of the words it replaces, as Word does.
  const look = cutEnd > p ? lookAt(runs, p + 1) : p > 0 ? lookAt(runs, p) : lookAt(runs, 1);
  const out: TextRun[] = [];
  let at = 0;
  let placed = false;
  const place = () => {
    if (!placed && inserted) out.push({ ...look, text: inserted });
    placed = true;
  };
  for (const r of runs) {
    const start = at;
    const end = at + r.text.length;
    at = end;
    if (end <= p) {
      out.push(r);
      continue;
    }
    if (start < p) out.push({ ...r, text: r.text.slice(0, p - start) });
    place();
    if (end > cutEnd) out.push({ ...r, text: r.text.slice(Math.max(0, cutEnd - start)) });
  }
  place();
  return mergeRuns(out);
};

/** Text styles the runs of a note use (for reference checks and the merge on load). */
export const runStyleIds = (a: Pick<TextAnno, 'runs'>): Id[] => (a.runs ?? []).flatMap((r) => (r.styleId ? [r.styleId] : []));
