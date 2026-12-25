/**
 * Actions for a selected **plan region** (v73). Picked by a corner it offers
 * Move and Delete node; picked by an edge, Push/pull and Add node (the same
 * set a wall run and node, a terrain boundary and a drawing boundary offer).
 * Add area / Subtract area run the shared region boolean draw flow (a
 * `planRegion` RegionTarget); a result that would split the region or hold a
 * hole is refused with a notice, since a region keeps one outline.
 * Delete removes the region. Its values (name, cut height, view top / depth)
 * live in Properties; the corner and midpoint handles still drag in the plan.
 */
import { useStore } from '@state/store';
import { MoveControls, PushPullControls, PushToDistanceBtn } from './shared';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { PalHead } from './PalHead';

export const PlanRegionActions = ({ regionId, edge, vertex }: { regionId: string; edge?: number; vertex?: number }) => {
  const region = useStore((s) => s.model.planRegions?.[regionId] ?? null);
  const move = useStore((s) => s.move);
  const pushpull = useStore((s) => s.pushpull);
  const deleteSelection = useStore((s) => s.deleteSelection);
  const startMovePlanRegionVertex = useStore((s) => s.startMovePlanRegionVertex);
  const startPushPullPlanRegion = useStore((s) => s.startPushPullPlanRegion);
  const insertPlanRegionVertex = useStore((s) => s.insertPlanRegionVertex);
  const deletePlanRegionVertex = useStore((s) => s.deletePlanRegionVertex);
  const setNotice = useStore((s) => s.setNotice);
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);

  // A running Move / Push/pull on this region takes over the palette.
  if (move && move.target.kind === 'planRegionVertex') return <MoveControls label="region node" />;
  if (pushpull && pushpull.target.kind === 'planRegion') return <PushPullControls label="region edge" />;
  if (!region) return null;

  const onNode = vertex !== undefined && vertex < region.outline.length;
  const onEdge = !onNode && edge !== undefined && edge < region.outline.length;
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{region.name ?? 'Plan region'}</span>
        <span className="palette-note">
          {onNode ? 'Node' : onEdge ? 'Edge' : `Cut at ${Math.round(region.cutHeight)} mm`}
        </span>
      </PalHead>
      <PalRow>
        {onNode && (
          <>
            <PalBtn icon="move" label="Move" title="Move this node" onClick={() => startMovePlanRegionVertex(regionId, vertex)} />
            <PalBtn
              icon="delete"
              label="Delete node"
              disabled={region.outline.length <= 3}
              title={region.outline.length <= 3 ? 'A plan region keeps at least 3 corners' : 'Delete this node'}
              onClick={() => {
                if (!deletePlanRegionVertex(regionId, vertex)) setNotice('A plan region keeps at least 3 corners.');
              }}
            />
          </>
        )}
        {onEdge && (
          <>
            <PalBtn icon="pushPull" label="Push/pull" title="Push/pull this edge" onClick={() => startPushPullPlanRegion(regionId, edge)} />
            <PushToDistanceBtn start={() => startPushPullPlanRegion(regionId, edge)} />
            <PalBtn icon="nodeAdd" label="Add node" title="Add a node at the middle of this edge" onClick={() => insertPlanRegionVertex(regionId, edge)} />
          </>
        )}
        <PalBtn icon="areaAdd" label="Add area" title="Add area: draw a shape overlapping the region to merge it in" onClick={() => startRegionAdd({ kind: 'planRegion', id: regionId })} />
        <PalBtn icon="areaSubtract" label="Subtract area" title="Subtract area: draw a shape overlapping the region to carve it out" onClick={() => startRegionSubtract({ kind: 'planRegion', id: regionId })} />
        <PalFill />
        <PalDelete label="Delete plan region" onClick={() => deleteSelection()} />
      </PalRow>
    </div>
  );
};
