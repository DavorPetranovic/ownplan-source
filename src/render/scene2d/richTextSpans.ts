/**
 * Styled text on the canvas (Dev Note c99c9f83): a note with runs draws one SDF
 * text per laid-out span and one thin bar per underlined span, from the layout
 * core makes for print (`layoutNote`), so the screen and the sheet agree. Pure:
 * maps a layout to the props the views draw, so it is testable without a canvas.
 * A text box (v112, Dev Note 6097d693) takes the same path, wrapped in its ring.
 */
import {
  boundaryCentre,
  hasBox,
  hasRuns,
  layoutNote,
  LINE_PITCH,
  noteFrameBoundary,
  runsStyled,
  underlineOf,
  UNDERLINE_WEIGHT,
  type NoteLayout,
  type SceneModel,
  type TextAnno,
  type TextRun,
} from '@core/index';
import type { Vec2 } from '@core/geometry/vec2';
import { screenFontUrl } from '../text/screenFonts';

/** One span as SDF text props, in the note frame (anchor = left end of the baseline). */
export interface RunSpanProps {
  key: string;
  text: string;
  font: string;
  fontSize: number;
  color: string;
  position: [number, number];
}

/** One underline as a thin bar: centre, length and thickness, in the note frame. */
export interface RunUnderlineProps {
  key: string;
  centre: [number, number];
  width: number;
  thickness: number;
  color: string;
}

export interface RunDrawProps {
  spans: RunSpanProps[];
  underlines: RunUnderlineProps[];
  /** Half width and half height of the glyph block (the note's box before its margin). */
  half: [number, number];
  /** Centre of that block in the note frame ([0, 0] unless the note is a text box). */
  centre: [number, number];
  /** The text box ring in the note frame (v112), when the note has one. */
  boundary?: Vec2[];
  /** A text box's layout (its spans and lines), for the background print shares. */
  boxLayout?: Pick<NoteLayout, 'spans' | 'lines' | 'overflow'>;
  /** Bbox of the laid-out text alone (note frame), and whether it runs past the box's bottom. */
  textMin: [number, number];
  textMax: [number, number];
  overflow: boolean;
}

/**
 * The spans and underlines of a laid-out note. `ink` overrides every colour (a
 * renovation status colour), as it does for a one-style note.
 */
export const runDrawProps = (layout: NoteLayout, ink?: string, boundary?: Vec2[]): RunDrawProps => {
  const spans: RunSpanProps[] = [];
  const underlines: RunUnderlineProps[] = [];
  layout.spans.forEach((s, i) => {
    const color = ink ?? s.color;
    spans.push({ key: `s${i}`, text: s.text, font: screenFontUrl(s.face), fontSize: s.height, color, position: [s.x, s.y] });
    if (s.underline) {
      const { a, b } = underlineOf(s);
      underlines.push({
        key: `u${i}`,
        centre: [(a[0] + b[0]) / 2, a[1]],
        width: b[0] - a[0],
        thickness: s.height * UNDERLINE_WEIGHT,
        color,
      });
    }
  });
  return {
    spans,
    underlines,
    half: layout.half,
    centre: layout.centre,
    textMin: layout.textMin,
    textMax: layout.textMax,
    overflow: layout.overflow,
    ...(boundary ? { boundary, boxLayout: layout } : {}),
  };
};

/**
 * Lay a note out for the canvas: a text box wraps inside its outline (world mm
 * are the layout units). `boundary` (note frame) stands in for a box not yet
 * made, the text tool's pending one.
 */
const layoutForCanvas = (
  m: SceneModel,
  anno: TextAnno,
  worldHeight: (styleHeightMm: number) => number,
  ink?: string,
  boundary: Vec2[] | undefined = noteFrameBoundary(m, anno, 1),
): RunDrawProps => runDrawProps(layoutNote(m, anno, worldHeight, undefined, boundary ? { boundary } : {}), ink, boundary);

/**
 * The note as it draws now: a note being edited (`live.text` set) takes the
 * editor's text, style, space and runs; its position and text box stay its own.
 * The editor's runs stand while editing: absent, or carrying no styling yet,
 * the note draws as one style.
 */
