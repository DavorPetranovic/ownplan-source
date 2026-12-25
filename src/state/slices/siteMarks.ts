/**
 * Site marks (v104, gap G38): the Site tool and site mark edits.
 *
 * One tool places all five marks; the mark it places is chosen on the tool
 * card (Properties while the tool is armed):
 *  - pit and downpipe: every click places one;
 *  - gradient and grid line: the first click sets the start, the second the
 *    end; a grid line takes the next free label of its family (A, B, C... or
 *    1, 2, 3...);
 *  - pipe: clicks chain runs (the next run starts where the last ended);
 *    Escape drops the start point, then ends the tool.
 * Labelled commits for the P1 action log. Moving and deleting a mark go
 * through the annotation selection (the shared Move and Delete).
 */
import {
  makeId,
  emptyModel,
  insertSiteDemo,
  serializeModel,
  nextGridLabel,
  siteMarkLevel,
  withReno,
  type Id,
  type SiteMarkAnno,
  type SiteMarkKind,
} from '@core/index';
import type { AppState, SiteToolState } from '../store';
import type { StoreSlice } from './types';
import { clearedSelection } from './clearTransient';
import { newElementLayer } from './toolDefaults';

type SiteSlice = Pick<
  AppState,
  | 'siteTool'
  | 'startSiteTool'
  | 'setSiteToolOptions'
  | 'setSiteToolCursor'
  | 'clickSiteTool'
  | 'cancelSiteTool'
  | 'addSiteMark'
  | 'updateSiteMark'
  | 'insertSiteDemo'
>;

/** Every other command stood down, the selection cleared (the Column tool pattern). */
const standDown = (): Partial<AppState> => ({
  structuralTool: null,
  plantTool: null,
  lampTool: null,
  stairTool: null,
  roomTool: null,
  roofTool: null,
  roofGablePick: null,
  openingTool: null,
  datumTool: null,
  sectionTool: null,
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
  contour: null,
  spot: null,
  palette: null,
  ...clearedSelection(),
  linkSourceId: null,
  hover: null,
});

/** The tool's starting options. */
export const SITE_TOOL_DEFAULTS: Omit<SiteToolState, 'mark' | 'start' | 'cursor'> = {
  pitSize: 450,
  downpipeSize: 90,
  pipeSize: 100,
  grade: 1,
  gridFamily: 'letter',
};

/** The size field a mark's tool card edits (null = the mark has none). */
export const siteToolSizeKey = (mark: SiteMarkKind): 'pitSize' | 'downpipeSize' | 'pipeSize' | null =>
  mark === 'pit' ? 'pitSize' : mark === 'downpipe' ? 'downpipeSize' : mark === 'pipe' ? 'pipeSize' : null;

/** Marks placed with two clicks (a start, then an end). */
const twoClick = (mark: SiteMarkKind): boolean => mark === 'gradient' || mark === 'grid' || mark === 'pipe';

