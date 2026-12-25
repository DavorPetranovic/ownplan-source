/**
 * Wall openings command family (v66, stage 1 — data actions only; the
 * placement gesture, palette, and rendering arrive with later stages).
 * Every action is a labeled commit, so the P1 action log attributes
 * opening edits from day one.
 *
 * Free doors and windows (v118, Requests cb9573c0): with the tool's Host set
 * to None (`toolDefaults.door/window.standalone`) the first click fixes the
 * centre and the second its direction (a window runs towards it, a door opens
 * towards it). A free opening always has a type: with none chosen the tool
 * adopts the catalog starter, in the same undo step. Detach from wall and
 * Host in wall turn one into the other (core/wall/freeOpenings.ts).
 */
import {
  createOpening,
  pruneOpenings,
  validateOpening,
  openingPlacementAt,
  openingSpanPoints,
  wallSegmentLength,
  doorHandingAt,
  buildLevelIndex,
  isShownOnLevel,
  isLayerHidden,
  patchOpeningSpec,
  wallHeight,
  isRenoHidden,
  renoContext,
  withElementHides,
  withReno,
  isFreeOpening,
  shiftTagsOf,
  tagTargetPoint,
  LEVEL_0_ID,
  type OpeningSpec,
  type OpeningPlacement,
  type WallOpening,
} from '@core/index';
import type { FreeOpening, HostedOpening, Id, OpeningKind, SceneModel } from '@core/index';
import { DEFAULT_FREE_OPENING_THICKNESS, type FreeOpeningSpec } from '@core/wall/openings';
import { detachedOpening, freeOpeningMovedBy, freeOpeningTurnedBy, freeToolTurn, hostedOpeningAt } from '@core/wall/freeOpenings';
import { clearedSelection } from './clearTransient';
import { pruneOpeningTypes, stampOpeningType } from './openingTypes';
import { DEFAULT_OPENING_HEAD, newElementLayer } from './toolDefaults';
import { fileItemCreation } from './spaces';
import { cloneData } from '@core/cloneData';
import type { AppState, ToolDefaults } from '../store';
import type { FreePlacement, RenovationStatus } from '@core/types';

/**
 * An edit of one opening's values (`updateOpening`). A hosted opening takes
 * `distance`, `width` and the heights; a free one (v118) the width, heights,
 * `free` (any of its centre, angle and depth), storey, layer (null = none)
 * and renovation status.
 */
export interface OpeningPatch {
  distance?: number;
  width?: number;
  sillHeight?: number;
  headHeight?: number;
  free?: Partial<FreePlacement>;
  levelId?: Id;
  layerId?: Id | null;
  renovation?: RenovationStatus;
}

/** The opening edits that know about free doors and windows (v118); part of {@link AppState}. */
export interface FreeOpeningActions {
  /** Edit an opening's values (see {@link OpeningPatch}); a refused edit changes nothing and says why. */
  updateOpening: (id: Id, patch: OpeningPatch) => void;
  updateOpenings: (ids: Id[], patch: OpeningPatch) => void; // several at once, one undo step; one that does not fit stays as it was and the notice counts it
  /**
   * Detach from wall: a hosted opening becomes free at the same place in the
   * world, keeping its id, type, values, marks and tags. One undo step.
   */
  detachOpening: (id: Id) => void;
  /**
   * Host in wall: a free opening goes into the wall of its storey under its
   * centre, its swing kept on the same side. Refused with a notice when it
   * does not fit. One undo step.
   */
  hostOpening: (id: Id) => void;
  /** Turn a free opening about its centre by `rad` (counter-clockwise). */
  rotateOpening: (id: Id, rad: number) => void;
}
import type { StoreSlice } from './types';

type OpeningsSlice = Pick<
  AppState,
  | 'addOpening'
  | 'updateOpening'
  | 'updateOpenings'
  | 'setOpeningKind'
  | 'flipOpening'
  | 'setOpeningScheduleData'
  | 'deleteOpening'
  | 'openingTool'
  | 'startOpeningTool'
  | 'setOpeningToolCursor'
  | 'placeOpeningAt'
  | 'cancelOpeningTool'
  | 'detachOpening'
  | 'hostOpening'
  | 'rotateOpening'