export const liveNote = (
  anno: TextAnno,
  live: { text: string | null; styleId: string | null; space: 'model' | 'paper' | null; runs: readonly TextRun[] | undefined },
): TextAnno => {
  if (live.text === null) return anno;
  const out: TextAnno = { ...anno, text: live.text };
  if (live.styleId) out.styleId = live.styleId;
  if (live.space) out.space = live.space;
  if (live.runs && runsStyled(live.runs)) out.runs = [...live.runs];
  else delete out.runs;
  return out;
};

/**
 * The text tool's cursor ghost with styled words: the in-progress runs laid out
 * as the placed note will draw them (null = no styling yet, the one-text ghost).
 * A pending text box (`tool.boundary`) always lays out, wrapped in the box, in
 * the frame of its centre (where the note will sit); empty text shows "Text".
 */
export const toolRunDrawProps = (
  m: SceneModel,
  tool: { text: string; styleId: string; space: 'model' | 'paper'; boundary?: readonly Vec2[] },
  worldHeight: (styleHeightMm: number) => number,
): RunDrawProps | null => {
  const runs = (tool as { runs?: readonly TextRun[] }).runs;
  const styled = !!tool.text && !!runs && runsStyled(runs);
  const boxed = !!tool.boundary && tool.boundary.length >= 3;
  if (!styled && !boxed) return null;
  const ghost: TextAnno = { id: '', kind: 'text', position: [0, 0], text: tool.text || 'Text', styleId: tool.styleId, space: tool.space };
  if (styled) ghost.runs = [...runs!];
  if (!boxed) return layoutForCanvas(m, ghost, worldHeight);
  // The box is not made yet: its ring goes straight in, in the frame of its centre.
  const [cx, cy] = (ghost.position = boundaryCentre(tool.boundary!));
  return layoutForCanvas(m, ghost, worldHeight, undefined, tool.boundary!.map((p) => [p[0] - cx, p[1] - cy] as Vec2));
};

/**
 * The draw props of a note with runs or a text box, or null for a one-style
 * unboxed note (drawn as one text, as before).
 */
export const noteRunDrawProps = (
  m: SceneModel,
  anno: TextAnno,
  worldHeight: (styleHeightMm: number) => number,
  ink?: string,
): RunDrawProps | null => (hasRuns(anno) || hasBox(m, anno) ? layoutForCanvas(m, anno, worldHeight, ink) : null);

/**
 * Line pitch of a one-style note as troika takes it: a note with more than one
 * line steps its lines by `LINE_PITCH` of its height, as print does; a one-line
 * note keeps troika's default.
 */
export const plainNoteLineHeight = (text: string): number | undefined => (/[\r\n]/.test(text) ? LINE_PITCH : undefined);

/**
 * The half extents leaders start from: a laid-out note (runs or a box) uses its
 * layout's block with no margin (print's `layout.half`); a one-style note keeps
 * the measured box (troika's bounds plus its margin), as before. The block's
 * centre is `noteLeaderOrigin`.
 */
export const noteLeaderHalf = (
  runDraw: Pick<RunDrawProps, 'half'> | null,
  box: [number, number],
  estimate: () => [number, number],
): [number, number] => (runDraw ? [runDraw.half[0], runDraw.half[1]] : box[0] > 0 ? [box[0] / 2, box[1] / 2] : estimate());

/**
 * Where leaders start from (world): the note's position moved to its block's
 * centre (a text box's block need not sit on the position), turned with the note.
 */
export const noteLeaderOrigin = (
  anno: Pick<TextAnno, 'position' | 'rotation'>,
  runDraw: Pick<RunDrawProps, 'centre'> | null,
): Vec2 => {
  const [cx, cy] = runDraw ? runDraw.centre : [0, 0];
  if (!cx && !cy) return [anno.position[0], anno.position[1]];
  const r = anno.rotation ?? 0;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [anno.position[0] + cx * c - cy * s, anno.position[1] + cx * s + cy * c];
};

/** An underline's colour: a selected note's outline colour wins, so the whole note reads selected. */
export const runUnderlineColor = (u: Pick<RunUnderlineProps, 'color'>, outlineColor?: string): string => outlineColor ?? u.color;
