/**
 * Stair styles: the plan look of a stair as a shared resource
 * (`SceneModel.stairStyles`, referenced by `Stair.styleId`). A style names plan
 * ROLES (the whole flight, the part below and above the break, the break line,
 * the arrow), never the parts of one builder, so any stair builder draws
 * through it. This file holds the default style, the tolerant read of a stored
 * style and the two questions every consumer asks: which style, and on which
 * storey.
 *
 * In code the parts of the break are `lower` and `upper` and the storeys are
 * `home` and `above` (the UI says "Below break" and "Above break").
 *
 * Pure core: imports only `../types` and `./resolve`.
 */
import {
  DEFAULT_STAIR_STYLE_ID,
  type Id,
  type SceneModel,
  type Stair,
  type StairArrowHead,
  type StairArrowStart,
  type StairArrowStyle,
  type StairLine,
  type StairPartLine,
  type StairStoreyDisplay,
  type StairStoreyRole,
  type StairStyle,
} from '../types';
import { stairArrivalLevelId, stairHomeLevel } from './resolve';

/** Seeded pens and line type the default style draws with (core/model.ts). */
const PEN_FINE = 'pen-fine';
const PEN_MEDIUM = 'pen-medium';
const LINE_DASHED = 'line-dashed';

/** Head length limits, paper mm. */
export const STAIR_HEAD_SIZE_MIN = 1;
export const STAIR_HEAD_SIZE_MAX = 10;

const ARROW_HEADS: readonly StairArrowHead[] = ['none', 'open', 'closed', 'filled'];
const ARROW_STARTS: readonly StairArrowStart[] = ['none', 'circle', 'tick'];

/**
 * The default stair style, a fresh object on every call. Home storey: a break
 * line, the foot side in the medium pen, the far side fine and dashed. Storey
 * above: off; when switched on, the far side in the medium pen and the foot
 * side hidden.
 */
export const defaultStairStyle = (): StairStyle => ({
  id: DEFAULT_STAIR_STYLE_ID,
  name: 'Default',
  home: {
    breakLine: true,
    whole: { penId: PEN_MEDIUM },
    lower: { visible: true, penId: PEN_MEDIUM },
    upper: { visible: true, penId: PEN_FINE, lineTypeId: LINE_DASHED },
  },
  showAbove: false,
  above: {
    breakLine: true,
    whole: { penId: PEN_MEDIUM },
    lower: { visible: false, penId: PEN_FINE, lineTypeId: LINE_DASHED },
    upper: { visible: true, penId: PEN_MEDIUM },
  },
  breakStroke: { penId: PEN_MEDIUM },
  arrow: { visible: true, penId: PEN_FINE, head: 'open', headSize: 3, start: 'none' },
});

/** The style used when a model has no stair style table at all. Never handed out: `resolveStairStyle` copies it. */
export const FALLBACK_STAIR_STYLE: StairStyle = defaultStairStyle();

const isBag = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const idOf = (v: unknown): Id | undefined => (typeof v === 'string' && v ? v : undefined);

/** The pen and line type of a stroke on their own: no `visible`, no absent keys. */
const lineOf = (l: StairLine): StairLine => ({
  ...(l.penId ? { penId: l.penId } : {}),
  ...(l.lineTypeId ? { lineTypeId: l.lineTypeId } : {}),
});

/**
 * A stored stroke. A missing block is the default block; inside a block an
 * absent pen or line type STAYS absent (it means "default pen" / "solid").
 */
const readLine = (raw: unknown, def: StairLine): StairLine => {
  if (!isBag(raw)) return lineOf(def);
  const penId = idOf(raw.penId);
  const lineTypeId = idOf(raw.lineTypeId);
  return { ...(penId ? { penId } : {}), ...(lineTypeId ? { lineTypeId } : {}) };
};

const readPartLine = (raw: unknown, def: StairPartLine): StairPartLine => {
  if (!isBag(raw)) return { visible: def.visible, ...lineOf(def) };
  return { visible: typeof raw.visible === 'boolean' ? raw.visible : def.visible, ...readLine(raw, def) };
};

const readStorey = (raw: unknown, def: StairStoreyDisplay): StairStoreyDisplay => {
  const r = isBag(raw) ? raw : {};
  return {
    breakLine: typeof r.breakLine === 'boolean' ? r.breakLine : def.breakLine,
    whole: readLine(r.whole, def.whole),
    lower: readPartLine(r.lower, def.lower),
    upper: readPartLine(r.upper, def.upper),
  };
};

