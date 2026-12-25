/**
 * The Place view picker (UI-60 / UI-62, A4): one list for the Sheets tab's
 * Place view button and the open sheet's own Place view button. Each view
 * shows its kind icon, name and scale; picking one arms the open sheet, so a
 * ghost frame at natural size follows the cursor and a click drops it centred
 * (UI-61). 3D views are listed but disabled, with the reason. The 2D drawings
 * follow: lined up with a plan drawing already on the sheet (placed at once,
 * stacked by shared coordinates, follow-up 1 B), or on their own (armed like
 * a view).
 */
import {
  drawingTitle,
  modelViewOf,
  resolveViewSettings,
  type ProjectItems,
  type SceneModel,
  type Sheet,
  schedulesOf,
} from '@core/index';
import { useStore } from '@state/store';
import type { MenuLine } from './DocNavigator';
import { viewIcon } from './navModel';

const st = () => useStore.getState();

/** The datum and tooltip of a view the open sheet already shows. */
export const ON_THIS_SHEET = 'On this sheet';
export const ON_THIS_SHEET_TITLE = 'Already placed on this sheet';

/** Tooltip of the plain 2D drawing line, next to its lined-up siblings. */
export const PLACE_ON_ITS_OWN_TITLE = 'Placed as a drawing of its own, where you click';

/** The picker's lines for the open sheet. */
export const placeMenuLines = (host: SceneModel, sheet: Sheet, items: ProjectItems): MenuLine[] => {
  const views = Object.values(host.views).sort(
    (a, b) =>
      Number(a.kind === '3d') - Number(b.kind === '3d') ||
      a.kind.localeCompare(b.kind) ||
      a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
  // A view already drawn on this sheet is listed but disabled: a second copy
  // on the same sheet is never what the picker is for (another sheet may hold it).
  const onSheet = new Set(Object.values(sheet.viewports).filter((vp) => !vp.itemId).map((vp) => vp.viewId));
  const lines: MenuLine[] = views.map((v) =>
    onSheet.has(v.id)
      ? { label: v.name, icon: viewIcon(v, host), datum: ON_THIS_SHEET, title: ON_THIS_SHEET_TITLE, disabled: true, onClick: () => {} }
      : {
          label: v.name,
          icon: viewIcon(v, host),
          datum: `1:${resolveViewSettings(v, host).scale}`,
          onClick: () => st().armSheetPlace({ kind: 'view', id: v.id }),
        },
  );
  // Schedules (v111) print at 1:1 on paper.
  const scheds = schedulesOf(host);
  if (scheds.length) {
    if (lines.length) lines.push({ sep: true });
    for (const sc of scheds)
      lines.push({ label: sc.name, icon: 'schedule', onClick: () => st().armSheetPlace({ kind: 'schedule', id: sc.id }) });
  }
  if (!items.drawings2d.length) return lines.length ? lines : [{ label: 'No views to place', disabled: true, onClick: () => {} }];
  const plans = Object.values(sheet.viewports).filter((vp) => modelViewOf(host, vp)?.kind === 'plan');
  if (lines.length) lines.push({ sep: true });
  for (const it of items.drawings2d) {
    for (const p of plans) {
      const label = `${it.name}, lined up with ${drawingTitle(host, p)}`;
      // Already lined up with this plan drawing: listed, disabled, like a placed view.
      const placed = Object.values(sheet.viewports).some((vp) => vp.itemId === it.id && vp.alignWith === p.id);
      if (placed) {
        lines.push({ label, icon: 'drafting', datum: ON_THIS_SHEET, title: ON_THIS_SHEET_TITLE, disabled: true, onClick: () => {} });
        continue;
      }
      lines.push({
        label,
        icon: 'drafting',
        title: 'Stacked on the plan drawing, lined up by shared coordinates',
        onClick: () => {
          const id = st().placeItemDrawing(sheet.id, it.id, { alignWith: p.id });
          if (id) st().selectDrawing({ sheetId: sheet.id, viewportId: id });
        },
      });
    }
    lines.push({
      label: it.name,
      icon: 'drafting',
      datum: '1:100',
      title: PLACE_ON_ITS_OWN_TITLE,
      onClick: () => st().armSheetPlace({ kind: 'item', id: it.id }),
    });
  }
  return lines;
};
