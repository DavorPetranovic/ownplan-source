import { useState } from 'react';
import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { docOps, drawingNumber, drawingScaleOf, drawingTakesCrop, drawingTitle, pictureViewOf, scaleLabel, sheetNumberOf, type SceneModel } from '@core/index';
import { updatePictures, usePictureJob } from '@render/picture/pictureJob';
import { sheetsInNavigatorOrder } from '@ui/navigator/navModel';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { Icon } from '../Icon';
import { PalHead } from './PalHead';

/** The datum and tooltip of a sheet that already shows the drawing's view. */
export const ON_THAT_SHEET = 'On that sheet';
export const ON_THAT_SHEET_TITLE = 'That sheet already has a drawing of this view';

/** Every sheet but `exceptId`, in the order the Navigator lists them (grouped, then ungrouped). */
export const otherSheets = (m: SceneModel, exceptId: string) => sheetsInNavigatorOrder(m).filter((sh) => sh.id !== exceptId);

/**
 * Drawing (placed view on a layout) palette — the sheet-side sibling of
 * {@link FilledRegionActions}, so drawings edit like every other area in the
 * app: Crop replaces the boundary with a dragged rectangle; Add / Subtract
 * area are the shared region draw (a `drawingCrop` RegionTarget: point to
 * point, rectangle or rotated rectangle, drawn on the sheet) unioned into or
 * carved from the crop (the boundary behaves like a polyline — its edges can
 * also be pushed/pulled directly with the handles shown while the drawing is
 * selected); Clear crop restores the full view.
 */
export const DrawingActions = ({ palette }: { palette: PaletteState }) => {
  const target = palette.target.kind === 'drawing' ? palette.target : null;
  const sheet = useStore((s) => (target ? s.model.sheets[target.sheetId] : undefined));
  const vp = target && sheet ? sheet.viewports[target.id] : undefined;
  const view = useStore((s) => (vp ? s.model.views[vp.viewId] : undefined));
  const startSheetTool = useStore((s) => s.startSheetTool);
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);
  const setViewportClip = useStore((s) => s.setViewportClip);
  const removeViewport = useStore((s) => s.removeViewport);
  const closePalette = useStore((s) => s.closePalette);
  const model = useStore((s) => s.model);
  const spaces = useStore((s) => s.spaces);
  const moveDrawingToSheet = useStore((s) => s.moveDrawingToSheet);
  const fitDrawingFrame = useStore((s) => s.fitDrawingFrame);
  const taking = usePictureJob((s) => !!s.job);
  const [moveOpen, setMoveOpen] = useState(false);

  // A 2D drawing (A4) has no view; it moves, titles and deletes like any drawing.
  if (!target || !sheet || !vp || (!view && !vp.itemId && !vp.scheduleId)) return null;
  // A 2D drawing is not cropped, nor a view of one (v115); a picture's frame is its crop (v129).
  const crops = drawingTakesCrop(model, vp);
  const picture = !!pictureViewOf(model, vp);
  const scale = picture ? null : drawingScaleOf(model, sheet, vp);
  const others = otherSheets(model, target.sheetId);

  return (
    <div className="palette-body">
      <PalHead><span className="palette-title">
        {drawingNumber(sheet.viewports, vp.id)} · {drawingTitle(model, vp, spaces)}
      </span></PalHead>
      <div className="palette-note">
        {vp.scheduleId ? 'Schedule' : vp.itemId ? (vp.alignWith ? '2D drawing · lined up' : '2D drawing') : picture ? 'Picture' : 'Drawing'}
        {scale ? ` · ${scaleLabel(scale)}` : ''}
        {vp.clip && crops ? ' · cropped' : ''}
      </div>
      <PalRow>
        {picture && (
          <PalBtn
            icon="reset"
            label="Update picture"
            title="Take the picture again from its 3D view"
            disabled={taking}
            onClick={() => {
              void updatePictures([{ sheetId: target.sheetId, viewportId: vp.id }]);
              closePalette();
            }}
          />
        )}
        {crops && (
          <>
            <PalBtn
              icon="crop"
              label="Crop"
              title="Crop: drag a rectangle, it becomes the drawing's boundary (its edges also drag directly)"
              onClick={() => startSheetTool('crop', target.sheetId, vp.id)}
            />
            <PalBtn
              icon="areaAdd"
              label="Add area"
              title="Add area: draw a shape overlapping the drawing to merge it in"
              onClick={() => startRegionAdd({ kind: 'drawingCrop', sheetId: target.sheetId, viewportId: vp.id })}
            />
            <PalBtn
              icon="areaSubtract"
              label="Subtract area"
              title="Subtract area: draw a shape overlapping the drawing to carve it out"
              onClick={() => startRegionSubtract({ kind: 'drawingCrop', sheetId: target.sheetId, viewportId: vp.id })}
            />
            {vp.clip && (
              <PalBtn
                icon="cropClear"
                label="Clear crop"
                title="Clear crop (show the drawing's full content)"
                onClick={() => {
                  setViewportClip(target.sheetId, vp.id, null);
                  closePalette();
                }}
              />
            )}
          </>
        )}
        {!picture && !vp.scheduleId && !vp.alignWith && (
          <PalBtn
            icon="fit"
            label="Fit frame"
            title="Fit frame: size it to what the drawing shows now, without a crop"
            onClick={() => {
              fitDrawingFrame(target.sheetId, vp.id);
              closePalette();
            }}
          />
        )}
        {others.length > 0 && (
          <div className="pal-pill">
            <button
              aria-label="Move to sheet"
              aria-expanded={moveOpen}
              aria-haspopup="menu"
              title="Move this drawing to another sheet"
              className={moveOpen ? 'open' : undefined}
              onClick={() => setMoveOpen((o) => !o)}
            >
              <Icon name="moveSheet" size={15} />
              <Icon name="caretDown" size={10} />
            </button>
          </div>
        )}
        <PalFill />
        <PalDelete
          label="Delete drawing"
          onClick={() => {
            removeViewport(target.sheetId, vp.id);
            closePalette();
          }}
        />
      </PalRow>
      {moveOpen && others.length > 0 && (
        <div className="palette-sublist" role="menu" aria-label="Move to sheet">
          {others.map((sh) => {
            // A sheet that already shows this view is listed but disabled,
            // as in the Place view picker; the op refuses it too.
            const onIt = docOps.drawingViewOnSheet(model, target.sheetId, vp.id, sh.id);
            return (
              <button
                key={sh.id}
                role="menuitem"
                className="palette-action"
                disabled={onIt}
                aria-disabled={onIt}
                title={onIt ? ON_THAT_SHEET_TITLE : undefined}
                onClick={() => {
                  if (onIt) return;
                  if (moveDrawingToSheet(target.sheetId, vp.id, sh.id)) closePalette();
                }}
              >
                {sheetNumberOf(model, sh)} {sh.name}
                {onIt && <span className="muted"> · {ON_THAT_SHEET}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
