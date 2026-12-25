/**
 * Level tools and the project datum (v94, gap G16).
 *
 * One tool state drives four annotation kinds (`levelAnnotationFromClicks`
 * in core decides what the clicks make):
 *  - Level marker (sections, elevations): one click; on a storey datum it
 *    follows that storey.
 *  - Spot level (plans): one click; it reads the surface under it live.
 *  - Angular dimension (sections, elevations): vertex, then one point on
 *    each arm.
 *  - Level dimension (sections, elevations): bottom and top; the storeys
 *    between join the chain.
 * The tool stays armed after a placement so several can go down in a row;
 * Escape ends it. A click in another view (or the plan) than the first one
 * starts over there.
 */
import {
  makeId,
  insertLevelsDemo as insertLevelsDemoRecords,
  isHostView,
  isHostedLevelKind,
  levelAnnotationFromClicks,
  withReno,
  LEVEL_0_ID,
  LEVEL_TOOL_CLICKS,
} from '@core/index';
import type { AppState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newElementLayer } from './toolDefaults';

type LevelAnnotationsSlice = Pick<
  AppState,
  'levelTool' | 'startLevelTool' | 'levelToolCursor' | 'placeLevelToolPoint' | 'cancelLevelTool' | 'setDatumOffset' | 'insertLevelsDemo'
>;

/** Every other command stood down, the selection cleared (the Roof tool pattern). */
const standDown = (): Partial<AppState> => ({
  stairTool: null,
  structuralTool: null,
  plantTool: null,
  lampTool: null,
  openingTool: null,
  datumTool: null,
  sectionTool: null,
  roofTool: null,
  roomTool: null,
  annoDim: null,
  alignDim: null,
  textTool: null,
  draw: null,
  measure: null,
  move: null,
  split: null,
  pushpull: null,
  moveDim: null,
  crop: null,
  setOrigin: null,
  rotateRef: null,
  rotate: null,
  mirror: null,
  copyArray: null,
  contour: null,
  spot: null,
  palette: null,
  roofGablePick: null,
  ...clearedSelection(),
  linkSourceId: null,
  hover: null,
});

export const createLevelAnnotationsSlice: StoreSlice<LevelAnnotationsSlice> = (set, get, commit) => ({
  levelTool: null,

  startLevelTool: (kind) => set({ ...standDown(), levelTool: { kind, clicks: [], cursor: null } }),

  levelToolCursor: (point) => {
    const tool = get().levelTool;
    if (tool) set({ levelTool: { ...tool, cursor: [point[0], point[1]] } });
  },

  placeLevelToolPoint: (point, hostViewId) => {
    const s = get();
    const tool = s.levelTool;
    if (!tool) return null;
    // A hosted kind needs a section or elevation view; a spot level a plan.
    if (isHostedLevelKind(tool.kind) ? !hostViewId || !isHostView(s.model, hostViewId) : !!hostViewId) return null;
    const p: [number, number] = [point[0], point[1]];
    const sameFrame = (tool.hostViewId ?? null) === (hostViewId ?? null);
    const clicks = sameFrame ? [...tool.clicks, p] : [p];
    const id = makeId('anno');
    const anno = levelAnnotationFromClicks(s.model, tool.kind, id, clicks, {
      hostViewId,
      levelId: s.activeLevelId ?? LEVEL_0_ID,
    });
    if (!anno) {
      // More clicks to come, or a degenerate pick: keep what makes sense.
      const full = clicks.length >= LEVEL_TOOL_CLICKS[tool.kind];
      set({ levelTool: { kind: tool.kind, clicks: full ? [] : clicks, cursor: p, ...(hostViewId ? { hostViewId } : {}) } });
      return null;
    }
    commit((m) => {
      m.annotations[id] = { ...anno, ...withReno(get().workingRenovationStatus), ...newElementLayer(get()) };
      return m;
    }, 'annotation.level');
    set({ levelTool: { kind: tool.kind, clicks: [], cursor: p, ...(hostViewId ? { hostViewId } : {}) } });
    return id;
  },

  cancelLevelTool: () => set({ levelTool: null }),

  insertLevelsDemo: () => {
    let out: ReturnType<typeof insertLevelsDemoRecords> | null = null;
    commit((m) => {
      out = insertLevelsDemoRecords(m);
      return m;
    }, 'levels.demo');
    return out!;
  },

  setDatumOffset: (mm) => {
    const v = Number.isFinite(mm) ? mm : 0;
    const cur = get().model.docSettings?.datumOffset ?? 0;
    if (cur === v) return;
    commit((m) => {
      m.docSettings = { ...m.docSettings };
      if (v) m.docSettings.datumOffset = v;
      else delete m.docSettings.datumOffset;
      return m;
    }, 'project.datum');
  },
});
