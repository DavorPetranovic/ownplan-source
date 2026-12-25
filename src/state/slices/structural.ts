/**
 * Beams and columns (v82): the Beam and Column tools, edits and delete.
 * Labelled commits for the P1 action log. Moving a member is the shared Move
 * command (`startMoveStructural`, slices/move.ts).
 *
 * The tools read their values from `toolDefaults.beam` / `.column` (profile,
 * material, reference point, roll or rotation, heights) when they place.
 * Beam: first click = start, second = end (the tool re-arms for the next
 * beam). Column: every click places one; the tool stays armed.
 */
import {
  createStructuralMember,
  patchedStructural,
  pruneSolidOps,
  withReno,
  type Id,
  type StructuralSpec,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newElementLayer, toolDefaultsOf } from './toolDefaults';

type StructuralSlice = Pick<
  AppState,
  | 'addStructural'
  | 'updateStructural'
  | 'deleteStructural'
  | 'selectStructural'
  | 'structuralTool'
  | 'startBeamTool'
  | 'startColumnTool'
  | 'setStructuralToolCursor'
  | 'clickStructuralTool'
  | 'cancelStructuralTool'
>;

/** Every other command stood down, the selection cleared (the Stair tool pattern). */
const standDown = (): Partial<AppState> => ({
  stairTool: null,
  plantTool: null,
  lampTool: null,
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
  ...clearedSelection(),
  linkSourceId: null,
  hover: null,
});

const SNAP_ANGLE = (4 * Math.PI) / 180;

/** A beam end from the tool's second click: locked to the axis of `start` when within 4 degrees of it. */
export const beamEndAt = (start: [number, number], point: [number, number]): [number, number] => {
  const dx = point[0] - start[0];
  const dy = point[1] - start[1];
  const len = Math.hypot(dx, dy);
  if (len < 1) return point;
  const a = Math.atan2(dy, dx);
  const quarter = Math.round(a / (Math.PI / 2)) * (Math.PI / 2);
  if (Math.abs(a - quarter) > SNAP_ANGLE) return point;
  return [start[0] + Math.cos(quarter) * len, start[1] + Math.sin(quarter) * len];
};

export const createStructuralSlice: StoreSlice<StructuralSlice> = (set, get, commit) => ({
  structuralTool: null,

  startBeamTool: () => set({ ...standDown(), structuralTool: { kind: 'beam', start: null, cursor: null } }),
  startColumnTool: () => set({ ...standDown(), structuralTool: { kind: 'column', start: null, cursor: null } }),

  setStructuralToolCursor: (point) => {
    const tool = get().structuralTool;
    if (tool) set({ structuralTool: { ...tool, cursor: point } });
  },

  clickStructuralTool: (point) => {
    const tool = get().structuralTool;
    if (!tool) return null;
    const td = toolDefaultsOf(get());
    if (tool.kind === 'beam') {
      if (!tool.start) {
        set({ structuralTool: { ...tool, start: [point[0], point[1]], cursor: [point[0], point[1]] } });
        return null;
      }
      const end = beamEndAt(tool.start, point);
      if (Math.hypot(end[0] - tool.start[0], end[1] - tool.start[1]) < 1) return null;
      const v = td.beam;
      const id = get().addStructural({
        kind: 'beam',
        start: tool.start,
        end,
        startZ: v.startZ,
        endZ: v.endZ,
        ...(v.sectionProfileId ? { sectionProfileId: v.sectionProfileId } : {}),
        ...(v.materialId ? { materialId: v.materialId } : {}),
        anchor: v.anchor as StructuralSpec['anchor'],
        roll: v.roll,
        mirrored: v.mirrored,
      });
      // The next beam starts where this one ended (a chain), like walls.
      set({ structuralTool: { ...tool, start: id ? end : tool.start, cursor: end } });
      return id || null;
    }
    const v = td.column;
    const id = get().addStructural({
      kind: 'column',
      position: [point[0], point[1]],
      rotation: v.rotation,
      baseOffset: v.baseOffset,
      topLinked: v.topLinked,
      ...(v.topLevelId ? { topLevelId: v.topLevelId } : {}),
      topOffset: v.topOffset,
      height: v.height,
      ...(v.sectionProfileId ? { sectionProfileId: v.sectionProfileId } : {}),
      ...(v.materialId ? { materialId: v.materialId } : {}),
      anchor: v.anchor as StructuralSpec['anchor'],
      mirrored: v.mirrored,
    });
    return id || null;
  },

  cancelStructuralTool: (step) => {
    const tool = get().structuralTool;
    if (step && tool?.start) set({ structuralTool: { ...tool, start: null } });
    else set({ structuralTool: null });
  },

  selectStructural: (id) => set({ ...clearedSelection(), selectedStructuralId: id }),

  addStructural: (spec: StructuralSpec): Id => {
    let created = '' as Id;
    const levelId = get().activeLevelId ?? undefined;
    const layer = newElementLayer(get());
    try {
      commit((m) => {
        created = createStructuralMember(m, { ...(levelId ? { levelId } : {}), ...layer, ...spec });
        Object.assign(m.structuralMembers![created], withReno(get().workingRenovationStatus ?? 'existing'));
        return m;
      }, `${spec.kind}.add`);
    } catch {
      return '';
    }
    return created;
  },

  updateStructural: (id, patch) => {
    const s = get();
    const x = s.model.structuralMembers?.[id];
    if (!x || !patch) return;
    const next = patchedStructural(s.model, x, patch);
    if (!next) return;
    commit((m) => {
      m.structuralMembers![id] = next;
      return m;
    }, `${x.kind}.update`);
  },

  deleteStructural: (id) => {
    const x = get().model.structuralMembers?.[id];
    if (!x) return;
    commit((m) => {
      if (m.structuralMembers) delete m.structuralMembers[id];
      // A deleted member leaves no dangling solid operation (as a target or an operator).
      return pruneSolidOps(m);
    }, `${x.kind}.delete`);
    if (get().selectedStructuralId === id) set({ selectedStructuralId: null });
  },
});
