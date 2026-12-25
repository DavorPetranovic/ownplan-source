/**
 * A drawing tool stays on after it finishes an element (Requests 15356c5d):
 * the next one starts with the next click, and Escape ends the tool. Beam,
 * Column, Door, Window, Dimension and Text work the same way in their slices.
 *
 * The modes left out finish once: a hole and the Add / Subtract area edits act
 * on one picked element, a terrain opens for editing, and a text box goes on to
 * its words (the text tool hands back to the box once the note is placed).
 */
import type { AppState, DrawState } from './store';

const REPEATS: ReadonlySet<DrawState['mode']> = new Set<DrawState['mode']>([
  'wall',
  'railing',
  'polyline',
  'region',
  'filledRegion',
  'room',
  'planRegion',
  'plantingArea',
]);

/** Whether the tool stays armed once its element is drawn. */
export const drawRepeats = (d: Pick<DrawState, 'mode'>): boolean => REPEATS.has(d.mode);

/** The same tool with nothing placed: mode, method, arc mode and wall kind stay. */
export const freshDraw = (d: DrawState): DrawState => ({
  mode: d.mode,
  shape: d.shape,
  ...(d.construction ? { construction: true } : {}),
  ...(d.siteKind ? { siteKind: d.siteKind } : {}),
  ...(d.arcMode ? { arcMode: true } : {}),
  ...(d.textSpace ? { textSpace: d.textSpace } : {}),
  points: [],
  cursor: null,
  dx: 0,
  dy: 0,
  lockX: false,
  lockY: false,
});

/** The store fields once the running draw is finished: the tool armed afresh, or off. */
export const afterDraw = (d: DrawState): Pick<AppState, 'draw' | 'axisLock'> => ({
  draw: drawRepeats(d) ? freshDraw(d) : null,
  axisLock: null,
});

/**
 * Whether the running draw needs the keyboard to itself. A repeating tool (or the
 * Text box tool between two boxes) with nothing placed does not: Ctrl+Z takes back
 * the element it just drew, and a letter picks another tool.
 */
export const drawOwnsKeys = (d: DrawState | null): boolean =>
  !!d && (d.points.length > 0 || !(drawRepeats(d) || (d.mode === 'textBox' && !d.textBoxTarget)));
