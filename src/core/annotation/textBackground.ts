/**
 * Text backgrounds (v106, Dev Note 78e75d34): a text note or a dimension
 * number can paint a background that hides the fills, hatches and lines under
 * it. Screen and print build the background from the same ring here: the
 * canvas paints it in the canvas colour, print in paper white.
 *
 * The ring is a rectangle round the text's box, turned with the text. Print
 * places a text by its baseline and the canvas centres it, so each passes the
 * centre of the text as it draws it ({@link printTextCentre} for print).
 */
import type { Vec2 } from '../geometry/vec2';
import type { TextAnno, TextStyle } from '../types';
import { textAdvance, type TextFace } from '../text/fonts';
import type { NoteLayout } from '../text/richText';

/** Margin of a background round its text in paper mm, when the note sets none. */
export const TEXT_BG_PAD_MM = 0.8;
/** What a background prints in: paper white. */
export const TEXT_BG_PAPER = '#ffffff';

/** The nominal plot scale text heights are calibrated to (textSize.ts). */
const MODEL_PLOT_SCALE = 100;

/** Paper-mm print height of a text note (`model` space: constant at 1:100; `paper`: the given height). */
export const textPaperHeight = (heightMm: number, space: 'model' | 'paper' | undefined, scale: number): number =>
  Math.max(0.8, space === 'paper' ? (heightMm * Math.max(1, scale)) / MODEL_PLOT_SCALE / scale : heightMm / scale);

/** Whether a note paints its background. */
export const textHasBackground = (a: Pick<TextAnno, 'background'>): boolean => a.background === true;

/** A note's background margin in paper mm. */
export const textBackgroundPadding = (a: Pick<TextAnno, 'backgroundPadding'>): number =>
  typeof a.backgroundPadding === 'number' && Number.isFinite(a.backgroundPadding) && a.backgroundPadding >= 0
    ? a.backgroundPadding
    : TEXT_BG_PAD_MM;

/**
 * A text style's font, weight and slant as a {@link TextFace} (only the keys it
 * sets), or undefined for regular Sans: text in that face prints, boxes and
 * exports exactly as text did before styles had fonts.
 */
export const textStyleFace = (st: Pick<TextStyle, 'font' | 'bold' | 'italic'>): TextFace | undefined =>
  (st.font && st.font !== 'sans') || st.bold || st.italic
    ? {
        ...(st.font && st.font !== 'sans' ? { font: st.font } : {}),
        ...(st.bold ? { bold: true } : {}),
        ...(st.italic ? { italic: true } : {}),
      }
    : undefined;

/**
 * Width of one line of text in the units of `height`: the face's advance
 * widths when a text style gives one, else the character-count estimate the
 * print emitters place unstyled text by.
 */
export const textLineWidth = (text: string, height: number, face?: TextFace): number => textAdvance(text, face ?? {}, height);

/**
 * Half width and half height of a text's box in the units of `height`: the
 * longest line wide ({@link textLineWidth}; at least one character, so an
 * empty note keeps a box), 1.2 x the height per line tall. `face` is the text
 * style's font, weight and slant; absent, the width is the character-count
 * estimate.
 */
export const textHalfExtents = (text: string, height: number, face?: TextFace): [number, number] => {
  const rows = text.split('\n');
  const f = face ?? {};
  const width = Math.max(textAdvance('n', f, height), ...rows.map((r) => textAdvance(r, f, height)));
  return [width / 2, (rows.length * height * 1.2) / 2];
};

/**
 * Where print draws the middle of a text placed at `at` by its baseline:
 * 0.35 of the height above it, along the text's own up direction.
 * `heightModel` is the glyph height in model mm.
 */
export const printTextCentre = (at: Vec2, heightModel: number, rotation = 0): Vec2 => {
  const lift = heightModel * 0.35;
  return [at[0] - Math.sin(rotation) * lift, at[1] + Math.cos(rotation) * lift];
};

/**
 * A text box's background (v112) in the note frame: the boundary as drawn,
 * plus a rectangle `pad` clear round the lines that run below its lowest point.
 * `pad` is in the layout's units.
 */
export const textBoxBackgroundRings = (
  frameRing: readonly Vec2[],
  layout: Pick<NoteLayout, 'spans' | 'lines' | 'overflow'>,
  pad: number,
): Vec2[][] => {
  const rings: Vec2[][] = [frameRing.map(([x, y]): Vec2 => [x, y])];
  if (!layout.overflow) return rings;
  const low = Math.min(...frameRing.map((p) => p[1]));
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const l of layout.lines) {
    if (l.bottom >= low - 1e-9) continue;
    y0 = Math.min(y0, l.bottom);
    y1 = Math.max(y1, l.top);
    for (const s of layout.spans)
      if (s.y < l.top && s.y > l.bottom) {
        x0 = Math.min(x0, s.x);
        x1 = Math.max(x1, s.x + s.width);
      }
  }
  if (!Number.isFinite(x0) || !Number.isFinite(y0)) return rings;
  const p = Math.max(0, pad);
  rings.push([
    [x0 - p, y0 - p],
    [x1 + p, y0 - p],
    [x1 + p, y1],
    [x0 - p, y1],
  ]);
  return rings;
};

/**
 * The background ring of a text: the box of half extents `half` (model mm)
 * round `centre`, grown by `padPaperMm` paper mm on every side (`scale`
 * turns paper mm into model mm), turned by `rotation` (CCW radians) about the
 * centre. Counter-clockwise, first point not repeated.
 */
export const textBackgroundRing = (centre: Vec2, rotation: number, half: readonly [number, number], padPaperMm: number, scale: number): Vec2[] => {
  const pad = Math.max(0, padPaperMm) * scale;
  const hw = half[0] + pad;
  const hh = half[1] + pad;
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  return (
    [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [-hw, hh],
    ] as Vec2[]
  ).map(([x, y]) => [centre[0] + x * c - y * s, centre[1] + x * s + y * c] as Vec2);
};
