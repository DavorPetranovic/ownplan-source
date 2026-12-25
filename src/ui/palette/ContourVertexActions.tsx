import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { MoveControls } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { PalHead } from './PalHead';

/**
 * Contour-vertex palette: move this vertex (CAD move, like an edge vertex), add a
 * new vertex after it (then position it), or delete it.
 */
export const ContourVertexActions = ({ palette }: { palette: PaletteState }) => {
  const t = palette.target;
  const terrainId = t.kind === 'contourVertex' ? t.terrainId : '';
  const contourId = t.kind === 'contourVertex' ? t.contourId : '';
  const index = t.kind === 'contourVertex' ? t.index : -1;
  const move = useStore((s) => s.move);
  const vertex = useStore((s) => s.model.terrains[terrainId]?.contours[contourId]?.points[index]);
  const startMoveContourVertex = useStore((s) => s.startMoveContourVertex);
  const addContourVertex = useStore((s) => s.addContourVertex);
  const deleteContourVertex = useStore((s) => s.deleteContourVertex);

  // A contour-vertex move takes over the palette (shared MoveControls HUD).
  if (move && move.target.kind === 'contourVertex') return <MoveControls label="contour vertex" />;

  if (!vertex) return null;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">Contour vertex</span>
        <span className="palette-note">
          ({Math.round(vertex[0])}, {Math.round(vertex[1])}) · {Math.round(vertex[2])} mm
        </span>
      </PalHead>
      <PalRow>
        <PalBtn icon="move" label="Move" onClick={() => startMoveContourVertex(terrainId, contourId, index)} />
        <PalBtn icon="nodeAdd" label="Add vertex" title="Add a vertex after this one" onClick={() => addContourVertex(terrainId, contourId, index)} />
        <PalFill />
        <PalDelete label="Delete vertex" onClick={() => deleteContourVertex(terrainId, contourId, index)} />
      </PalRow>
    </div>
  );
};
