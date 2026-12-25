/**
 * Actions for a selected **stair**: verbs only. The first row is the shared
 * Move / Rotate / Mirror pills every whole element offers (`+` on a copy, `++`
 * copies until Esc); then Edit, Move anchor, Railings, Delete. Edit opens the
 * stair editor tile (its plan, section and step detail). Move anchor re-places
 * the point the stair's direction turns it about (a quarter turn is the shared
 * Rotate with 90 typed, so the palette has one Rotate). Its
 * values (its builder's settings, direction, name) are also edited in Properties
 * (panels/ToolProperties.tsx). Placement is the Stair tool.
 * Move, Move anchor, Rotate and Delete work on the common fields, so a stair
 * whose builder or settings this version cannot read still moves, rotates and
 * deletes, seed kept; Edit is off for such a stair.
 */
import { useStore } from '@state/store';
import { stairEditable } from '@state/slices/stairEdit';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills } from './pills';
import { MoveControls } from './shared';
import { PalHead } from './PalHead';

export const StairActions = ({ stairId }: { stairId: string }) => {
  const stair = useStore((s) => s.model.stairs?.[stairId] ?? null);
  const deleteStair = useStore((s) => s.deleteStair);
  const startMoveStairAnchor = useStore((s) => s.startMoveStairAnchor);
  const closePalette = useStore((s) => s.closePalette);
  const openStairEditor = useStore((s) => s.openStairEditor);
  const addRailingsOnStair = useStore((s) => s.addRailingsOnStair);
  const editable = useStore((s) => stairEditable(s.model, stairId));
  const moving = useStore((s) => s.move?.target.kind === 'stairAnchor');
  if (!stair) return null;
  // A running Move takes over the palette with the shared base point / X / Y controls.
  if (moving) return <MoveControls label="stair" />;

  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{stair.name}</span>
      </PalHead>
      <TransformPills />
      <PalRow>
        <PalBtn
          icon="open"
          label="Edit"
          title="Edit: open the stair editor (double-click the stair does the same)"
          disabled={!editable}
          onClick={() => openStairEditor(stair.id)}
        />
        <PalBtn
          icon="anchor"
          label="Move anchor"
          title="Move the anchor point: the point Direction turns the stair about"
          onClick={() => startMoveStairAnchor(stair.id)}
        />
        <PalBtn
          icon="railing"
          label="Railings"
          title="Railings on both sides, 865 mm above the pitch line (one side: Railing on Stair, Left or Right Side)"
          onClick={() => addRailingsOnStair(stair.id, 'both')}
        />
        <PalFill />
        <PalDelete
          label="Delete stair"
          onClick={() => {
            deleteStair(stair.id);
            closePalette();
          }}
        />
      </PalRow>
    </div>
  );
};
