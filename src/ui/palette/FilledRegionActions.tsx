import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills, OrderPill } from './pills';
import { OffsetControls, OffsetBtn, CombineBtns } from './OffsetControls';
import { PalHead } from './PalHead';

/**
 * Filled-region palette: the higher-order Add / Subtract area tools (its reason for
 * being), plus fill assignment, move/rotate, and delete. A filled region stores raw
 * outer + holes, so a subtract can carve a hole or split it into sibling regions —
 * unlike the closed-polyline fill it supersedes.
 */
export const FilledRegionActions = ({ palette }: { palette: PaletteState }) => {
  const id = palette.target.kind === 'filledRegion' ? palette.target.id : '';
  const region = useStore((s) => s.model.filledRegions[id]);
  const holeCount = useStore((s) => s.model.filledRegions[id]?.holeProfileIds.length ?? 0);
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);
  const deleteSelection = useStore((s) => s.deleteSelection);
  const offsetting = useStore((s) => s.offset?.target.kind === 'filledRegion' && s.offset.target.id === id);

  if (!region) return null;
  if (offsetting) return <OffsetControls />;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{region.name}</span>
        <span className="palette-note" title="Tab over an edge to edit it">
          {holeCount === 0 ? 'Fill' : `${holeCount} hole${holeCount > 1 ? 's' : ''}`}
        </span>
      </PalHead>
      <TransformPills />
      <PalRow>
        <PalBtn icon="areaAdd" label="Add area" title="Add area: draw a shape overlapping the fill to merge it in" onClick={() => startRegionAdd({ kind: 'filledRegion', id })} />
        <PalBtn icon="areaSubtract" label="Subtract area" title="Subtract area: draw a shape overlapping the fill to carve it out" onClick={() => startRegionSubtract({ kind: 'filledRegion', id })} />
        <OffsetBtn target={{ kind: 'filledRegion', id }} />
        <OrderPill />
        <PalFill />
        <PalDelete label="Delete region" onClick={() => deleteSelection()} />
      </PalRow>
      <PalRow>
        <CombineBtns kind="filledRegion" id={id} />
      </PalRow>
    </div>
  );
};
