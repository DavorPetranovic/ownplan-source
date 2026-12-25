/**
 * Shadow diagram print primitives (gap G21): the ground shadows of a shadow
 * study view (`View.shadowStudy`) as neutral fills and hatch strokes that the
 * canvas (Shadow2D), the sheet on screen (SheetView), the SVG emitter and the
 * PDF emitter all draw from this one function. Today's shadow is a light fill
 * with a 45 degree hatch; the extra shadow of proposed work is a darker fill
 * with a cross hatch.
 *
 * Geometry is model mm; weights are paper mm. Pure module.
 */
import type { SceneModel, View } from '../types';
import type { Vec2 } from '../geometry/vec2';
import type { MultiPoly } from '../geometry/polyTypes';
import { hatchLinesForFace, hatchModelSpacing, type HatchPatternId } from '../appearance/hatch';
import { hiddenLayerMap, resolveViewSettings } from '../doc/viewSettings';
import { renoContext } from '../renovation';
import { formatRL } from '../annotation/levels';
import { shadowGroundZ, shadowsAt, type GroundShadows, type ShadowOptions } from '../solar/shadow';
import { viewShadowTime } from '../solar/site';
import type { PlanPrintLayer } from './planPrint';

/** Today's shadow: fill, hatch ink and pattern. */
export const SHADOW_BASE_FILL = '#e2e8f0';
export const SHADOW_BASE_INK = '#64748b';
/** The extra shadow of proposed work. */
export const SHADOW_ADDED_FILL = '#cbd5e1';
export const SHADOW_ADDED_INK = '#1e293b';
/** Hatch line spacing (paper mm) and weight (paper mm). */
export const SHADOW_HATCH_SPACING = 1.5;
export const SHADOW_HATCH_WEIGHT = 0.13;

const bounds = (ring: Vec2[]) => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of ring) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
};

/** Push one shadow class (fill + hatch) into the layer. */
const pushClass = (
  regions: MultiPoly,
  fill: string,
  ink: string,
  pattern: HatchPatternId,
  scale: number,
  out: PlanPrintLayer,
): void => {
  if (regions.length === 0) return;
  const spacing = hatchModelSpacing(SHADOW_HATCH_SPACING, scale);
  const segments: [Vec2, Vec2][] = [];
  for (const r of regions) {
    if (r.outer.length < 3) continue;
    out.fills.push({ rings: [r.outer, ...r.holes], color: fill });
    for (const seg of hatchLinesForFace(pattern, { outer: r.outer, holes: r.holes }, bounds(r.outer), spacing)) segments.push(seg);
  }
  if (segments.length) out.strokes.push({ segments, color: ink, weight: SHADOW_HATCH_WEIGHT, dash: null });
};

/** The shadow options a view implies: its hidden layers and renovation filter. */
export const viewShadowOptions = (m: SceneModel, view: View): ShadowOptions => {
  const resolved = resolveViewSettings(view, m);
  return { hiddenLayerIds: hiddenLayerMap(resolved), reno: renoContext(m, resolved.renovationFilterId) };
};

/** The ground shadows a shadow study view draws, or null for any other view. */
export const viewShadows = (m: SceneModel, view: View): GroundShadows | null => {
  const t = viewShadowTime(view);
  return t ? shadowsAt(m, t, viewShadowOptions(m, view)) : null;
};

/** The flat ground a shadow study view assumes, as its title line states it; null for any other view. */
export const shadowGroundNote = (m: SceneModel, view: View | undefined): string | null =>
  viewShadowTime(view) ? `Flat ground at ${formatRL(m, shadowGroundZ(m))}` : null;

/** A shadow set as print primitives at drawing scale 1:`scale`. */
export const shadowLayer = (s: GroundShadows, scale: number): PlanPrintLayer => {
  const out: PlanPrintLayer = { fills: [], strokes: [], texts: [] };
  pushClass(s.base, SHADOW_BASE_FILL, SHADOW_BASE_INK, 'hatch45', scale, out);
  pushClass(s.added, SHADOW_ADDED_FILL, SHADOW_ADDED_INK, 'crosshatch', scale, out);
  return out;
};

/** What a shadow study view prints under everything else; empty for any other view. */
export const shadowPlanPrint = (m: SceneModel, view: View, scale: number): PlanPrintLayer => {
  const s = viewShadows(m, view);
  return s ? shadowLayer(s, scale) : { fills: [], strokes: [], texts: [] };
};