>;

/** The catalog type a free door / window takes when the tool has none (adopted on first use). */
export const FREE_OPENING_STARTER: Record<'door' | 'window', string> = {
  door: 'door-flush-grooved',
  window: 'window-timber-two-light-bars',
};

/** Widths the tool places (mm); edit an opening's size in its palette afterwards. */
export const OPENING_TOOL_WIDTH: Record<'door' | 'window', number> = { door: 920, window: 1800 };

/** The state that decides which walls the plan shows. */
export type OpeningWallView = { model: SceneModel; activeLevelId: Id | null; hiddenLayerIds: Record<Id, boolean> } & Partial<
  Pick<AppState, 'activeRenovationFilterId' | 'hiddenElementIds' | 'activeGroupId' | 'activeTerrainId'>
>;

/**
 * The tool's placement for a cursor point: `openingPlacementAt` over the walls
 * the plan is showing (the active storey, layers that are on, not hidden by the
 * renovation filter or the eye). Shared by the click (`placeOpeningAt`) and the
 * preview overlay so they cannot disagree.
 */
export const openingToolPlacement = (
  s: OpeningWallView,
  point: [number, number],
  kind: 'door' | 'window',
  width: number,
  ignoreId?: Id,
): OpeningPlacement | null => {
  const levelIndex = buildLevelIndex(s.model);
  // As the plan draws walls: the filter and the eye stand down in an open group or terrain.
  const reno =
    s.activeGroupId || s.activeTerrainId
      ? null
      : withElementHides(renoContext(s.model, s.activeRenovationFilterId), s.model.renovationStyles, s.hiddenElementIds);
  return openingPlacementAt(s.model, point, kind, width, {
    ignoreId,
    accepts: (wallId) => {
      const w = s.model.walls[wallId];
      if (!w || isLayerHidden(w.layerId, s.hiddenLayerIds) || isRenoHidden(w, reno)) return false;
      return s.activeLevelId === null || isShownOnLevel(w, s.activeLevelId, levelIndex);
    },
  });
};

/**
 * Where Move puts opening `id` for the move `(dx, dy)`, as the moved record.
 * A hosted opening stays in a wall: when its centre, moved by the delta, is
 * over another wall run it goes there (centred, as the tool places); otherwise
 * it slides along its own run by the part of the move along it, held inside
 * the run. A free opening moves by the delta and is never hosted by a move.
 * `reason` is why the place is refused (it would overlap another opening), or null.
 */
export const openingMovePlacement = (
  s: OpeningWallView,
  id: Id,
  dx: number,
  dy: number,
): { opening: WallOpening; reason: string | null } | null => {
  const o = s.model.openings?.[id];
  const span = o ? openingSpanPoints(s.model, o) : null;
  if (!o || !span) return null;
  if (isFreeOpening(o)) return { opening: freeOpeningMovedBy(o, dx, dy), reason: null };
  const centre: [number, number] = [(span.start[0] + span.end[0]) / 2 + dx, (span.start[1] + span.end[1]) / 2 + dy];
  const other = openingToolPlacement(s, centre, o.kind, o.width, id);
  if (other && !(other.spec.wallId === o.wallId && other.spec.segIndex === o.segIndex)) {
    const { wallId, segIndex, distance } = other.spec;
    return { opening: { ...o, wallId, segIndex, distance }, reason: other.reason };
  }
  const len = Math.hypot(span.end[0] - span.start[0], span.end[1] - span.start[1]);
  const segLen = wallSegmentLength(s.model, o.wallId, o.segIndex);
  if (!len || !segLen) return null;
  const along = (dx * (span.end[0] - span.start[0]) + dy * (span.end[1] - span.start[1])) / len;
  const distance = Math.round(Math.min(Math.max(0, segLen - o.width), Math.max(0, o.distance + along)) * 1000) / 1000;
  const spec: OpeningSpec = { wallId: o.wallId, segIndex: o.segIndex, distance, width: o.width, kind: o.kind };
  return { opening: { ...o, distance }, reason: validateOpening(s.model, spec, id) };
};

