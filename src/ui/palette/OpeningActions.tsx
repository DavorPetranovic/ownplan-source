/**
 * Actions for a selected **wall opening**: verbs only (Move, door / window
 * switch, door hinge and swing flips, Delete). Its values (width, offset, sill, head)
 * are edited in Properties (panels/ToolProperties.tsx). A door or window in a
 * wall can be detached from it. A free one (v118) takes the shared Move /
 * Rotate / Mirror pills every placed element offers (`+` on a copy, `++`
 * copies until Esc) and can be hosted in the wall under its centre.
 */
import { isFreeOpening } from '@core/index';
import { useStore } from '@state/store';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills } from './pills';
import { MoveControls } from './shared';
import { PalHead } from './PalHead';

export const OpeningActions = ({ openingId }: { openingId: string }) => {
  const opening = useStore((s) => s.model.openings?.[openingId] ?? null);
  const setOpeningKind = useStore((s) => s.setOpeningKind);
  const flipOpening = useStore((s) => s.flipOpening);
  const deleteOpening = useStore((s) => s.deleteOpening);
  const startMoveOpening = useStore((s) => s.startMoveOpening);
  const detachOpening = useStore((s) => s.detachOpening);
  const hostOpening = useStore((s) => s.hostOpening);
  const closePalette = useStore((s) => s.closePalette);
  const moving = useStore((s) => s.move?.target.kind === 'opening');
  if (!opening) return null;
  // A running Move takes over the palette with the shared base point / X / Y controls.
  if (moving) return <MoveControls label={opening.kind} />;

  const other = opening.kind === 'door' ? 'window' : 'door';
  const free = isFreeOpening(opening);

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{opening.kind === 'door' ? 'Door' : 'Window'}</span>
      </PalHead>
      {free && <TransformPills />}
      <PalRow>
        {!free && (
          <PalBtn
            icon="move"
            label="Move"
            title="Move: pick a base point, then the destination (along this wall, or onto another)"
            onClick={() => startMoveOpening(opening.id)}
          />
        )}
        <PalBtn icon={other} label={`Make ${other}`} title={`Change to a ${other}`} onClick={() => setOpeningKind(opening.id, other)} />
        {opening.kind === 'door' && (
          <>
            <PalBtn icon="flipHinge" label="Flip hinge" title="Flip hinge side" onClick={() => flipOpening(opening.id, 'hinge')} />
            <PalBtn icon="flipSwing" label="Flip swing" title="Flip swing side" onClick={() => flipOpening(opening.id, 'swing')} />
          </>
        )}
        {free ? (
          <PalBtn icon="wall" label="Host in wall" title="Put it into the wall under its centre" onClick={() => hostOpening(opening.id)} />
        ) : (
          <PalBtn icon="wall" label="Detach from wall" title="Stand it free where it is; the wall closes up" onClick={() => detachOpening(opening.id)} />
        )}
        <PalFill />
        <PalDelete
          label={`Delete ${opening.kind}`}
          onClick={() => {
            deleteOpening(opening.id);
            closePalette();
          }}
        />
      </PalRow>
    </div>
  );
};
