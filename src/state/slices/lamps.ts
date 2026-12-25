/**
 * Lamps (v126): the Lamp tool, edits and delete. Labelled commits for the
 * action log. Moving, turning, mirroring and copying a lamp are the shared
 * selection commands.
 *
 * The tool reads its values from `toolDefaults.lamp` when it places: every
 * click places one, the tool stays armed.
 */
import { LAMP_KINDS, makeId, withReno, type Id, type Lamp } from '@core/index';
import type { AppState, ToolDefaults } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { initialLampDefaults, lampFromTool, type LampToolDefaults } from './lampDefaults';

/** An edit of a lamp: its own fields, `undefined` to drop an optional one. */
export type LampPatch = Partial<Omit<Lamp, 'id' | 'off'>> & { off?: boolean };

export interface LampSlice {
  lampTool: { cursor: [number, number] | null } | null;
  startLampTool: () => void;
  setLampToolCursor: (point: [number, number] | null) => void;
  /** Places one lamp and returns its id. */
  clickLampTool: (point: [number, number]) => Id | null;
  cancelLampTool: () => void;
  updateLamps: (ids: readonly Id[], patch: LampPatch) => void;
  deleteLamp: (id: Id) => void;
}

const POSITIVE: readonly (keyof LampPatch)[] = ['output', 'temperature', 'angle', 'length'];

/** The lamp after `patch`, or null when the patch holds an unusable value. */
export const patchedLamp = (l: Lamp, patch: LampPatch): Lamp | null => {
  for (const [k, v] of Object.entries(patch))
    if (typeof v === 'number' && (!Number.isFinite(v) || (POSITIVE.includes(k as keyof LampPatch) && v <= 0))) return null;
  if (patch.kind !== undefined && !LAMP_KINDS.includes(patch.kind)) return null;
  const next = { ...l, ...patch } as Lamp & Record<string, unknown>;
  for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === null || next[k] === '' || next[k] === false) delete next[k];
  if (next.renovation === 'existing') delete next.renovation;
  if (!next.tilt) delete next.tilt;
  if (!next.rotation) delete next.rotation;
  return next;
};

const toolOf = (s: { toolDefaults?: ToolDefaults }): LampToolDefaults => s.toolDefaults?.lamp ?? initialLampDefaults();

/** Every other command stood down, the selection cleared (the Column tool pattern). */
const standDown = (): Partial<AppState> => ({
  stairTool: null,
  structuralTool: null,
  plantTool: null,
  siteTool: null,
  roomTool: null,
  roofTool: null,
  roofGablePick: null,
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
  placePanelOpen: false,
  ...clearedSelection(),
  linkSourceId: null,
  hover: null,
});

export const createLampSlice: StoreSlice<LampSlice> = (set, get, commit) => ({
  lampTool: null,

  startLampTool: () => set({ ...standDown(), lampTool: { cursor: null } }),

  setLampToolCursor: (point) => {
    if (get().lampTool) set({ lampTool: { cursor: point } });
  },

  clickLampTool: (point) => {
    const s = get();
    if (!s.lampTool) return null;
    const id = makeId('lamp');
    const layerId = s.toolDefaults.common.layerId;
    commit((m) => {
      (m.lamps ??= {})[id] = {
        ...lampFromTool(toolOf(s), id, point),
        ...(s.activeLevelId ? { levelId: s.activeLevelId } : {}),
        ...(layerId && m.layers?.[layerId] ? { layerId } : {}),
        ...withReno(s.workingRenovationStatus ?? 'existing'),
      };
      return m;
    }, 'lamp.add');
    return id;
  },

  cancelLampTool: () => set({ lampTool: null }),

  updateLamps: (ids, patch) => {
    const lamps = get().model.lamps;
    const next = ids.flatMap((id) => {
      const l = lamps?.[id];
      const q = l ? patchedLamp(l, patch) : null;
      return q ? [q] : [];
    });
    if (next.length === 0) return;
    commit((m) => {
      for (const l of next) m.lamps![l.id] = l;
      return m;
    }, 'lamp.update');
  },

  deleteLamp: (id) => {
    if (!get().model.lamps?.[id]) return;
    commit((m) => {
      delete m.lamps?.[id];
      return m;
    }, 'lamp.delete');
    const sel = get().selection;
    if (sel?.kind === 'lamp' && sel.id === id) set({ ...clearedSelection() });
  },
});