/**
 * The heights the Door / Window tool gives an opening in `wallId`: a window's
 * sill, and the head. A blank head, or one above the top of a wall that is not
 * trimmed to a roof, is left out and follows the wall.
 */
export const toolOpeningHeights = (
  s: { model: SceneModel; toolDefaults: ToolDefaults },
  kind: OpeningKind,
  wallId: Id,
): Pick<OpeningSpec, 'sillHeight' | 'headHeight'> => {
  const d = s.toolDefaults;
  const head = d[kind].headHeight;
  const w = s.model.walls[wallId];
  const overWall = head !== null && !!w && !w.topRoofId && head > wallHeight(s.model, w);
  return {
    ...(kind === 'window' ? { sillHeight: d.window.sillHeight } : {}),
    ...(head !== null && !overWall ? { headHeight: head } : {}),
  };
};

/** The heights a free opening of `kind` takes from the tool: sill and head above the storey floor (a blank head is 2100). */
const freeToolHeights = (d: ToolDefaults, kind: OpeningKind): { sillHeight?: number; headHeight: number } => ({
  ...(kind === 'window' ? { sillHeight: d.window.sillHeight } : {}),
  headHeight: d[kind].headHeight ?? DEFAULT_OPENING_HEAD,
});

/** True when the tool's Host is None for `kind`. */
export const openingToolFree = (s: { toolDefaults: ToolDefaults }, kind: 'door' | 'window'): boolean => !!s.toolDefaults[kind].standalone;

/**
 * The free opening the tool places at `at` turned to `angle`: the active
 * storey, the tool's width, heights, depth and layer, and the working
 * renovation status.
 */
export const freeToolSpec = (
  s: Pick<AppState, 'model' | 'toolDefaults' | 'activeLevelId' | 'workingRenovationStatus'>,
  kind: 'door' | 'window',
  width: number,
  at: [number, number],
  angle: number,
): FreeOpeningSpec => {
  const d = s.toolDefaults;
  const levelId = s.activeLevelId && s.model.levels[s.activeLevelId] ? s.activeLevelId : LEVEL_0_ID;
  const thickness = d[kind].thickness > 0 ? d[kind].thickness : DEFAULT_FREE_OPENING_THICKNESS;
  return {
    free: { at: [at[0], at[1]], angle, thickness },
    levelId,
    ...newElementLayer(s),
    ...withReno(s.workingRenovationStatus ?? 'existing'),
    width,
    kind,
    ...freeToolHeights(d, kind),
  };
};

/**
 * The type a free opening of `kind` takes: the tool's (a Space hosted as that
 * kind, or a snapshot the model keeps), else the catalog starter, adopted now
 * (`adopted` = a new Space the caller files under its next model step). Null
 * when neither resolves.
 */
const freeOpeningType = (s: AppState, kind: OpeningKind): { spaceId: Id; adopted: Id | null } | null => {
  const own = s.toolDefaults.openingType?.[kind];
  if (own && (s.spaces[own]?.object?.host === kind || s.model.openingTypes?.[own]?.kind === kind)) return { spaceId: own, adopted: null };
  const known = new Set(Object.keys(s.spaces));
  const spaceId = s.adoptCatalogType(FREE_OPENING_STARTER[kind], undefined, { fileLater: true });
  if (!spaceId) return null;
  return { spaceId, adopted: known.has(spaceId) ? null : spaceId };
};

