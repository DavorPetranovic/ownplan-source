/**
 * Properties of a selected **room** (v85): number, area and outline source,
 * the light fill, and the finishes (floor, walls, ceiling) the room schedule
 * lists. The name sits in the Properties header (RoomNameInput). Each edit
 * commits through `updateRoom`, one undo step.
 */
import { useStore } from '@state/store';
import { resolveRoomBoundary, roomAreaText, roomConflict, type Id, type RoomFinishes } from '@core/index';
import { PropCard } from './PropCard';

/** A text field that commits on blur / Enter when its value changed. */
const TextField = ({ value, title, onCommit }: { value: string; title: string; onCommit: (v: string) => void }) => (
  <input
    type="text"
    key={`v-${value}`}
    defaultValue={value}
    title={title}
    onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    onBlur={(e) => {
      const v = e.target.value.trim();
      if (v !== value) onCommit(v);
    }}
  />
);

const SOURCE_LABEL = { walls: 'Walls', drawn: 'Drawn', kept: 'Not enclosed', shared: 'Shared region' } as const;
const SOURCE_TITLE = {
  walls: 'The outline follows the walls around the room.',
  drawn: 'The outline was drawn and stays as drawn.',
  kept: 'The walls no longer enclose the room: its last outline is kept.',
  shared: 'Another room stands in the same region: its area counts once.',
} as const;

export const RoomProperties = ({ roomId }: { roomId: Id }) => {
  const room = useStore((s) => s.model.rooms?.[roomId] ?? null);
  const model = useStore((s) => s.model);
  const updateRoom = useStore((s) => s.updateRoom);
  if (!room) return null;
  const source = roomConflict(model, room) === 'shared region' ? 'shared' : resolveRoomBoundary(model, room).source;
  const setFinish = (k: keyof RoomFinishes, v: string) => updateRoom(room.id, { finishes: { [k]: v } });
  return (
    <>
      <PropCard title="Room" icon="room">
        <label className="settings-field">
          <span>Number</span>
          <TextField value={room.number} title="Room number" onCommit={(v) => updateRoom(room.id, { number: v })} />
        </label>
        <label className="settings-field">
          <span>Area</span>
          <output className="muted">{roomAreaText(model, room).replace(/ m2$/, ' m²')}</output>
        </label>
        <label className="settings-field">
          <span>Outline</span>
          <output className="muted" title={SOURCE_TITLE[source]}>
            {SOURCE_LABEL[source]}
          </output>
        </label>
        <label className="settings-field">
          <span>Fill</span>
          <input
            type="checkbox"
            checked={room.fill !== false}
            title="Light fill on plan"
            onChange={(e) => updateRoom(room.id, { fill: e.target.checked })}
          />
        </label>
      </PropCard>
      <PropCard title="Finishes" icon="fill">
        <label className="settings-field">
          <span>Floor</span>
          <TextField value={room.finishes?.floor ?? ''} title="Floor finish" onCommit={(v) => setFinish('floor', v)} />
        </label>
        <label className="settings-field">
          <span>Walls</span>
          <TextField value={room.finishes?.walls ?? ''} title="Wall finish" onCommit={(v) => setFinish('walls', v)} />
        </label>
        <label className="settings-field">
          <span>Ceiling</span>
          <TextField value={room.finishes?.ceiling ?? ''} title="Ceiling finish" onCommit={(v) => setFinish('ceiling', v)} />
        </label>
      </PropCard>
    </>
  );
};

/** The room's name, for the Properties header. An unchanged name writes nothing. */
export const RoomNameInput = ({ roomId }: { roomId: Id }) => {
  const room = useStore((s) => s.model.rooms?.[roomId] ?? null);
  const updateRoom = useStore((s) => s.updateRoom);
  if (!room) return null;
  return (
    <input
      type="text"
      className="prop-head-name"
      aria-label="Name"
      title="Name"
      key={`${room.id}-${room.name}`}
      defaultValue={room.name}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      onBlur={(e) => {
        const v = e.target.value.trim();
        if (v !== room.name) updateRoom(room.id, { name: v });
      }}
    />
  );
};