const readArrow = (raw: unknown, def: StairArrowStyle): StairArrowStyle => {
  if (!isBag(raw)) return { ...def };
  const size = typeof raw.headSize === 'number' && Number.isFinite(raw.headSize) ? raw.headSize : def.headSize;
  return {
    visible: typeof raw.visible === 'boolean' ? raw.visible : def.visible,
    ...readLine(raw, def),
    head: ARROW_HEADS.includes(raw.head as StairArrowHead) ? (raw.head as StairArrowHead) : def.head,
    headSize: Math.min(STAIR_HEAD_SIZE_MAX, Math.max(STAIR_HEAD_SIZE_MIN, size)),
    start: ARROW_STARTS.includes(raw.start as StairArrowStart) ? (raw.start as StairArrowStart) : def.start,
  };
};

/**
 * A stair style read from anything: every missing or wrong-typed key takes the
 * default style's value and the head size is held to 1..10. The result shares
 * nothing with `raw`. Never throws.
 */
export const normalizeStairStyle = (raw: unknown): StairStyle => {
  const def = defaultStairStyle();
  if (!isBag(raw)) return def;
  return {
    id: idOf(raw.id) ?? def.id,
    name: typeof raw.name === 'string' ? raw.name : def.name,
    home: readStorey(raw.home, def.home),
    showAbove: typeof raw.showAbove === 'boolean' ? raw.showAbove : def.showAbove,
    above: readStorey(raw.above, def.above),
    breakStroke: readLine(raw.breakStroke, def.breakStroke),
    arrow: readArrow(raw.arrow, def.arrow),
  };
};

/**
 * The style a stair draws with: its own, else the model's default, else the
 * built-in one (a dangling id and a model with no table both end there).
 * Always complete and always a fresh object.
 */
export const resolveStairStyle = (m: Pick<SceneModel, 'stairStyles'>, s: Pick<Stair, 'styleId'>): StairStyle =>
  normalizeStairStyle(
    (s.styleId && m.stairStyles?.[s.styleId]) || m.stairStyles?.[DEFAULT_STAIR_STYLE_ID] || FALLBACK_STAIR_STYLE,
  );

/**
 * How a stair takes part in the plan of `levelId`: `'home'` on its own storey
 * (a stair with no storey is at home on every plan), `'above'` on the storey it
 * arrives at when its style shows it there, null = not drawn and not picked.
 *
 * The home storey is the one the stair stands on (`stairHomeLevel`): a stair
 * whose stored storey is gone is at home on the ground level, where its site
 * puts it, and on every plan when the model has no level for it at all.
 */
export const stairStoreyRole = (
  m: Pick<SceneModel, 'levels' | 'stairStyles'>,
  s: Stair,
  levelId: Id,
): StairStoreyRole | null => {
  if (!s.levelId) return 'home';
  const home = stairHomeLevel(m, s);
  if (!home || levelId === home.id) return 'home';
  if (levelId === stairArrivalLevelId(m, s) && resolveStairStyle(m, s).showAbove) return 'above';
  return null;
};

/**
 * Every stroke of a style that carries a pen and a line type, in the order
 * home whole / lower / upper, above whole / lower / upper, break stroke, arrow.
 * `fn` may edit the stroke in place (a deleted pen clears its references this
 * way). A stored style missing a block is passed over, not repaired.
 */
export const forEachStairStyleLine = (st: StairStyle, fn: (line: StairLine) => void): void => {
  const raw = st as unknown as Record<string, unknown>;
  const visit = (line: unknown): void => {
    if (isBag(line)) fn(line as StairLine);
  };
  for (const key of ['home', 'above'] as const) {
    const storey = raw?.[key];
    if (!isBag(storey)) continue;
    visit(storey.whole);
    visit(storey.lower);
    visit(storey.upper);
  }
  visit(raw?.breakStroke);
  visit(raw?.arrow);
};

/** The strokes one storey draws a stair body with. */
export interface StairSideLines {
  /** The storey draws a break: `lower`, `upper` and `breakLine` apply. Off = `whole` only. */
  split: boolean;
  /** The whole flight: used when `split` is off, and when the cut misses the flight. */
  whole: StairLine;
  /** Foot side of the break; null = hidden. */
  lower: StairLine | null;
  /** Top side of the break; null = hidden. */
  upper: StairLine | null;
  /** The break line; null when `split` is off. */
  breakLine: StairLine | null;
}

/** The body strokes of `style` on one storey. Expects a complete style (`resolveStairStyle` gives one). */
export const stairSideLines = (style: StairStyle, storey: StairStoreyRole): StairSideLines => {
  const d = storey === 'above' ? style.above : style.home;
  return {
    split: d.breakLine,
    whole: lineOf(d.whole),
    lower: d.lower.visible ? lineOf(d.lower) : null,
    upper: d.upper.visible ? lineOf(d.upper) : null,
    breakLine: d.breakLine ? lineOf(style.breakStroke) : null,
  };
};
