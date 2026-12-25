import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { PalRow, PalFill, PalDelete } from './pills';
import { NumberInput } from '../NumberInput';
import { PalHead } from './PalHead';

/** Contour palette: set the contour's elevation, or delete it. */
export const ContourActions = ({ palette }: { palette: PaletteState }) => {
  const t = palette.target;
  const terrainId = t.kind === 'contour' ? t.terrainId : '';
  const contourId = t.kind === 'contour' ? t.id : '';
  const contour = useStore((s) => s.model.terrains[terrainId]?.contours[contourId]);
  const setElevation = useStore((s) => s.setTerrainContourElevation);
  const deleteContour = useStore((s) => s.deleteTerrainContour);

  if (!contour) return null;
  const z = Math.round(contour.points[0]?.[2] ?? 0);

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">Contour</span>
        <span className="palette-note" title="Click a vertex to move, add or delete it">
          {contour.points.length} vertices{contour.closed ? ' · closed' : ''}
        </span>
      </PalHead>
      <PalRow>
        <label className="pal-field" title="Elevation (mm)">
          <span>Z</span>
          <NumberInput aria-label="Elevation" value={z} onCommit={(v) => setElevation(terrainId, contourId, v)} />
        </label>
        <PalFill />
        <PalDelete label="Delete contour" onClick={() => deleteContour(terrainId, contourId)} />
      </PalRow>
    </div>
  );
};
