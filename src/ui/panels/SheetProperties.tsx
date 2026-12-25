/**
 * Sheet properties, shown in the Properties panel while a sheet is open and
 * nothing on the canvas is selected (§4.3): a selected drawing shows the
 * Drawing editor (title, number, line-up for 2D drawings), else the Sheet
 * editor (number, name, group, template, text fields). Both live in DocRail,
 * which also serves the rows picked in the Navigator.
 */
import { useStore } from '@state/store';
import { DrawingRail, SheetRail } from './DocRail';

export const SheetProperties = () => {
  const activeSheetId = useStore((s) => s.activeSheetId);
  const exists = useStore((s) => !!(s.activeSheetId && s.model.sheets[s.activeSheetId]));
  const selectedDrawing = useStore((s) => s.selectedDrawing);

  if (!activeSheetId || !exists) return null;
  // A selected drawing shows ITS properties (crop and delete are also in its palette).
  if (selectedDrawing && selectedDrawing.sheetId === activeSheetId)
    return <DrawingRail sheetId={activeSheetId} viewportId={selectedDrawing.viewportId} />;
  return <SheetRail sheetId={activeSheetId} />;
};
