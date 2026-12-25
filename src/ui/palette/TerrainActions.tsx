import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { SolidOpList } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills, SolidOpsPill } from './pills';
import { PalHead } from './PalHead';

/**
 * Terrain (site mesh) palette: move, open to add contours, spot heights and
 * material regions, add or subtract area, or delete it. Its material, pen and
 * layer are in Properties.
 */
export const TerrainActions = ({ palette }: { palette: PaletteState }) => {
  const terrainId = palette.target.kind === 'terrain' ? palette.target.id : '';
  const terrain = useStore((s) => s.model.terrains[terrainId]);
  const enterTerrain = useStore((s) => s.enterTerrain);
  const deleteTerrain = useStore((s) => s.deleteTerrain);
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);
  const activeTerrainId = useStore((s) => s.activeTerrainId);

  if (!terrain) return null;
  const contourCount = Object.keys(terrain.contours).length;
  const pointCount = Object.keys(terrain.points).length;
  const regionCount = Object.keys(terrain.regions).length;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{terrain.name}</span>
        <span className="palette-note">
          {contourCount} contour{contourCount === 1 ? '' : 's'} · {pointCount} point
          {pointCount === 1 ? '' : 's'} · {regionCount} region{regionCount === 1 ? '' : 's'}
        </span>
      </PalHead>
      <TransformPills />
      <PalRow>
        <PalBtn
          icon="open"
          label="Open"
          title="Open the terrain to add contours, spot heights and material regions"
          onClick={() => enterTerrain(terrainId)}
        />
        <PalBtn
          icon="areaAdd"
          label="Add area"
          title="Add area: draw a shape overlapping the terrain edge to extend it"
          onClick={() => startRegionAdd({ kind: 'terrain', id: terrainId })}
        />
        <PalBtn
          icon="areaSubtract"
          label="Subtract area"
          title="Subtract area: overlap the edge to cut it back, or draw fully inside to punch a hole"
          onClick={() => startRegionSubtract({ kind: 'terrain', id: terrainId })}
        />
        {/* Solid ops (v76): the terrain as a boolean target; hidden while the terrain is open. */}
        {!activeTerrainId && <SolidOpsPill targetId={terrainId} />}
        <PalFill />
        <PalDelete label="Delete terrain" onClick={() => deleteTerrain(terrainId)} />
      </PalRow>
      {!activeTerrainId && <SolidOpList targetId={terrainId} />}
    </div>
  );
};
