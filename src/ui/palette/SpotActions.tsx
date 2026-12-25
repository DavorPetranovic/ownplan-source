import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { PalRow, PalFill, PalDelete } from './pills';
import { NumberInput } from '../NumberInput';
import { PalHead } from './PalHead';

/** Spot-height palette: set the point's elevation, or delete it. */
export const SpotActions = ({ palette }: { palette: PaletteState }) => {
  const t = palette.target;
  const terrainId = t.kind === 'spot' ? t.terrainId : '';
  const pointId = t.kind === 'spot' ? t.id : '';
  const point = useStore((s) => s.model.terrains[terrainId]?.points[pointId]);
  const setElevation = useStore((s) => s.setTerrainPointElevation);
  const deletePoint = useStore((s) => s.deleteTerrainPoint);

  if (!point) return null;
  const z = Math.round(point.position[2]);

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">Spot height</span>
        <span className="palette-note">
          ({Math.round(point.position[0])}, {Math.round(point.position[1])})
        </span>
      </PalHead>
      <PalRow>
        <label className="pal-field" title="Elevation (mm)">
          <span>Z</span>
          <NumberInput aria-label="Elevation" value={z} onCommit={(v) => setElevation(terrainId, pointId, v)} />
        </label>
        <PalFill />
        <PalDelete label="Delete point" onClick={() => deletePoint(terrainId, pointId)} />
      </PalRow>
    </div>
  );
};
