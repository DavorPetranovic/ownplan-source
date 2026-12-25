/**
 * World-space size of a text note (model mm). Text is rendered as real geometry
 * (`drei <Text>` / troika SDF), so it **scales with zoom** like everything else
 * on the plan. The two spaces differ only in what their height keys off:
 *
 *  - `model` — the note's real height on the model (mm), independent of the plan's
 *    drawing scale: a 250 mm note is 250 mm in the world whatever the scale.
 *  - `paper` — sized to the **sheet**, so its world size tracks the drawing scale
 *    (1:100 → 1:50 halves the world height) and it reads at a constant size on the
 *    printed sheet.
 *
 * At the nominal 1:100 plot scale the two coincide, so a default note looks the
 * same in either space until the plan scale changes.
 */
import { MODEL_PLOT_SCALE } from './BatchedEdges';

/** Smallest world-space text height (mm) — guards against a degenerate style. */
const MIN_TEXT_MM = 1;

/** World-space (model-mm) font height for a note of `heightMm` in the given space. */
export const textWorldHeight = (
  heightMm: number,
  space: 'model' | 'paper' | undefined,
  planScale: number,
): number => {
  const h = space === 'paper' ? (heightMm * Math.max(1, planScale)) / MODEL_PLOT_SCALE : heightMm;
  return Math.max(MIN_TEXT_MM, h);
};

/**
 * The plan scale text sizes against in the active Space. A sheet template is
 * the paper page at 1:1 (model-mm equal paper-mm), so its 'paper' notes size
 * at scale 1 (style 250 draws 2.5 mm high, as it prints) whatever the plan's
 * drawing scale; every other Space uses the plan scale.
 */
export const textPlanScale = (planScale: number, onPaperPage: boolean): number => (onPaperPage ? 1 : planScale);
