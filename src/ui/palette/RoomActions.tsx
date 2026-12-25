/**
 * Actions for a selected **room** (v85): verbs only. The first row is the
 * shared Move / Rotate / Mirror pills every whole element offers (`+` on a
 * copy, `++` copies until Esc). Detach keeps the outline in use and stops it
 * following the walls (a wall-bound room only); Delete removes the room.
 * Add area / Subtract area run the shared region boolean draw flow (a `room`
 * RegionTarget) on a drawn or detached room; a wall-bound room shows them
 * disabled with the reason (its outline follows the walls). Name,
 * number and finishes are edited in Properties (panels/RoomProperties.tsx).
 * Placement is the Room tool.
 */
import { useStore } from '@state/store';
import { PalRow, PalBtn, PalFill, PalDelete, TransformPills } from './pills';
import { PalHead } from './PalHead';

/** Why Add / Subtract area are off on a wall-bound room. */
const WALL_BOUND_REASON = 'Detach the room first: its outline follows the walls';

export const RoomActions = ({ roomId }: { roomId: string }) => {
  const room = useStore((s) => s.model.rooms?.[roomId] ?? null);
  const updateRoom = useStore((s) => s.updateRoom);
  const deleteRoom = useStore((s) => s.deleteRoom);
  const closePalette = useStore((s) => s.closePalette);
  const startRegionAdd = useStore((s) => s.startRegionAdd);
  const startRegionSubtract = useStore((s) => s.startRegionSubtract);
  if (!room) return null;
  const wallBound = !!room.seed;
  const title = [room.number, room.name].filter(Boolean).join(' ') || 'Room';
  return (
    <div className="palette-body pal-body">
      <PalHead>
        <span className="palette-title">{title}</span>
      </PalHead>
      <TransformPills />
      <PalRow>
        {room.seed && (
          <PalBtn
            icon="unlink"
            label="Detach"
            title="Keep the current outline and stop following the walls"
            onClick={() => updateRoom(room.id, { seed: null })}
          />
        )}
        <PalBtn
          icon="areaAdd"
          label="Add area"
          title={wallBound ? WALL_BOUND_REASON : 'Add area: draw a shape overlapping the room to merge it in'}
          disabled={wallBound}
          onClick={() => startRegionAdd({ kind: 'room', id: room.id })}
        />
        <PalBtn
          icon="areaSubtract"
          label="Subtract area"
          title={wallBound ? WALL_BOUND_REASON : 'Subtract area: draw a shape overlapping the room to carve it out (inside makes a hole)'}
          disabled={wallBound}
          onClick={() => startRegionSubtract({ kind: 'room', id: room.id })}
        />
        <PalFill />
        <PalDelete
          label="Delete room"
          onClick={() => {
            deleteRoom(room.id);
            closePalette();
          }}
        />
      </PalRow>
    </div>
  );
};
