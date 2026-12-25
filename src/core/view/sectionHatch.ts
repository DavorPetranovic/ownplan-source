/**
 * Material hatches of section and elevation cuts (G23). Each cut region fills
 * with the hatch of the material its poché comes from, the same pattern
 * definitions the plan uses (built-in ids through `appearance/hatch.ts`,
 * custom ids through `model.hatchPatterns`). A slab with a build-up cuts one
 * job per layer, so each layer hatches in its own material's pattern.
 *
 * Spacing follows the drawing scale: the plan's material hatch spacing
 * (`MATERIAL_HATCH_SPACING`, model mm) is what a pattern looks like at 1:100,
 * and a section at 1:`scale` scales every spacing, offset and dash by
 * `scale / 100`. A pattern then keeps one paper density at every scale.
 *
 * Pure core: the canvas (SectionView2D), the sheet screen (SheetView) and the
 * SVG and PDF emitters all draw these segments.
 */
import { type SceneModel, type Id } from '../types';
import { type Vec2 } from '../geometry/vec2';
import { hatchLinesForFace, customHatchLinesForFace, isBuiltinHatch, type HatchFamily } from '../appearance/hatch';
import { MATERIAL_HATCH_SPACING } from '../appearance/fillRegions';
import { boundsOfPoints } from '../spatial/grid';
import { groundPocheRings, type SectionCut } from './sectionScene';

/** The drawing scale the plan's material hatch spacing stands for. */
export const SECTION_HATCH_REF_SCALE = 100;
/** Hatch ink of a cut without a renovation override (the cut line ink). */
export const SECTION_HATCH_INK = '#0f172a';
/** Paper weight (mm) of section hatch lines. */
export const SECTION_HATCH_WEIGHT = 0.13;
/** A region needing more lines than this per family draws no hatch (a degenerate scale). */
const MAX_LINES_PER_FAMILY = 4000;

/** One cut's hatch: segments in section frame (h, v) and their ink. */
export interface SectionHatch {
  solidId: Id;
  color: string;
  segments: [Vec2, Vec2][];
}

/** Model-mm spacing of a built-in pattern at 1:`scale`. */
export const sectionHatchSpacing = (scale: number): number =>
  MATERIAL_HATCH_SPACING * (scale > 0 ? scale : SECTION_HATCH_REF_SCALE) / SECTION_HATCH_REF_SCALE;

const scaleFamily = (f: HatchFamily, k: number): HatchFamily => ({
  angle: f.angle,
  spacing: f.spacing * k,
  ...(f.offset ? { offset: f.offset * k } : {}),
  ...(f.dash && f.dash.length ? { dash: f.dash.map((d) => d * k) } : {}),
});

/**
 * The hatch segments of every cut that carries a material hatch, at drawing
 * scale 1:`scale`. Cuts without a hatch (no material, a solid pattern, an
 * unknown id) give nothing.
 *
 * A terrain cut is an open chain that every drawing closes down to the
 * ground baseline (`SectionDrawingContent.groundBaseline`). Given that
 * baseline, the same closed ring hatches here, so earth shows its pattern.
 */
export const sectionCutHatches = (
  model: SceneModel | undefined,
  cuts: SectionCut[],
  scale: number,
  groundBaseline?: number,
): SectionHatch[] => {
  const k = (scale > 0 ? scale : SECTION_HATCH_REF_SCALE) / SECTION_HATCH_REF_SCALE;
  const out: SectionHatch[] = [];
  for (const cut of cuts) {
    const pattern = cut.hatchId;
    // A typed wall split into skins (v96) hatches skin by skin (sectionCutPaint).
    if (!pattern || cut.skins) continue;
    const faces: { outer: Vec2[]; holes: Vec2[][] }[] = cut.regions.map((r) => ({ outer: r.outer, holes: r.holes }));
    if (groundBaseline !== undefined) for (const outer of groundPocheRings(cut, groundBaseline)) faces.push({ outer, holes: [] });
    if (faces.length === 0) continue;
    const builtin = isBuiltinHatch(pattern);
    const families = builtin ? null : model?.hatchPatterns?.[pattern]?.families.map((f) => scaleFamily(f, k));
    if (!builtin && !families?.length) continue;
    const spacing = sectionHatchSpacing(scale);
    const minSpacing = builtin ? spacing : Math.min(...families!.map((f) => (f.spacing > 0 ? f.spacing : Infinity)));
    const segments: [Vec2, Vec2][] = [];
    for (const face of faces) {
      if (face.outer.length < 3) continue;
      const b = boundsOfPoints(face.outer);
      if (Math.hypot(b.maxX - b.minX, b.maxY - b.minY) / minSpacing > MAX_LINES_PER_FAMILY) continue;
      const lines = builtin
        ? hatchLinesForFace(pattern, face, b, spacing)
        : customHatchLinesForFace(families!, face, b);
      for (const [a, c] of lines) segments.push([[a[0], a[1]], [c[0], c[1]]]);
    }
    if (segments.length) out.push({ solidId: cut.solidId, color: (cut.inkLinesOnly ? undefined : cut.ink) ?? SECTION_HATCH_INK, segments });
  }
  return out;
};
