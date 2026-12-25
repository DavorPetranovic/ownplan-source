import { isFreeformEdge } from '@core/freeform';
import { useStore } from '@state/store';
import { MoveControls } from './shared';
import { SplitControls } from './EdgeActions';
import { PalRow, PalBtn } from './pills';
import { PalHead } from './PalHead';

/**
 * Palette of an edge of the free form in edit, with the verbs of a plan edge:
 * Move carries the edge, held to the directions that keep its faces flat (the
 * shared Move command: a base point, then the destination, both clicked in
 * the 3D view). Add vertex and Divide are the shared split command: boxes
 * over the edge in the 3D view, Tab between them, Enter applies. While a
 * command runs, its controls take over the palette, as on a model edge.
 */
export const FreeformEdgeActions = ({ freeformId, a, b }: { freeformId: string; a: number; b: number }) => {
  const exists = useStore((s) => {
    const ff = s.model.freeforms?.[freeformId];
    return !!ff && isFreeformEdge(ff, a, b);
  });
  const moving = useStore((s) => {
    const t = s.move?.target;
    return t?.kind === 'freeformEdge' && t.id === freeformId && t.a === a && t.b === b;
  });
  const splitting = useStore((s) => {
    const t = s.split?.target;
    return t?.kind === 'freeformEdge' && t.id === freeformId && t.a === a && t.b === b;
  });
  const startMoveFreeformEdge = useStore((s) => s.startMoveFreeformEdge);
  const startSplitFreeformEdge = useStore((s) => s.startSplitFreeformEdge);
  const startDivide = useStore((s) => s.startDivide);

  if (moving) return <MoveControls label="edge" />;
  if (splitting) return <SplitControls label="edge" />;
  if (!exists) return null;
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">Edge</span>
      </PalHead>
      <PalRow>
        <PalBtn icon="move" label="Move" title="Move: pick a base point, then the destination" onClick={() => startMoveFreeformEdge(freeformId, a, b)} />
        <PalBtn icon="nodeAdd" label="Add vertex" onClick={() => startSplitFreeformEdge(freeformId, a, b)} />
        <PalBtn
          icon="divide"
          label="Divide"
          title="Divide into equal parts"
          onClick={() => startDivide({ kind: 'freeformEdge', id: freeformId, a, b })}
        />
      </PalRow>
    </div>
  );
};
