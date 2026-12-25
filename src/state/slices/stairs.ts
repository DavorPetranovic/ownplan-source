/**
 * Stairs command family (v67): the placement tool (base point, then the climb
 * direction), edits and delete. Labeled commits for the P1 action log. Moving a
 * stair is the shared Move command (`startMoveStair`, slices/move.ts).
 *
 * A stair's record holds its SEED (builder + params, v78). Two edit paths, on
 * purpose: `updateStair` writes the common fields and cannot reach the seed;
 * `updateStairParams` is the seed edit and goes through the builder's gate.
 * The tool places the seed held in `toolDefaults.stair`, whole, in the stair
 * style held in `toolDefaults.stairDisplay`. A stair's style (`styleId`) is a
 * common field: it goes through `updateStair`, like the layer.
 */
import {
  cleanStairMaterials,
  createStair,
  makeId,
  setStairBuilder,
  setStairParams,
  stairEditor,
  type Level,
  stairRotationAt,
  stairPositionTurnedTo,
  stairHomeLevel,
  withReno,
  RENOVATION_STATUSES,
  DEFAULT_STAIR_STYLE_ID,
  type Id,
  type StairParams,
  type StairPatch,
  type StairSpec,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newElementLayer, toolDefaultsOf, toolStairHeightFields } from './toolDefaults';

type StairsSlice = Pick<
  AppState,
  | 'addStair'
  | 'updateStair'
  | 'updateStairParams'
  | 'updateStairBuilder'
  | 'insertStairsDemo'
  | 'deleteStair'
  | 'stairTool'
  | 'startStairTool'
  | 'setStairToolCursor'
  | 'clickStairTool'
  | 'cancelStairTool'
  | 'selectStair'
  | 'selectOpening'
