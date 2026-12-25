import { useStore } from '@state/store';
import type { PaletteState } from '@state/store';
import { PalRow, PalFill, PalDelete, TransformPills, HideInViewPill, OrderPill } from './pills';
import { OffsetControls, OffsetBtn } from './OffsetControls';
import { PalHead } from './PalHead';

/**
 * Open-path (polyline) palette: a standalone polyline is selected as one
 * connected unit (every edge of the path), so the shared Move / Rotate / Delete
 * act on it as a single body. A **closed** polyline encloses an area, so it can
 * carry a plan Fill — set from the Properties panel, like every other fill. Tab on
 * hover still drills into one segment (an `edge`) for per-segment edits like Add
 * vertex / Push-pull / Link.
 */
export const OpenPathActions = ({ palette }: { palette: PaletteState }) => {
  const profileId = palette.target.kind === 'openPath' ? palette.target.id : '';
  const profile = useStore((s) => s.model.profiles[profileId]);
  const deleteSelection = useStore((s) => s.deleteSelection);
  const offsetting = useStore((s) => s.offset?.target.kind === 'openPath' && s.offset.target.id === profileId);

  if (!profile) return null;
  if (offsetting) return <OffsetControls />;
  const segments = profile.edgeIds.length;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{profile.name}</span>
        <span className="palette-note" title="Tab over a segment to edit just that part">
          {profile.closed ? 'Closed polyline' : 'Polyline'} · {segments} segment{segments === 1 ? '' : 's'}
        </span>
      </PalHead>
      <TransformPills />
      <PalRow>
        <OffsetBtn target={{ kind: 'openPath', id: profileId }} />
        <HideInViewPill />
        <OrderPill />
        <PalFill />
        <PalDelete label="Delete polyline" onClick={() => deleteSelection()} />
      </PalRow>
    </div>
  );
};
