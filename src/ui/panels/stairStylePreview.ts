/**
 * The sample stair behind the Stair Styles preview. One fixed stair (the Stair
 * tool's own defaults, one 3000 mm storey, cut at 1200, 1:100) drawn through
 * `stairPlanSymbol`, the same function the plan and print use, so a tile shows
 * what the style does to a real stair.
 *
 * Pure: no store, no DOM.
 */
import {
  DEFAULT_STAIR_BUILDER,
  newStairSeed,
  resolveStairIn,
  stairPlanSymbol,
  STAIR_HEAD_WIDTH_SHARE,
  type ResolvedStair,
  type Stair,
  type StairStyle,
  type StairSymbol,
} from '@core/index';

/** Drawing scale of the preview (1:100). */
export const PREVIEW_PLAN_SCALE = 100;
/** Height of the break above the home storey (mm). */
export const PREVIEW_CUT_Z = 1200;
/** Storey height the sample climbs (mm). */
export const PREVIEW_STOREY_RISE = 3000;

/** Plan extent in model mm: `[minX, minY, maxX, maxY]`. */
export type PlanBounds = [number, number, number, number];

export interface StairStylePreview {
  home: StairSymbol;
  /** Null while the style does not show the stair on the storey above. */
  above: StairSymbol | null;
  /** Extent of the whole flight, so both tiles frame it alike whatever is hidden. */
  bounds: PlanBounds;
}

let sample: { resolved: ResolvedStair; bounds: PlanBounds } | null = null;

const sampleStair = (): { resolved: ResolvedStair; bounds: PlanBounds } => {
  if (sample) return sample;
  const seed = newStairSeed();
  const stair: Stair = {
    id: 'stair-style-preview',
    name: 'Preview',
    position: [0, 0],
    rotation: 0,
    builder: seed?.builder ?? DEFAULT_STAIR_BUILDER,
    params: seed?.params ?? {},
  };
  const resolved = resolveStairIn({ baseZ: 0, storeyRise: PREVIEW_STOREY_RISE }, stair);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of resolved.plan.outlines) {
    for (const [x, y] of ring) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  const bounds: PlanBounds = Number.isFinite(minX) ? [minX, minY, maxX, maxY] : [0, 0, 1, 1];
  sample = { resolved, bounds };
  return sample;
};

/**
 * The longest arrow head the sample can draw, in paper mm: a head is held to a
 * share of the flight width (`STAIR_HEAD_WIDTH_SHARE`), so on the 900 mm sample
 * at 1:100 a larger size setting draws no larger. The window says so beside
 * the field, since the setting itself still counts on wider flights and at
 * larger scales.
 */
export const previewHeadSizeCap = (): number => {
  const [, minY, , maxY] = sampleStair().bounds;
  return (STAIR_HEAD_WIDTH_SHARE * (maxY - minY)) / PREVIEW_PLAN_SCALE;
};

/** The sample stair's plan symbol in `style`, on its home storey and on the storey above. */
export const previewStairSymbols = (style: StairStyle): StairStylePreview => {
  const { resolved, bounds } = sampleStair();
  const draw = (storey: 'home' | 'above'): StairSymbol =>
    stairPlanSymbol(resolved, style, { storey, cutZ: PREVIEW_CUT_Z, planScale: PREVIEW_PLAN_SCALE });
  return { home: draw('home'), above: style.showAbove ? draw('above') : null, bounds };
};
