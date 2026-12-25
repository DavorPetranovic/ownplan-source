/**
 * Offset and region combine controls (G34), shared by the polyline, fill, slab
 * and wall palettes.
 *
 * `OffsetControls` replaces the palette while an Offset runs: the distance
 * field (Enter applies), the side flip and Apply. The plan draws the preview
 * (`OffsetOverlay`). `OffsetBtn` starts it; `CombineBtns` arm Union / Subtract /
 * Intersect, whose second operand is the next fill or slab picked.
 */
import type { Id, OffsetTarget, RegionCombineKind } from '@core/index';
import { useStore } from '@state/store';
import { NumberInput } from '@ui/NumberInput';
import { PalBtn } from './pills';
import { PalHead } from './PalHead';

const KIND_LABEL: Record<OffsetTarget['kind'], string> = {
  openPath: 'polyline',
  filledRegion: 'fill',
  extrusion: 'slab',
  wall: 'wall',
};

export const OffsetControls = () => {
  const offset = useStore((s) => s.offset);
  const setOffsetDistance = useStore((s) => s.setOffsetDistance);
  const flipOffset = useStore((s) => s.flipOffset);
  const commitOffset = useStore((s) => s.commitOffset);
  const cancelOffset = useStore((s) => s.cancelOffset);
  if (!offset) return null;
  return (
    <div className="palette-body pal-prompt">
      <PalHead><span className="palette-title">Offset · {KIND_LABEL[offset.target.kind]}</span></PalHead>
      <div className="move-fields">
        <label>
          <span>Distance</span>
          <NumberInput
            aria-label="Offset distance"
            autoFocus
            min={0}
            value={offset.distance}
            onFocus={(e) => e.currentTarget.select()}
            onDraft={(v) => setOffsetDistance(v)}
            onCommit={(v) => setOffsetDistance(v)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitOffset();
              }
            }}
          />
        </label>
      </div>
      <PalBtn icon="mirror" label="Flip side" active={offset.flip} onClick={flipOffset} />
      <PalBtn icon="check" label="Apply offset" onClick={() => commitOffset()} />
      <PalBtn icon="close" label="Cancel" onClick={cancelOffset} />
    </div>
  );
};

/** Starts an Offset of `target` (the palette then shows `OffsetControls`). */
export const OffsetBtn = ({ target }: { target: OffsetTarget }) => {
  const startOffset = useStore((s) => s.startOffset);
  return <PalBtn icon="offset" label="Offset" title="Offset: a parallel copy at a typed distance" onClick={() => startOffset(target)} />;
};

/** Union / Subtract / Intersect with the next fill or slab picked; this one keeps its properties. */
export const CombineBtns = ({ kind, id }: { kind: RegionCombineKind; id: Id }) => {
  const start = useStore((s) => s.startRegionCombine);
  const other = kind === 'filledRegion' ? 'fill' : 'slab';
  return (
    <>
      <PalBtn icon="union" label="Union" title={`Union with the next ${other} you pick`} onClick={() => start('union', kind, id)} />
      <PalBtn icon="subtract" label="Subtract" title={`Subtract the next ${other} you pick`} onClick={() => start('subtract', kind, id)} />
      <PalBtn icon="intersect" label="Intersect" title={`Keep the overlap with the next ${other} you pick`} onClick={() => start('intersect', kind, id)} />
    </>
  );
};
