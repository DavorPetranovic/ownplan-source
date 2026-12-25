/**
 * Sections slice (v64, stage 1): section-line CRUD plus the transient two-click
 * **section placement** command (modelled on the dimension tool). The first
 * click anchors the line's start, the second commits — creating the
 * {@link SectionLine} marker AND its driving `View` (kind 'section') in one
 * undo step. Deleting a line deletes its view (and any viewports showing it),
 * mirroring `deleteView`'s cleanup.
 */
import {
  makeId,
  defaultSectionSide,
  nextSectionName,
  removeViews,
  viewIdsOfSource,
  withReno,
  addFourElevations,
  elevatedFaces,
  ELEVATION_FACES,
  addInteriorElevation,
  keepHostedInPlace,
  LEVEL_0_ID,
  type NewMarkerOpts,
  type SceneModel,
  viewOf,
} from '@core/index';
import { newElementLayer } from './toolDefaults';
import type { AppState, SectionToolState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';

/** Each new elevation marker takes the tool card's basics, like every other new element (v84). */
const markerOpts = (s: AppState, m: SceneModel): NewMarkerOpts => ({
  makeId,
  spaceId: s.activeSpaceId,
  extra: { ...newElementLayer({ toolDefaults: s.toolDefaults, model: m }), ...withReno(s.workingRenovationStatus ?? 'existing') },
});

/**
 * Arm the two-click tool (a section, or an interior elevation): it owns the
 * cursor, so other commands stand down and the selection clears (the
 * dimension-tool pattern).
 */
const armedSectionTool = (sectionTool: SectionToolState): Partial<AppState> => ({
  sectionTool,
  openingTool: null,
  stairTool: null,
  structuralTool: null,
  plantTool: null,
  lampTool: null,
  roomTool: null,
  roofTool: null,
  roofGablePick: null,
  placePanelOpen: false,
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
  // Drop the hover candidate list: a click while drawing places a point,
  // it must not pick the element that was under the cursor.
  hover: null,
});

type SectionsSlice = Pick<
  AppState,
  | 'sectionTool'
  | 'startSectionLine'
  | 'sectionCursor'
  | 'placeSectionPoint'
  | 'cancelSectionLine'
  | 'selectSectionLine'
  | 'renameSectionLine'
  | 'setSectionDepth'
  | 'setSectionGroundAt'
  | 'setSectionBelowGround'
  | 'flipSectionLineSide'
  | 'setSectionLayer'
  | 'setSectionRenovation'
  | 'deleteSectionLine'
  | 'startMoveSectionLine'
  | 'createElevations'
  | 'startInteriorElevation'
>;

export const createSectionsSlice: StoreSlice<SectionsSlice> = (set, get, commit) => ({
  sectionTool: null,

  startSectionLine: () => set(armedSectionTool({ a: null, cursor: null })),

  startInteriorElevation: () => set(armedSectionTool({ a: null, cursor: null, mode: 'interior' })),

  createElevations: () => {
    const s = get();
    let ids: string[] = [];
    // Every direction covered: no empty undo step, a notice instead.
    if (elevatedFaces(s.model).size === ELEVATION_FACES.length) {
      s.setNotice('All four elevations exist');
      return ids;
    }
    // One undo step: the missing markers and their views (the section-tool pattern).
    commit((m) => {
      ids = addFourElevations(m, markerOpts(s, m));
      return m;
    });
    if (ids.length) set({ sectionTool: null, ...clearedSelection(), selectedSectionLineId: ids[0] });
    return ids;
  },

  sectionCursor: (point) => {
    const { sectionTool } = get();
    if (!sectionTool) return;
    set({ sectionTool: { ...sectionTool, cursor: point } });
  },

  placeSectionPoint: (point) => {
    const s = get();
    const tool = s.sectionTool;
    if (!tool) return;
    if (!tool.a) {
      set({ sectionTool: { ...tool, a: point } });
      return;
    }
    const a: [number, number] = tool.a;
    const b: [number, number] = point;
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) return; // zero-length: keep waiting
    if (tool.mode === 'interior') {
      // An interior elevation: `a` stands in the room, `b` gives the direction it looks.
      commit((m) => {
        addInteriorElevation(m, a, b, s.activeLevelId ?? LEVEL_0_ID, markerOpts(s, m));
        return m;
      });
      set({ sectionTool: { a: null, cursor: null, mode: 'interior' }, axisLock: null, ...clearedSelection() });
      return;
    }
    const side = defaultSectionSide(s.model, a, b);
    const lineId = makeId('secline');
    const viewId = makeId('view');
    const name = nextSectionName(s.model);
    const spaceId = s.activeSpaceId;
    // One undo step creates marker + view together (they live and die as one).
    commit((m) => {
      m.views[viewId] = { id: viewId, name, kind: 'section', scale: 100, spaceId, sectionLineId: lineId, seeThroughGlass: true };
      m.sectionLines[lineId] = {
        id: lineId,
        name,
        a,
        b,
        side,
        viewId,
        belowGround: 'hidden',
        // The tool card's basics, like every other new element.
        ...newElementLayer({ toolDefaults: s.toolDefaults, model: m }),
        ...withReno(s.workingRenovationStatus ?? 'existing'),
      };
      return m;
    });
    // The tool stays armed for the next line (Escape ends it).
    set({ sectionTool: { a: null, cursor: null }, axisLock: null, ...clearedSelection() });
  },

  cancelSectionLine: () => set({ sectionTool: null }),

  // A section marker selected as a unit (the `selectAnnotation` pattern);
  // passing null just clears.
  selectSectionLine: (id) =>
    set(id ? { ...clearedSelection(), selectedSectionLineId: id, palette: null } : { ...clearedSelection() }),

  renameSectionLine: (id, name) => {
    const t = name.trim();
    if (!t) return;
    commit((m) => {
      const line = m.sectionLines[id];
      if (!line) return m;
      line.name = t;
      // The marker names the drawing: keep the driving view's name in step.
      const v = m.views[line.viewId];
      if (v) v.name = t;
      return m;
    });
  },

  setSectionDepth: (id, depth) =>
    commit((m) => {
      const line = m.sectionLines[id];
      if (!line) return m;
      if (depth === null || !Number.isFinite(depth) || depth <= 0) delete line.depth;
      else line.depth = depth;
      return m;
    }),

  setSectionGroundAt: (id, mm) =>
    commit((m) => {
      const line = m.sectionLines[id];
      if (!line) return m;
      if (mm === null || !Number.isFinite(mm) || mm === 0) delete line.groundAt;
      else line.groundAt = mm;
      return m;
    }),

  setSectionBelowGround: (id, hidden) =>
    commit((m) => {
      const line = m.sectionLines[id];
      if (!line) return m;
      if (hidden) line.belowGround = 'hidden';
      else delete line.belowGround;
      return m;
    }),

  flipSectionLineSide: (id) =>
    commit((m) => {
      const line = m.sectionLines[id];
      if (!line) return m;
      const before = { ...line };
      line.side = line.side === 1 ? -1 : 1;
      keepHostedInPlace(m, id, before, line);
      return m;
    }),

  setSectionLayer: (id, layerId) =>
    commit((m) => {
      const line = m.sectionLines[id];
      if (!line) return m;
      if (layerId) line.layerId = layerId;
      else delete line.layerId; // no layer: always visible
      return m;
    }),

  setSectionRenovation: (id, status) =>
    commit((m) => {
      const line = m.sectionLines[id];
      if (!line) return m;
      if (status === 'existing') delete line.renovation;
      else line.renovation = status;
      return m;
    }),

  // Arm the shared move gesture on a marker (the startSelectionMove pattern:
  // click a base point, drag/type the delta, click/Enter commits — the marker
  // slides rigidly and its section re-cuts). The palette stays open, swapping
  // to the shared Move HUD while the command runs.
  startMoveSectionLine: (id) => {
    if (!get().model.sectionLines[id]) return;
    set({
      move: { target: { kind: 'sectionLine', id }, base: null, dx: 0, dy: 0, keyboard: false },
      rotate: null,
      mirror: null,
    });
  },

  deleteSectionLine: (id) => {
    const line = get().model.sectionLines[id];
    if (!line) return;
    const viewId = line.viewId;
    commit((m) => {
      delete m.sectionLines[id];
      // D3: the source goes with its views and their drawings, in this one commit.
      removeViews(m, [viewId, ...viewIdsOfSource(m, { kind: 'section', sectionLineId: id })]);
      return m;
    });
    // Any view of the line may have been active, not only its driving one.
    const s = get();
    set({
      ...(s.selectedSectionLineId === id ? { selectedSectionLineId: null, palette: null } : {}),
      ...(s.activeViewId && !viewOf(s, s.activeViewId) ? { activeViewId: null } : {}),
      ...(s.activeView3dId && !viewOf(s, s.activeView3dId) ? { activeView3dId: null } : {}),
    });
  },
});
