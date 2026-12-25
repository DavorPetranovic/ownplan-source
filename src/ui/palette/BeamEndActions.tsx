/**
 * The palette of one end of a beam's reference line, the wall node's pattern:
 * Move takes the end to another point (the beams joined there come along; Alt
 * on the click leaves them). The beam's own verbs are on its own palette.
 */
import { useStore } from '@state/store';
import { MoveControls } from './shared';
import { PalRow, PalBtn } from './pills';
import { PalHead } from './PalHead';

export const BeamEndActions = ({ beamId, end }: { beamId: string; end: 'start' | 'end' }) => {
  const beam = useStore((s) => s.model.structuralMembers?.[beamId]);
  const moving = useStore((s) => s.move?.target.kind === 'beamEnd');
  const startMoveBeamEnd = useStore((s) => s.startMoveBeamEnd);
  if (moving) return <MoveControls label="beam end" />;
  if (beam?.kind !== 'beam') return null;
  const p = beam[end];
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">Beam end</span>
        <span className="palette-note">
          ({Math.round(p[0])}, {Math.round(p[1])})
        </span>
      </PalHead>
      <PalRow>
        <PalBtn icon="move" label="Move" title="Move this end (Alt: without the beams joined to it)" onClick={() => startMoveBeamEnd(beamId, end)} />
      </PalRow>
    </div>
  );
};