export const createOpeningsSlice: StoreSlice<OpeningsSlice> = (set, get, commit) => ({
  openingTool: null,

  startOpeningTool: (kind) =>
    set({
      openingTool: { kind, width: get().toolDefaults[kind].width, cursor: null },
      stairTool: null,
      structuralTool: null,
      plantTool: null,
      lampTool: null,
      roomTool: null,
      roofTool: null,
      roofGablePick: null,
      // Owns the cursor: stand down other commands + clear selection (the
      // section-tool pattern).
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
    }),

  setOpeningToolCursor: (point) => {
    const tool = get().openingTool;
    if (tool) set({ openingTool: { ...tool, cursor: point } });
  },

  placeOpeningAt: (point) => {
    const s = get();
    const tool = s.openingTool;
    if (!tool) return null;
    if (openingToolFree(s, tool.kind)) {
      // Host None: the first click is the centre, the second the direction.
      if (!tool.pendingFree) {
        set({ openingTool: { ...tool, pending: null, pendingFree: { at: [point[0], point[1]] } } });
        return null;
      }
      const turn = freeToolTurn(tool.kind, tool.pendingFree.at, point);
      if (!turn) return null; // on the centre: no direction yet
      const spec = freeToolSpec(s, tool.kind, tool.width, tool.pendingFree.at, turn.angle);
      const refused = validateOpening(s.model, spec);
      if (refused !== null) {
        s.setNotice(`No ${tool.kind} placed: ${refused}.`);
        return null;
      }
      const type = freeOpeningType(s, tool.kind);
      if (!type) {
        s.setNotice(`No ${tool.kind} placed: no ${tool.kind} type to give it.`);
        return null;
      }
      let made: Id | null = null;
      const before = get().model;
      commit((m) => {
        made = createOpening(m, spec);
        if (made && turn.flipSwing) m.openings![made].flipSwing = true;
        if (made) stampOpeningType(get(), m, made, type.spaceId);
        return m;
      }, 'opening.add');
      // The adopted starter and the opening are one undo step.
      if (type.adopted && get().model !== before) fileItemCreation(before, type.adopted);
      const now = get().openingTool;
      if (now) set({ openingTool: { ...now, pendingFree: null } });
      return made;
    }
    // A door's second click: the cursor's side of the wall is the swing side,
    // its end of the opening the hinge jamb.
    if (tool.pending) {
      const spec = tool.pending;
      const hand = doorHandingAt(s.model, spec, point);
      let made: Id | null = null;
      commit((m) => {
        made = createOpening(m, spec);
        if (made && hand.flipSwing) m.openings![made].flipSwing = true;
        if (made && hand.flipHinge) m.openings![made].flipHinge = true;
        if (made) stampOpeningType(s, m, made, s.toolDefaults.openingType?.door);
        return m;
      }, 'opening.add');
      set({ openingTool: { ...tool, pending: null } });
      return made;
    }
    const placement = openingToolPlacement(s, point, tool.kind, tool.width);
    if (!placement) {
      // Not over a wall: a hosted opening only goes into a wall.
      s.setNotice('Not over a wall. Set Host to None to place it free.');
      return null;
    }
    if (placement.reason !== null) {
      s.setNotice(`No room for a ${tool.kind} here: ${placement.reason}.`);
      return null;
    }
    const spec = { ...placement.spec, ...toolOpeningHeights(s, tool.kind, placement.spec.wallId) };
    const refused = validateOpening(s.model, spec);
    if (refused !== null) {
      s.setNotice(`No ${tool.kind} placed: ${refused}.`);
      return null;
    }
    if (tool.kind === 'door') {
      // First click: the door's place in the wall is fixed; the next click hangs it.
      set({ openingTool: { ...tool, pending: spec } });
      return null;
    }
    let created: Id | null = null;
    commit((m) => {
      created = createOpening(m, spec);
      if (created) stampOpeningType(s, m, created, s.toolDefaults.openingType?.window);
      return m;
    }, 'opening.add');
    return created;
  },

  cancelOpeningTool: (step) => {
    const tool = get().openingTool;
    if (step && (tool?.pending || tool?.pendingFree)) set({ openingTool: { ...tool, pending: null, pendingFree: null } });
    else set({ openingTool: null });
  },

  addOpening: (spec: OpeningSpec): Id | null => {
    // Validate against the CURRENT model first so the caller gets the reason
    // synchronously; the commit re-validates inside createOpening anyway.
    const reason = validateOpening(get().model, spec);
    if (reason !== null) return null;
    let created: Id | null = null;
    commit((m) => {
      created = createOpening(m, spec);
      return m;
    }, 'opening.add');
    return created;
  },

  updateOpening: (id: Id, patch: OpeningPatch) => {
    const s = get();
    const o = s.model.openings?.[id];
    if (!o) return;
    const next = patchedOpening(s.model, o, patch);
    // Re-anchor validation (ignoring itself); an invalid edit changes nothing and says why.
    const reason = typeof next === 'string' ? next : validateOpening(s.model, next, id);
    if (reason !== null) s.setNotice(`${o.kind === 'door' ? 'Door' : 'Window'} not changed: ${reason}.`);
    commit((m) => {
      // A refused attempt is still logged (a no-op commit takes no undo step).
      if (reason === null && typeof next !== 'string') m.openings![id] = next;
      return m;
    }, 'opening.update');
  },

  updateOpenings: (ids, patch) => {
    let refused = 0;
    let why = '';
    commit((m) => {
      refused = 0;
      // One after another: each is checked against its neighbours as already changed.
      for (const id of ids) {
        const o = m.openings?.[id];
        if (!o) continue;
        const next = patchedOpening(m, o, patch);
        const reason = typeof next === 'string' ? next : validateOpening(m, next, id);
        if (reason === null && typeof next !== 'string') m.openings![id] = next;
        else {
          refused++;
          why ||= reason ?? '';
        }
      }
      return m;
    }, 'opening.update');
    if (refused) get().setNotice(`${refused} of ${ids.length} not changed: ${why}.`);
  },

  setOpeningKind: (id, kind) => {
    const s = get();
    const o = s.model.openings?.[id];
    if (!o || o.kind === kind) return;
    // What only the old kind means goes: its heights, type (with its values), door style and hand.
    const { sillHeight: _sill, headHeight: _head, typeId: _type, values: _values, doorStyle: _style, flipHinge: _hinge, flipSwing: _swing, ...rest } = o;
    const next: WallOpening = isFreeOpening(o)
      ? { ...(rest as Omit<FreeOpening, 'headHeight' | 'sillHeight'>), kind, ...freeToolHeights(s.toolDefaults, kind) }
      : { ...(rest as Omit<HostedOpening, 'headHeight' | 'sillHeight'>), kind, ...toolOpeningHeights(s, kind, o.wallId) };
    const reason = validateOpening(s.model, next, id);
    if (reason !== null) {
      s.setNotice(`Not changed to a ${kind}: ${reason}.`);
      return;
    }
    // A free opening keeps a type: the new kind's tool type, else its starter.
    const type = isFreeOpening(o) ? freeOpeningType(s, kind) : null;
    if (isFreeOpening(o) && !type) {
      s.setNotice(`Not changed to a ${kind}: no ${kind} type to give it.`);
      return;
    }
    const before = get().model;
    commit((m) => {
      m.openings![id] = next;
      stampOpeningType(get(), m, id, type ? type.spaceId : s.toolDefaults.openingType?.[kind]);
      pruneOpeningTypes(m);
      return m;
    }, 'opening.kind');
    if (type?.adopted && get().model !== before) fileItemCreation(before, type.adopted);
  },

  detachOpening: (id) => {
    const s = get();
    const o = s.model.openings?.[id];
    if (!o || isFreeOpening(o)) return;
    const r = detachedOpening(s.model, o);
    if ('reason' in r) {
      s.setNotice(`Not detached: ${r.reason}.`);
      return;
    }
    // A free opening keeps a type: an untyped one takes the tool's, else the starter.
    const type = o.typeId ? null : freeOpeningType(s, o.kind);
    if (!o.typeId && !type) {
      s.setNotice(`Not detached: no ${o.kind} type to give it.`);
      return;
    }
    const before = get().model;
    commit((m) => {
      const target = { kind: 'opening' as const, id };
      const from = tagTargetPoint(m, target);
      m.openings![id] = cloneData(r.opening);
      if (type) stampOpeningType(get(), m, id, type.spaceId);
      const to = tagTargetPoint(m, target);
      if (from && to) shiftTagsOf(m, target, to[0] - from[0], to[1] - from[1]);
      return m;
    }, 'opening.detach');
    if (type?.adopted && get().model !== before) fileItemCreation(before, type.adopted);
  },

  hostOpening: (id) => {
    const s = get();
    const o = s.model.openings?.[id];
    if (!o || !isFreeOpening(o)) return;
    const reno = withElementHides(renoContext(s.model, s.activeRenovationFilterId), s.model.renovationStyles, s.hiddenElementIds);
    const r = hostedOpeningAt(s.model, o, (wallId) => {
      const w = s.model.walls[wallId];
      return !!w && !isLayerHidden(w.layerId, s.hiddenLayerIds) && !isRenoHidden(w, reno);
    });
    if ('reason' in r) {
      s.setNotice(`Not hosted: ${r.reason}.`);
      return;
    }
    commit((m) => {
      const target = { kind: 'opening' as const, id };
      const from = tagTargetPoint(m, target);
      m.openings![id] = cloneData(r.opening);
      const to = tagTargetPoint(m, target);
      if (from && to) shiftTagsOf(m, target, to[0] - from[0], to[1] - from[1]);
      return m;
    }, 'opening.host');
  },

  rotateOpening: (id, rad) => {
    const o = get().model.openings?.[id];
    if (!o || !isFreeOpening(o) || !Number.isFinite(rad)) return;
    commit((m) => {
      const cur = m.openings?.[id];
      if (cur && isFreeOpening(cur)) m.openings![id] = freeOpeningTurnedBy(cur, rad);
      return m;
    }, 'opening.rotate');
  },

  flipOpening: (id: Id, which: 'hinge' | 'swing') =>
    commit((m) => {
      const o = m.openings?.[id];
      if (!o) return m;
      // Toggle-and-drop-when-default, like every optional boolean field.
      const field = which === 'hinge' ? 'flipHinge' : 'flipSwing';
      if (o[field]) delete o[field];
      else o[field] = true;
      return m;
    }, 'opening.flip'),

  setOpeningScheduleData: (id, patch) =>
    commit((m) => {
      const o = m.openings?.[id];
      if (!o) return m;
      const { remarks, ...specPatch } = patch;
      const spec = patchOpeningSpec(o.spec, specPatch);
      if (spec) o.spec = spec;
      else delete o.spec;
      if (remarks !== undefined) {
        const r = remarks?.trim();
        if (r) o.remarks = r;
        else delete o.remarks;
      }
      return m;
    }, 'opening.schedule'),

  deleteOpening: (id: Id) => {
    commit((m) => {
      if (m.openings) delete m.openings[id];
      return m;
    }, 'opening.delete');
    if (get().selectedOpeningId === id) set({ selectedOpeningId: null });
  },
});

