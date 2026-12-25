import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { MoveControls } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { PalHead } from './PalHead';

/**
 * Wall baseline-vertex palette: move / insert / delete a single node of the
 * wall's baseline polyline (the body re-derives). Mirrors the contour-vertex
 * palette; a move takes over the palette with the shared MoveControls HUD.
 */
export const WallVertexActions = ({ palette }: { palette: PaletteState }) => {
  const t = palette.target;
  const wallId = t.kind === 'wallVertex' ? t.wallId : '';
  const index = t.kind === 'wallVertex' ? t.index : -1;
  const wallIds = t.kind === 'wallVertex' ? t.wallIds : undefined;
  const move = useStore((s) => s.move);
  const vertex = useStore((s) => s.model.walls[wallId]?.baseline[index]);
  const startMoveWallVertex = useStore((s) => s.startMoveWallVertex);
  const insertWallVertex = useStore((s) => s.insertWallVertex);
  const deleteWallVertex = useStore((s) => s.deleteWallVertex);
  const beginGlueWallVertex = useStore((s) => s.beginGlueWallVertex);

  if (move && move.target.kind === 'wallVertex') return <MoveControls label="wall node" />;
  if (!vertex) return null;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">Wall node</span>
        <span className="palette-note">
          ({Math.round(vertex[0])}, {Math.round(vertex[1])})
        </span>
      </PalHead>
      <PalRow>
        <PalBtn icon="move" label="Move" title="Move node" onClick={() => startMoveWallVertex(wallId, index, wallIds)} />
        <PalBtn icon="nodeAdd" label="Add node" title="Add a node after this one" onClick={() => insertWallVertex(wallId, index)} />
        <PalBtn icon="glue" label="Glue to vertex" title="Glue to a vertex (pick it next)" onClick={() => beginGlueWallVertex(wallId, index)} />
        <PalFill />
        <PalDelete label="Delete node" onClick={() => deleteWallVertex(wallId, index)} />
      </PalRow>
    </div>
  );
};
