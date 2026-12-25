/**
 * See-through glass (v128) as a print layer: one tint per pane and the lines
 * behind it, in the shape the SVG, PDF and DXF emitters already draw (fills
 * first, then strokes), so the three agree with each other and with the canvas,
 * which draws the same {@link SectionGlassDrawing}.
 */
import type { Id, SceneModel } from '../types';
import type { ResolvedViewSettings } from '../doc/viewSettings';
import type { PlanPrintLayer } from '../export/planPrint';
import { paperDashArray } from '../appearance/lineType';
import type { SectionGlassDrawing, SeeThroughInput } from './sectionScene';
import { GLASS_LINE_WEIGHT, glassKey } from './seeThrough';

/** The see-through input of a view's drawing: null when the view draws glass solid. */
export const seeThroughInput = (
  viewId: Id,
  settings: Pick<ResolvedViewSettings, 'seeThroughGlass'>,
  sectionBeyond: Record<Id, Float32Array> | undefined,
): SeeThroughInput | null => {
  if (!settings.seeThroughGlass) return null;
  const behind = sectionBeyond?.[glassKey(viewId)];
  return behind ? { behind } : {};
};

export const glassPrint = (m: Pick<SceneModel, 'lineTypes'>, glass: SectionGlassDrawing, scale: number): PlanPrintLayer => ({
  fills: glass.fills.flatMap(({ color, region }) => region.map((p) => ({ rings: [p.outer, ...p.holes], color }))),
  strokes: glass.lines.map(({ color, lineTypeId, segments }) => {
    const lt = lineTypeId ? m.lineTypes[lineTypeId] : undefined;
    return { segments, color, weight: GLASS_LINE_WEIGHT, dash: lt ? paperDashArray(lt, scale) : null };
  }),
  texts: [],
});
