/**
 * DXF export commands (G28): File > Export View as DXF writes the view the
 * plan shows in model space at 1:1 mm; File > Export Sheet as DXF writes the
 * open sheet in paper space at paper mm (core/export/dxf.ts). DWG is not
 * offered: there is no licence-clean DWG writer.
 */
import {
  viewToDxf,
  sheetToDxf,
  dxfFileName,
  sheetNumberOf,
  draftIssueContexts,
  type SceneModel,
  type View,
  type Id,
  viewOf,
  viewResolveModelOf,
} from '@core/index';
import { hostModel, useStore, type AppState } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { downloadFile } from '@state/download';
import { precomputeSectionBeyond, precomputeSectionBeyondForViews } from '@render/projection/sectionExport';
import { planPrintOptionsFor, precomputePlanProjectionsForViews } from '@render/projection/planExport';
import { UNDERLAY_LOADING_NOTICE, itemsForRenderReady } from '@state/itemDrawings';
import { registerCommands } from './registry';

/** The notice when a view has nothing to write. */
export const DXF_EMPTY_NOTICE = 'Nothing to export in this view';

/**
 * The view a view export writes: the open view, else a plan of the active
 * storey at the model's 1:100. Null for a 3D view (it has no drawing yet).
 */
export const dxfExportView = (m: SceneModel, activeViewId: Id | null, activeLevelId: Id): View | null => {
  const open = activeViewId ? m.views[activeViewId] : undefined;
  if (open) return open.kind === '3d' ? null : open;
  const level = m.levels[activeLevelId];
  return { id: 'dxf-export', name: level?.name ?? 'Plan', kind: 'plan', levelId: activeLevelId, scale: 100 };
};

/** The model the open view exports from: a 2D drawing's view resolves against its drawing (v115). */
const exportModelOf = (s: AppState) => {
  const v = viewOf(s, s.activeViewId);
  return (v && viewResolveModelOf(s, v)) ?? s.model;
};

const activeSheet = (s: AppState) => (s.activeSheetId ? hostModel(s).sheets[s.activeSheetId] : undefined);

registerCommands([
  {
    id: 'file.exportDxfView',
    takesOut: true,
    label: 'Export View as DXF',
    menu: 'file',
    group: 'Export',
    order: 51,
    description: 'Export the open view as a DXF at 1:1 mm, with its layers, pens, line types and texts.',
    enabled: (s) => !!dxfExportView(exportModelOf(s), s.activeViewId, s.activeLevelId),
    run: (s) => {
      const m = exportModelOf(s);
      const view = dxfExportView(m, s.activeViewId, s.activeLevelId);
      if (!view) return;
      const text = viewToDxf(m, view, {
        sectionBeyond: precomputeSectionBeyondForViews(m, [view]),
        planCut: useDisplayPrefs.getState().planCut,
        planProjections: precomputePlanProjectionsForViews(m, [view]),
        issueBySheet: draftIssueContexts(useStore.getState().issues),
      });
      if (!text) return useStore.getState().setNotice(DXF_EMPTY_NOTICE);
      downloadFile(dxfFileName(view.name), text, 'application/dxf');
    },
  },
  {
    id: 'file.exportDxfSheet',
    takesOut: true,
    label: 'Export Sheet as DXF',
    menu: 'file',
    group: 'Export',
    order: 52,
    description: 'Export the open sheet as a DXF at paper size, one drawing unit per paper mm.',
    enabled: (s) => !!activeSheet(s),
    run: async (s) => {
      const sheet = activeSheet(s);
      if (!sheet) return;
      const m = hostModel(s);
      // Waits for the 2D drawings' DXF underlays, as the PDF export does.
      const items = await itemsForRenderReady(useStore.getState, m, [sheet.id]);
      if (!items) return useStore.getState().setNotice(UNDERLAY_LOADING_NOTICE);
      const text = sheetToDxf(m, sheet.id, {
        items,
        masters: s.mastersForRender(),
        sectionBeyond: precomputeSectionBeyond(m, [sheet.id]),
        issueBySheet: draftIssueContexts(useStore.getState().issues),
        ...planPrintOptionsFor(m, [sheet.id]),
      });
      downloadFile(dxfFileName(sheetNumberOf(m, sheet), sheet.name), text, 'application/dxf');
    },
  },
]);