export const createSiteSlice: StoreSlice<SiteSlice> = (set, get, commit) => ({
  siteTool: null,

  startSiteTool: (mark) => {
    const prev = get().siteTool;
    set({ ...standDown(), siteTool: { ...SITE_TOOL_DEFAULTS, ...(prev ?? {}), mark, start: null, cursor: null } });
  },

  setSiteToolOptions: (patch) => {
    const tool = get().siteTool;
    if (!tool) return;
    if (patch.grade !== undefined && !(Number.isFinite(patch.grade) && patch.grade > 0)) return; // a pipe falls downstream
    const next = { ...tool, ...patch };
    // A different mark starts over.
    if (patch.mark && patch.mark !== tool.mark) next.start = null;
    set({ siteTool: next });
  },

  setSiteToolCursor: (point) => {
    const tool = get().siteTool;
    if (tool) set({ siteTool: { ...tool, cursor: point } });
  },

  clickSiteTool: (point) => {
    const tool = get().siteTool;
    if (!tool) return null;
    const p: [number, number] = [point[0], point[1]];
    if (twoClick(tool.mark) && !tool.start) {
      set({ siteTool: { ...tool, start: p, cursor: p } });
      return null;
    }
    const pts: [number, number][] = twoClick(tool.mark) ? [tool.start!, p] : [p];
    if (pts.length === 2 && Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) < 1) return null;
    const sizeKey = siteToolSizeKey(tool.mark);
    const mark: Omit<SiteMarkAnno, 'id' | 'kind'> = {
      mark: tool.mark,
      points: pts,
      ...(sizeKey ? { size: tool[sizeKey] } : {}),
      ...(tool.mark === 'pipe' ? { grade: tool.grade } : {}),
      ...(tool.mark === 'grid' ? { label: nextGridLabel(get().model, tool.gridFamily) } : {}),
    };
    const id = get().addSiteMark(mark);
    // A pipe chains from its end; a gradient or grid line starts over.
    set({ siteTool: { ...tool, start: tool.mark === 'pipe' && id ? p : null, cursor: p } });
    return id || null;
  },

  cancelSiteTool: (step) => {
    const tool = get().siteTool;
    if (step && tool?.start) set({ siteTool: { ...tool, start: null } });
    else set({ siteTool: null });
  },

  addSiteMark: (spec) => {
    const id = makeId('site') as Id;
    const levelId = siteMarkLevel(spec.mark, get().activeLevelId);
    const layer = newElementLayer(get());
    const reno = withReno(get().workingRenovationStatus ?? 'existing');
    commit((m) => {
      m.annotations[id] = {
        id,
        kind: 'siteMark',
        ...spec,
        points: spec.points.map((q) => [q[0], q[1]]),
        ...(levelId ? { levelId } : {}),
        ...layer,
        ...reno,
      };
      return m;
    }, `siteMark.add.${spec.mark}`);
    return id;
  },

  insertSiteDemo: () => {
    const m = emptyModel();
    insertSiteDemo(m);
    get().loadJson(serializeModel(m));
    // Trees and shrubs from the landscape catalog: two to retain, one to remove, new planting.
    const trees: [string, [number, number]][] = [
      ['landscape-tree-retain-8m', [-5000, -2000]],
      ['landscape-tree-retain-12m', [3000, 20000]],
      ['landscape-tree-remove-8m', [8000, 16500]],
      ['landscape-tree-proposed-5m', [20000, 12500]],
      ['landscape-tree-proposed-3m', [20000, 17500]],
      ['landscape-shrub-2m', [-2000, 13000]],
      ['landscape-shrub-1m', [0, 13000]],
    ];
    for (const [id, at] of trees) get().placeCatalogObject(id, at);
    // A section through grid lines B and 2, and a site plan with its levels on.
    get().startSectionLine();
    get().placeSectionPoint([-4000, 3000]);
    get().placeSectionPoint([16000, 3000]);
    get().cancelSectionLine();
    // Looking north, so grid lines A, B, C read left to right.
    for (const line of Object.values(get().model.sectionLines)) if (line.side !== 1) get().flipSectionLineSide(line.id);
    const viewId = get().addView('plan', 'Site Plan', { levelId: get().activeLevelId ?? undefined, scale: 200 });
    get().setViewSiteLevels(viewId, true);
    get().setActiveView(viewId);
    set({ ...clearedSelection() });
  },

  updateSiteMark: (id, patch) => {
    const a = get().model.annotations[id];
    if (!a || a.kind !== 'siteMark') return;
    const g = patch.grade;
    if (g !== undefined && g !== null && !(Number.isFinite(g) && g > 0)) return; // a pipe falls downstream
    commit((m) => {
      const x = m.annotations[id];
      if (!x || x.kind !== 'siteMark') return m;
      for (const [k, v] of Object.entries(patch) as [keyof SiteMarkAnno, unknown][]) {
        if (k === 'id' || k === 'kind' || k === 'mark' || k === 'points') continue;
        if (v === null || v === undefined || v === '') delete (x as unknown as Record<string, unknown>)[k];
        else (x as unknown as Record<string, unknown>)[k] = v;
      }
      return m;
    }, 'siteMark.update');
  },
});
