/**
 * Palette of a selected **planting area** (v124). Picked whole: the shared
 * Move / Rotate / Mirror pills, New arrangement, Add and Subtract area,
 * Delete. Picked by a corner it offers Move and Delete node; by an edge,
 * Push/pull and Add node, as a plan region does. Its values are in Properties
 * (panels/kinds/PlantingAreaPanel.tsx).
 */
import { areaRings } from '@core/index';
import { useStore } from '@state/store';
import { MoveControls, PushPullControls, PushToDistanceBtn } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills } from './pills';
import { PalHead } from './PalHead';

export const PlantingAreaActions = ({ areaId, ring = 0, edge, vertex }: { areaId: string; ring?: number; edge?: number; vertex?: number }) => {
  const area = useStore((s) => s.model.plantingAreas?.[areaId] ?? null);
  const moving = useStore((s) => s.move?.target.kind === 'plantingAreaVertex');
  const pushing = useStore((s) => s.pushpull?.target.kind === 'plantingArea');
  const s = useStore.getState;
  if (moving) return <MoveControls label="area node" />;
  if (pushing) return <PushPullControls label="area edge" />;
  if (!area) return null;

  const pts = areaRings(area)[ring] ?? [];
  const onNode = vertex !== undefined && vertex < pts.length;
  const onEdge = !onNode && edge !== undefined && edge < pts.length;
  const last = pts.length <= 3;
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{area.name}</span>
        {(onNode || onEdge) && <span className="palette-note">{onNode ? 'Node' : 'Edge'}</span>}
      </PalHead>
      {!onNode && !onEdge && <TransformPills />}
      <PalRow>
        {onNode && (
          <>
            <PalBtn icon="move" label="Move" title="Move this node" onClick={() => s().startMovePlantingAreaVertex(areaId, ring, vertex)} />
            <PalBtn
              icon="delete"
              label="Delete node"
              disabled={last}
              title={last ? 'An outline keeps at least 3 corners' : 'Delete this node'}
              onClick={() => {
                if (s().deletePlantingAreaVertex(areaId, ring, vertex)) s().closePalette();
                else s().setNotice('The outline would cross itself.');
              }}
            />
          </>
        )}
        {onEdge && (
          <>
            <PalBtn icon="pushPull" label="Push/pull" title="Push/pull this edge" onClick={() => s().startPushPullPlantingArea(areaId, ring, edge)} />
            <PushToDistanceBtn start={() => s().startPushPullPlantingArea(areaId, ring, edge)} />
            <PalBtn icon="nodeAdd" label="Add node" title="Add a node at the middle of this edge" onClick={() => s().insertPlantingAreaVertex(areaId, ring, edge)} />
          </>
        )}
        {!onNode && !onEdge && (
          <PalBtn icon="reset" label="New arrangement" title="Place the plants of this area anew" onClick={() => s().newPlantingArrangement(areaId)} />
        )}
        <PalBtn
          icon="areaAdd"
          label="Add area"
          title="Add area: draw a shape overlapping the planting area to merge it in"
          onClick={() => s().startRegionAdd({ kind: 'plantingArea', id: areaId })}
        />
        <PalBtn
          icon="areaSubtract"
          label="Subtract area"
          title="Subtract area: draw a shape overlapping the planting area to carve it out (inside makes a hole)"
          onClick={() => s().startRegionSubtract({ kind: 'plantingArea', id: areaId })}
        />
        <PalFill />
        <PalDelete
          label="Delete planting area"
          onClick={() => {
            s().deletePlantingArea(areaId);
            s().closePalette();
          }}
        />
      </PalRow>
    </div>
  );
};
