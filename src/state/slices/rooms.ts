/**
 * Rooms (v85, gap G10): the Room tool, edits and delete. Labelled commits for
 * the P1 action log.
 *
 * Room tool: a click inside walls places a wall-bound room there (the region
 * the storey's walls enclose around the click, core/wall/enclosure.ts); a click
 * the walls do not enclose is refused with the reason on the status line, and
 * a click inside a room the storey already has selects that room instead. The
 * tool stays armed. "Room by outline" draws the outline as a polygon instead
 * (the Draw command, mode 'room', slices/draw.ts).
 */
import {
  createRoom,
  enclosedRegionAt,
  pointInRoom,
  roomLevelId,
  roomsOf,
  roomWallPhase,
  insertRoomsDemo as insertRoomsDemoRecords,
  patchedRoom,
  withReno,
  ENCLOSURE_REASON_TEXT,
  LEVEL_0_ID,
  type Id,
  type RoomSpec,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newElementLayer } from './toolDefaults';

type RoomsSlice = Pick<
  AppState,
  | 'addRoom'
  | 'updateRoom'
  | 'deleteRoom'
  | 'selectRoom'
  | 'roomTool'
  | 'startRoomTool'
  | 'setRoomToolCursor'
  | 'clickRoomTool'
  | 'cancelRoomTool'
  | 'insertRoomsDemo'
>;

/** Every other command stood down, the selection cleared (the Stair tool pattern). */
const standDown = (): Partial<AppState> => ({
  stairTool: null,
  structuralTool: null,
  plantTool: null,
  lampTool: null,
  openingTool: null,
  datumTool: null,
  sectionTool: null,
  annoDim: null,
  alignDim: null,
  textTool: null,
  annoTool: null,
  draw: null,
  measure: null,
  move: null,
  split: null,
  pushpull: null,
  moveDim: null,
  crop: null,
  setOrigin: null,
  rotateRef: null,
  contour: null,
  spot: null,
  palette: null,
  ...clearedSelection(),
  linkSourceId: null,
  hover: null,
});

export const createRoomsSlice: StoreSlice<RoomsSlice> = (set, get, commit) => ({
  roomTool: null,

  startRoomTool: () => set({ ...standDown(), roomTool: { cursor: null } }),

  setRoomToolCursor: (point) => {
    const tool = get().roomTool;
    if (tool) set({ roomTool: { ...tool, cursor: point } });
  },

  clickRoomTool: (point) => {
    if (!get().roomTool) return null;
    const s = get();
    const levelId = s.activeLevelId ?? LEVEL_0_ID;
    const found = enclosedRegionAt(s.model, levelId, point, roomWallPhase(s.workingRenovationStatus ?? 'existing'));
    if (!found.ok) {
      s.setNotice(`Room: ${ENCLOSURE_REASON_TEXT[found.reason]}`);
      return null;
    }
    // One room per space: a click inside a room of this storey selects it.
    const taken = roomsOf(s.model).find((r) => roomLevelId(r) === levelId && pointInRoom(s.model, r, point));
    if (taken) {
      s.setNotice('Room: this space already has a room.');
      set({ ...clearedSelection(), selectedRoomId: taken.id });
      return null;
    }
    const id = s.addRoom({ boundary: found.outer, holes: found.holes, seed: [point[0], point[1]] });
    return id || null;
  },

  cancelRoomTool: () => set({ roomTool: null }),

  insertRoomsDemo: () => {
    const levelId = get().activeLevelId ?? LEVEL_0_ID;
    commit((m) => {
      insertRoomsDemoRecords(m, levelId);
      return m;
    }, 'room.demo');
  },

  selectRoom: (id) =>
    set(id && get().model.rooms?.[id] ? { ...clearedSelection(), selectedRoomId: id } : { ...clearedSelection(), palette: null }),

  addRoom: (spec: RoomSpec): Id => {
    let created = '' as Id;
    const levelId = spec.levelId ?? get().activeLevelId ?? undefined;
    const layer = newElementLayer(get());
    try {
      commit((m) => {
        created = createRoom(m, { ...layer, ...spec, ...(levelId ? { levelId } : {}) });
        Object.assign(m.rooms![created], withReno(get().workingRenovationStatus ?? 'existing'));
        return m;
      }, 'room.add');
    } catch {
      return '';
    }
    return created;
  },

  updateRoom: (id, patch) => {
    const s = get();
    const r = s.model.rooms?.[id];
    if (!r) return;
    const next = patchedRoom(s.model, r, patch);
    if (!next) return;
    commit((m) => {
      m.rooms![id] = next;
      return m;
    }, 'room.update');
  },

  deleteRoom: (id) => {
    if (!get().model.rooms?.[id]) return;
    commit((m) => {
      if (m.rooms) delete m.rooms[id];
      return m;
    }, 'room.delete');
    if (get().selectedRoomId === id) set({ selectedRoomId: null, ...(get().palette?.target.kind === 'room' ? { palette: null } : {}) });
  },
});
