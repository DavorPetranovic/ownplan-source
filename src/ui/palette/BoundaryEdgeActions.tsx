import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { MoveControls, PushPullControls, PushToDistanceBtn } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { PalHead } from './PalHead';

/**
 * Boundary-edge palette: the terrain's outline picked as a line, exposing the
 * outline's pen + line type (one style for the whole boundary loop — dev-note
 * bug: these had no plan-side control because the boundary wasn't pickable).
 */
export const BoundaryEdgeActions = ({ palette }: { palette: PaletteState }) => {
  const t = palette.target;
  const terrainId = t.kind === 'boundaryEdge' ? t.terrainId : '';
  const index = t.kind === 'boundaryEdge' ? t.index : -1;
  const hole = t.kind === 'boundaryEdge' ? t.hole : undefined;
  const model = useStore((s) => s.model);
  const move = useStore((s) => s.move);
  const pushpull = useStore((s) => s.pushpull);
  const setTerrainPen = useStore((s) => s.setTerrainPen);
  const setTerrainLineType = useStore((s) => s.setTerrainLineType);
  const deleteTerrainHole = useStore((s) => s.deleteTerrainHole);
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);
  const startPushPullTerrainBoundary = useStore((s) => s.startPushPullTerrainBoundary);
  const addBoundaryVertex = useStore((s) => s.addBoundaryVertex);

  // An active push-pull / vertex move on this boundary takes over the palette.
  if (pushpull && pushpull.target.kind === 'terrainBoundary')
    return <PushPullControls label={hole !== undefined ? 'hole edge' : 'boundary edge'} />;
  if (move && move.target.kind === 'boundaryVertex') return <MoveControls label="boundary vertex" />;

  const terrain = model.terrains[terrainId];
  if (!terrain) return null;
  const pens = Object.values(model.pens);
  const lineTypes = Object.values(model.lineTypes);

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{hole !== undefined ? 'Hole edge' : 'Boundary edge'}</span>
        <span className="palette-note" title="Pen and line type apply to the whole outline">
          {terrain.name}
        </span>
      </PalHead>
      <PalRow>
        <PalBtn icon="pushPull" label="Push/pull" title="Push/pull this segment" onClick={() => startPushPullTerrainBoundary(terrainId, index, hole)} />
        <PushToDistanceBtn start={() => startPushPullTerrainBoundary(terrainId, index, hole)} />
        {hole === undefined && (
          <PalBtn icon="nodeAdd" label="Add vertex" title="Add a vertex (splits this segment)" onClick={() => addBoundaryVertex(terrainId, index)} />
        )}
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
        <PalFill />
        {hole !== undefined && (
          <PalDelete label="Delete hole" title="Delete hole (fill it back in)" onClick={() => deleteTerrainHole(terrainId, hole)} />
        )}
      </PalRow>

      <div className="palette-label">Pen</div>
      <select value={terrain.penId ?? ''} onChange={(e) => setTerrainPen(terrainId, e.target.value || null)}>
        <option value="">Default</option>
        {pens.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>

      <div className="palette-label">Line type</div>
      <select
        value={terrain.lineTypeId ?? ''}
        onChange={(e) => setTerrainLineType(terrainId, e.target.value || null)}
      >
        <option value="">Default (solid)</option>
        {lineTypes.map((lt) => (
          <option key={lt.id} value={lt.id}>
            {lt.name}
          </option>
        ))}
      </select>
    </div>
  );
};
