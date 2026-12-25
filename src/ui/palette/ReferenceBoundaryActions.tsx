/**
 * Palettes of an underlay's boundary parts (its crop, else its frame), picked
 * on the canvas as a fill's outline is: the underlay stays selected and the
 * part lives on the palette target.
 *  - Edge: Move (the shared Move: base point, then destination, typed X / Y),
 *    Push/pull, Add vertex (the split command: the distances to both ends sit
 *    in boxes on the edge, Tab to type) and Divide. A closed ring loses corners
 *    through Delete vertex, so an edge has no Delete (as a plan region's or a
 *    drawing boundary's).
 *  - Corner: Move (the shared Move, starting on the corner) and Delete vertex
 *    (the outer ring keeps 3 corners; a hole of 3 goes).
 * The running command takes the palette over with its HUD.
 */
import { underlayRings, type Reference } from '@core/index';
import { useStore } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import { MoveControls, PushPullControls, PushToDistanceBtn } from './shared';
import { SplitControls } from './EdgeActions';
import { PalRow, PalBtn, PalFill, PalDelete } from './pills';
import { PalHead } from './PalHead';

/** The underlay's boundary rings (local frame), following its DXF's bounds as they load. */
const useRings = (reference: Reference | null) => {
  const prepared = useDxfDrawings((s) => {
    const e = reference ? s.entries[reference.id] : undefined;
    return e?.status === 'ready' ? e.prepared : undefined;
  });
  return reference ? underlayRings(reference, prepared) : null;
};

/** "<name> actions": back to the whole underlay's palette, where this one stands. */
const ParentBtn = ({ reference }: { reference: Reference }) => {
  const openPalette = useStore((s) => s.openPalette);
  const at = useStore((s) => s.palette);
  return (
    <PalBtn
      icon="parent"
      label={`${reference.name} actions`}
      onClick={() => openPalette({ kind: 'reference', id: reference.id }, at?.x ?? 0, at?.y ?? 0)}
    />
  );
};

export const ReferenceEdgeActions = ({ referenceId, ring, edge }: { referenceId: string; ring: number; edge: number }) => {
  const reference = useStore((s) => s.model.references[referenceId] ?? null);
  const rings = useRings(reference);
  const running = useStore((s) => {
    const same = (t: { id: string; ring: number; edge: number }) => t.id === referenceId && t.ring === ring && t.edge === edge;
    if (s.move?.target.kind === 'referenceEdge' && same(s.move.target)) return 'move';
    if (s.pushpull?.target.kind === 'referenceEdge' && same(s.pushpull.target)) return 'pushpull';
    if (s.split?.target.kind === 'referenceEdge' && same(s.split.target)) return 'split';
    return null;
  });
  const startMove = useStore((s) => s.startMoveReferenceEdge);
  const startPushPull = useStore((s) => s.startPushPullReferenceEdge);
  const startSplit = useStore((s) => s.startSplitReferenceEdge);

  const startDivide = useStore((s) => s.startDivide);

  const r = rings?.[ring];
  if (!reference || !r || edge < 0 || edge >= r.length) return null;
  const label = ring === 0 ? 'underlay edge' : 'hole edge';
  if (running === 'move') return <MoveControls label={label} />;
  if (running === 'pushpull') return <PushPullControls label={label} />;
  if (running === 'split') return <SplitControls label={label} />;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{reference.name}</span>
        <span className="palette-note">{ring === 0 ? 'Edge' : 'Hole edge'}</span>
      </PalHead>
      <PalRow>
        <PalBtn icon="move" label="Move" title="Move: pick a base point, then the destination" onClick={() => startMove(referenceId, ring, edge)} />
        <PalBtn icon="pushPull" label="Push/pull" onClick={() => startPushPull(referenceId, ring, edge)} />
        <PushToDistanceBtn start={() => startPushPull(referenceId, ring, edge)} />
        <PalBtn icon="nodeAdd" label="Add vertex" onClick={() => startSplit(referenceId, ring, edge)} />
        <PalBtn
          icon="divide"
          label="Divide"
          title="Divide into equal parts"
          onClick={() => startDivide({ kind: 'referenceEdge', id: referenceId, ring, edge })}
        />
        <ParentBtn reference={reference} />
      </PalRow>
    </div>
  );
};

export const ReferenceVertexActions = ({ referenceId, ring, vertex }: { referenceId: string; ring: number; vertex: number }) => {
  const reference = useStore((s) => s.model.references[referenceId] ?? null);
  const rings = useRings(reference);
  const moving = useStore(
    (s) =>
      s.move?.target.kind === 'referenceVertex' &&
      s.move.target.id === referenceId &&
      s.move.target.ring === ring &&
      s.move.target.index === vertex,
  );
  const startMove = useStore((s) => s.startMoveReferenceVertex);
  const deleteVertex = useStore((s) => s.deleteReferenceVertex);

  const r = rings?.[ring];
  if (!reference || !r || vertex < 0 || vertex >= r.length) return null;
  const label = ring === 0 ? 'underlay corner' : 'hole corner';
  if (moving) return <MoveControls label={label} />;
  const keeps = ring === 0 && r.length <= 3;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{reference.name}</span>
        <span className="palette-note">{ring === 0 ? 'Corner' : 'Hole corner'}</span>
      </PalHead>
      <PalRow>
        <PalBtn icon="move" label="Move" title="Move this corner" onClick={() => startMove(referenceId, ring, vertex)} />
        <ParentBtn reference={reference} />
        <PalFill />
        <PalDelete
          label="Delete vertex"
          disabled={keeps}
          title={keeps ? 'An underlay keeps at least 3 corners' : ring > 0 && r.length <= 3 ? 'Delete this corner (the hole goes)' : 'Delete this corner'}
          onClick={() => deleteVertex(referenceId, ring, vertex)}
        />
      </PalRow>
    </div>
  );
};
