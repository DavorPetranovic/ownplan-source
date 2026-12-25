/**
 * Precompute section beyond-linework for SVG/PDF export (Sections stage 4).
 * The pure core exporters (`core/export/svg.ts`/`pdf.ts`) can't call the HLR
 * engine directly — it depends on three.js, which core must stay free of —
 * so the UI-layer export commands call this first and pass the result in.
 *
 * Unlike the live canvas (`SectionView2D.tsx`/`SheetView.tsx`, which use the
 * cached + rAF-sliced `useHlrPlanSegments` hook since they're part of a
 * render loop), export is a single explicit user action: the SYNC
 * `hlrPlanSegments` call is the right tool here — no caching needed, a brief
 * blocking wait on "Export PDF" is normal and expected.
 */
import {
  type SceneModel,
  type Id,
  type View,
  buildSectionScene,
  sectionBeyondHlrMeshes,
  sectionGlass,
  glassKey,
  hiddenLayerMap,
  resolveViewSettings,
  renoContext,
} from '@core/index';
import { hlrSegmentsNow } from './hlrCache';

/**
 * HLR beyond segments for every section view placed on `sheetIds`'
 * viewports, keyed by VIEW id, ready to hand to `sheetToSvg`/`sheetsToPdf`'s
 * `sectionBeyond` parameter. Each entry is built with that view's own
 * captured settings (hidden layers, renovation filter), so two views of one
 * section line with different filters each print their own beyond lines,
 * matching what the sheet itself renders.
 */
export const precomputeSectionBeyond = (model: SceneModel, sheetIds: Id[]): Record<Id, Float32Array> => {
  const viewIds = new Set<Id>();
  for (const sheetId of sheetIds) {
    const sheet = model.sheets[sheetId];
    if (!sheet) continue;
    for (const vp of Object.values(sheet.viewports)) {
      if (model.views[vp.viewId]?.sectionLineId) viewIds.add(vp.viewId);
    }
  }
  return precomputeSectionBeyondForViews(model, [...viewIds].map((id) => model.views[id]));
};

/** HLR beyond segments for the section views among `views`, keyed by view id (a DXF of one view). */
export const precomputeSectionBeyondForViews = (model: SceneModel, views: View[]): Record<Id, Float32Array> => {
  const out: Record<Id, Float32Array> = {};
  for (const view of views) {
    const viewId = view.id;
    const line = view.sectionLineId ? model.sectionLines[view.sectionLineId] : undefined;
    if (!line) continue;
    const settings = resolveViewSettings(view, model);
    // The view's renovation filter drops hidden solids from the HLR input too (v86).
    const reno = renoContext(model, resolveViewSettings(view, model).renovationFilterId);
    const scene = buildSectionScene(model, line, hiddenLayerMap(settings), reno);
    // The sheet drawing caches this view's beyond lines under `sheet:<view id>`; a print after it reuses them.
    out[viewId] = hlrSegmentsNow(sectionBeyondHlrMeshes(scene.bodies), 'plan', `sheet:${viewId}`);
    // What stands behind glass (v128), for a view that shows it.
    const behind = settings.seeThroughGlass ? sectionGlass(scene.bodies).meshes : [];
    if (behind.length) out[glassKey(viewId)] = hlrSegmentsNow(behind, 'plan', `sheet:${glassKey(viewId)}`);
  }
  return out;
};