/**
 * Opening `o` with `patch`, or why the patch cannot apply. A hosted opening
 * takes the offset, width and heights; a free one the width, heights,
 * placement, storey, layer (null = none) and renovation status. A field of the
 * other kind refuses the patch.
 */
export const patchedOpening = (m: SceneModel, o: WallOpening, patch: OpeningPatch): WallOpening | string => {
  const { distance, width, sillHeight, headHeight, free, levelId, layerId, renovation } = patch;
  const common = {
    ...(width !== undefined ? { width } : {}),
    ...('sillHeight' in patch ? { sillHeight } : {}),
  };
  if (!isFreeOpening(o)) {
    if (free || levelId !== undefined || layerId !== undefined || renovation !== undefined) return 'it takes its storey, layer and place from its wall';
    return { ...o, ...common, ...(distance !== undefined ? { distance } : {}), ...('headHeight' in patch ? { headHeight } : {}) };
  }
  if (distance !== undefined) return 'a free opening has no offset';
  if ('headHeight' in patch && headHeight == null) return 'a free opening needs a head height';
  if (layerId && !m.layers?.[layerId]) return `no layer "${layerId}"`;
  const next: FreeOpening = {
    ...o,
    ...common,
    ...(headHeight != null ? { headHeight } : {}),
    ...(free ? { free: { ...o.free, ...free } } : {}),
    ...(levelId !== undefined ? { levelId } : {}),
  };
  if (layerId !== undefined) {
    if (layerId) next.layerId = layerId;
    else delete next.layerId;
  }
  if (renovation !== undefined) {
    if (renovation !== 'existing') next.renovation = renovation;
    else delete next.renovation;
  }
  return next;
};

/** Re-exported for walls.ts — wall deletions prune their openings. */
export { pruneOpenings };
