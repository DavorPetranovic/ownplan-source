import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { MoveControls } from './shared';
import { PalRow, PalBtn, PalFill } from './pills';
import { NumberInput } from '../NumberInput';
import { PalHead } from './PalHead';

/** Boundary-point palette: set the elevation (Z) of one terrain boundary vertex. */
export const BoundaryPointActions = ({ palette }: { palette: PaletteState }) => {
  const t = palette.target;
  const terrainId = t.kind === 'boundaryPoint' ? t.terrainId : '';
  const index = t.kind === 'boundaryPoint' ? t.index : -1;
  const move = useStore((s) => s.move);
  const vertex = useStore((s) => s.model.terrains[terrainId]?.boundary[index]);
  const setElevation = useStore((s) => s.setTerrainBoundaryElevation);
  const startMoveBoundaryVertex = useStore((s) => s.startMoveBoundaryVertex);
  const deleteBoundaryVertex = useStore((s) => s.deleteBoundaryVertex);
  const count = useStore((s) => s.model.terrains[terrainId]?.boundary.length ?? 0);

  // A boundary-vertex move takes over the palette (shared MoveControls HUD).
  if (move && move.target.kind === 'boundaryVertex') return <MoveControls label="boundary vertex" />;

  if (!vertex) return null;
  const z = Math.round(vertex[2]);

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">Boundary point</span>
        <span className="palette-note">
          ({Math.round(vertex[0])}, {Math.round(vertex[1])})
        </span>
      </PalHead>
      <PalRow>
        <PalBtn icon="move" label="Move" onClick={() => startMoveBoundaryVertex(terrainId, index)} />
        <PalBtn
          icon="delete"
          label="Delete vertex"
          disabled={count <= 3}
          title={count <= 3 ? 'A boundary keeps at least 3 vertices' : 'Delete this vertex'}
          onClick={() => deleteBoundaryVertex(terrainId, index)}
        />
        <PalFill />
        <label className="pal-field" title="Elevation (mm)">
          <span>Z</span>
          <NumberInput aria-label="Elevation" value={z} onCommit={(v) => setElevation(terrainId, index, v)} />
        </label>
      </PalRow>
    </div>
  );
};