>;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const createStairsSlice: StoreSlice<StairsSlice> = (set, get, commit) => ({
  stairTool: null,

  startStairTool: () =>
    set({
      stairTool: { base: null, cursor: null },
      // Owns the cursor: stand down other commands + clear selection (the
      // Door / Window tool pattern).
      openingTool: null,
      structuralTool: null,
      plantTool: null,
      lampTool: null,
      roomTool: null,
      roofTool: null,
      roofGablePick: null,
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
    }),

  setStairToolCursor: (point) => {
    const tool = get().stairTool;
    if (tool) set({ stairTool: { ...tool, cursor: point } });
  },

  clickStairTool: (point) => {
    const tool = get().stairTool;
    if (!tool) return null;
    if (!tool.base) {
      set({ stairTool: { base: [point[0], point[1]], cursor: [point[0], point[1]] } });
      return null;
    }
    // The tool's seed goes onto the record whole: its builder and every one of
    // its params, so the placed stair is editable from the same settings.
    const seed = get().toolDefaults.stair;
    // The tool's stair style, while it still exists (absent = the default style).
    const styleId = toolDefaultsOf(get()).stairDisplay?.styleId;
    const styled = styleId && styleId !== DEFAULT_STAIR_STYLE_ID && get().model.stairStyles?.[styleId] ? { styleId } : {};
    // Where it starts and ends (v80): the tool's height values on the active storey.
    const { levelId: _home, ...height } = toolStairHeightFields(
      toolDefaultsOf(get()).stairHeight,
      get().activeLevelId,
      get().model.levels,
    );
    void _home;
    const id = get().addStair({
      position: tool.base,
      rotation: stairRotationAt(tool.base, point),
      builder: seed.builder,
      params: seed.params,
      ...height,
      ...newElementLayer(get()),
      ...styled,
    });
    // The tool stays armed for the next stair (Escape ends it).
    set({ stairTool: { base: null, cursor: null }, ...clearedSelection() });
    return id;
  },

  cancelStairTool: (step) => {
    const tool = get().stairTool;
    if (step && tool?.base) set({ stairTool: { base: null, cursor: tool.cursor } });
    else set({ stairTool: null });
  },

  selectStair: (id) => set({ ...clearedSelection(), selectedStairId: id }),
  selectOpening: (id) => set({ ...clearedSelection(), selectedOpeningId: id }),

  addStair: (spec: StairSpec): Id => {
    let created = '' as Id;
    const levelId = get().activeLevelId ?? undefined;
    commit((m) => {
      created = createStair(m, { levelId, ...spec });
      // New elements take the working renovation status ('existing' stores nothing).
      Object.assign(m.stairs![created], withReno(get().workingRenovationStatus ?? 'existing'));
      return m;
    }, 'stair.add');
    return created;
  },

  updateStair: (id: Id, patch: StairPatch) =>
    commit((m) => {
      const s = m.stairs?.[id];
      if (!s || !patch) return m;
      // Only the common keys are copied, whatever else the patch carries at
      // runtime: the seed (builder / params / cured) is out of this path's reach.
      const next = { ...s };
      if (typeof patch.name === 'string') next.name = patch.name;
      const pos: unknown = patch.position;
      const moved = Array.isArray(pos) && pos.length === 2 && finite(pos[0]) && finite(pos[1]);
      if (finite(patch.rotation)) {
        // A new direction turns the stair about its anchor point (unless the
        // same patch says where the stair goes).
        if (!moved && patch.rotation !== s.rotation) next.position = stairPositionTurnedTo(s, patch.rotation);
        next.rotation = patch.rotation;
      }
      if (moved) next.position = [pos[0], pos[1]];
      // Absent is the default for both: no layer, and 'existing'.
      if ('layerId' in patch) {
        if (typeof patch.layerId === 'string' && patch.layerId) next.layerId = patch.layerId;
        else delete next.layerId;
      }
      // A stair style the model has; the default style is stored as absent, and
      // so is an id the model does not have.
      if ('styleId' in patch) {
        const sid: unknown = patch.styleId;
        if (typeof sid === 'string' && sid && sid !== DEFAULT_STAIR_STYLE_ID && m.stairStyles?.[sid]) next.styleId = sid;
        else delete next.styleId;
      }
      // Height relations (v80). A default is stored as absent; a value that is
      // no number (or no storey of the model) leaves the field as it was.
      if (finite(patch.baseOffset)) {
        if (patch.baseOffset === 0) delete next.baseOffset;
        else next.baseOffset = patch.baseOffset;
      }
      if (typeof patch.topLinked === 'boolean') {
        if (patch.topLinked) delete next.topLinked;
        else next.topLinked = false;
      }
      if ('topLevelId' in patch) {
        const tid: unknown = patch.topLevelId;
        const home = stairHomeLevel(m, next);
        // Only a storey above the home storey: a top below its foot is no stair.
        if (typeof tid === 'string' && tid && m.levels[tid] && (!home || m.levels[tid].elevation > home.elevation)) {
          next.topLevelId = tid;
        }
        else if (!tid) delete next.topLevelId;
      }
      if (finite(patch.topOffset)) {
        if (patch.topOffset === 0) delete next.topOffset;
        else next.topOffset = patch.topOffset;
      }
      if (finite(patch.height) && patch.height > 0) next.height = patch.height;
      // Stairwell (v89): off is stored as absent.
      if (typeof patch.cutsSlabs === 'boolean') {
        if (patch.cutsSlabs) next.cutsSlabs = true;
        else delete next.cutsSlabs;
      }
      // Part materials (v121): the whole map; a part left out goes back to its own colour.
      if ('materials' in patch) {
        const links = cleanStairMaterials(patch.materials, m.materials);
        if (links) next.materials = links;
        else delete next.materials;
      }
      if (patch.renovation !== undefined && RENOVATION_STATUSES.includes(patch.renovation)) {
        if (patch.renovation === 'existing') delete next.renovation;
        else next.renovation = patch.renovation;
      }
      m.stairs![id] = next;
      return m;
    }, 'stair.update'),

  updateStairParams: (id: Id, patch: StairParams) =>
    commit((m) => {
      setStairParams(m, id, patch); // refused (invalid, unknown builder) = no-op
      return m;
    }, 'stair.update'),

  updateStairBuilder: (id: Id, builderId: string) => {
    commit((m) => {
      setStairBuilder(m, id, builderId); // same builder, unknown builder = no-op
      return m;
    }, 'stair.update');
    // A builder without an editor cannot stay in one.
    if (!stairEditor(get().model.stairs?.[id]?.builder ?? '')) get().closeStairEditor(id);
  },

  insertStairsDemo: () => {
    commit((m) => {
      const ground = Object.values(m.levels).sort((a, b) => a.elevation - b.elevation)[0];
      if (!Object.values(m.levels).some((l) => l.elevation > (ground?.elevation ?? 0))) {
        const id = makeId('level');
        m.levels[id] = { id, name: 'Level 1', elevation: (ground?.elevation ?? 0) + 2975 } as Level;
      }
      const at = (x: number, builder: string, params: StairParams, name: string) =>
        createStair(m, { position: [x, 0], rotation: Math.PI / 2, builder, params, name, ...(ground ? { levelId: ground.id } : {}) });
      at(0, 'basic', {}, 'Straight');
      at(3000, 'quarter', {}, 'L landing');
      at(7000, 'quarter', { turnType: 'winders' }, 'L winders');
      at(11000, 'half', {}, 'U landing');
      return m;
    }, 'stair.demo');
  },

  deleteStair: (id: Id) => {
    // Its editor closes first, while its tile still names a stair: the layout
    // goes back to what it was before the editor opened.
    get().closeStairEditor(id);
    commit((m) => {
      if (m.stairs) delete m.stairs[id];
      // Its railings (v95) go with it: they have no flight left to follow.
      for (const r of Object.values(m.railings ?? {}))
        if (r.host?.kind === 'stair' && r.host.stairId === id) delete m.railings![r.id];
      return m;
    }, 'stair.delete');
    if (get().selectedStairId === id) set({ selectedStairId: null });
  },
});
