/**
 * The Properties of a 3D view on a sheet (v129): printed as lines or as a
 * picture, what the picture is, and whether the view or the model has changed
 * since it was taken.
 */
import { useMemo } from 'react';
import { drawingPicture, pictureBytes, pictureState, type Id, type SceneModel, type Viewport } from '@core/index';
import { useStore } from '@state/store';
import { picturesToUpdate, updatePictures, usePictureJob } from '@render/picture/pictureJob';

/** Lines or Picture. Choosing Picture takes the first one, and the drawing turns to it once it is there. */
export const PrintAs = ({ sheetId, vp }: { sheetId: Id; vp: Viewport }) => {
  const job = usePictureJob((s) => s.job);
  const taking = !!job?.drawings.some((d) => d.sheetId === sheetId && d.viewportId === vp.id);
  return (
    <label className="settings-field">
      <span>Print as</span>
      <select
        value={vp.picture || taking ? 'picture' : 'lines'}
        disabled={!!job}
        onChange={(e) => {
          if (e.target.value === 'picture') void updatePictures([{ sheetId, viewportId: vp.id }]);
          else {
            useStore.getState().ensureHostActive();
            useStore.getState().clearDrawingPicture(sheetId, vp.id);
          }
        }}
      >
        <option value="lines">Lines</option>
        <option value="picture">Picture</option>
      </select>
    </label>
  );
};

const size = (bytes: number): string => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

/** The picture's pixels and its share of the file, and a quiet word when it is out of date. */
export const PictureLine = ({ model, vp }: { model: SceneModel; vp: Viewport }) => {
  const p = drawingPicture(model, vp);
  const changed = useMemo(() => pictureState(model, vp) === 'changed', [model, vp]);
  if (!p) return null;
  return (
    <p className="muted small">
      {p.image.width} x {p.image.height} px, {size(pictureBytes(p))}
      {changed && (
        <>
          <br />
          Changed since it was taken
        </>
      )}
    </p>
  );
};

/** On a sheet with several pictures out of date: take them all in one go. */
export const UpdateAllPictures = ({ model, sheetId }: { model: SceneModel; sheetId: Id }) => {
  const busy = usePictureJob((s) => !!s.job);
  const old = useMemo(() => picturesToUpdate(model, sheetId), [model, sheetId]);
  if (old.length < 2) return null;
  return (
    <p className="muted small">
      <button className="linklike" disabled={busy} onClick={() => void updatePictures(old)}>
        Update {old.length} pictures
      </button>
    </p>
  );
};
