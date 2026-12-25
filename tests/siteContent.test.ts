// @vitest-environment jsdom
/**
 * Site plan content (v104, gap G38): site marks (gradient arrows, stormwater
 * pits, downpipes, pipes, grid lines), fences and retaining walls, the plan's
 * Site levels switch, grid lines in sections, the landscape catalog, and
 * print parity in both sheet emitters.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  annotationPrintSet,
  createWall,
  deserializeModel,
  emptyModel,
  siteGradientLabel,
  gradientReading,
  insertSiteDemo,
  makeId,
  nextGridLabel,
  pickCandidatesAt,
  pipeFall,
  pipeLabel,
  retainingLevels,
  retainingFromTerrain,
  sectionAnnotationPrintSet,
  sectionGridCrossings,
  serializeModel,
  sheetToSvg,
  sheetsToPdf,
  siteMarkPrint,
  siteWallLabel,
  transformSelection,
  SCHEMA_VERSION,
  GRID_INK,
  STORMWATER_INK,
  SITE_LEVEL_INK,
  type AnnoPrintSet,
  type Id,
  type SceneModel,
  type SiteMarkAnno,
} from '@core/index';
import '@state/slices/objectCatalog';
import { objectCatalogDefinitions, evaluateObjectType } from '@state/slices/objectCatalog';

const empty = (): AnnoPrintSet => ({ lines: [], texts: [], fills: [] });

/** A terrain over [-10 m, 10 m]^2 rising 1 in 10 to the east: Z = x / 10 + 1000. */
const slopedSite = (m: SceneModel): Id => {
  const id = makeId('terrain');
  const z = (x: number) => x / 10 + 1000;
  m.terrains[id] = {
    id,
    name: 'Site',
    boundary: [[-10000, -10000, z(-10000)], [10000, -10000, z(10000)], [10000, 10000, z(10000)], [-10000, 10000, z(-10000)]],
    points: {},
    contours: {},
    regions: {},
  };
  return id;
};

const addMark = (m: SceneModel, spec: Omit<SiteMarkAnno, 'id' | 'kind'>): SiteMarkAnno => {
  const id = makeId('site');
  const a: SiteMarkAnno = { id, kind: 'siteMark', ...spec };
  m.annotations[id] = a;
  return a;
};

/** A plan view at 1:100 on level-0 and an A1 sheet showing it. */
const withSheet = (m: SceneModel, viewId?: Id): { sheetId: Id; viewId: Id } => {
  const vid = viewId ?? makeId('view');
  if (!viewId) m.views[vid] = { id: vid, name: 'Plan', kind: 'plan', levelId: 'level-0', scale: 100 };
  const sheetId = makeId('sheet');
  m.sheets[sheetId] = {
    id: sheetId,
    name: 'A-101',
    size: 'A1',
    viewports: { vp1: { id: 'vp1', viewId: vid, sheetRect: { x: 20, y: 60, w: 700, h: 500 } } },
    titleBlock: { project: 'Test', drawingNo: 'A-101' },
  };
  return { sheetId, viewId: vid };
};

const pdfOf = (m: SceneModel, sheetId: Id): string => new TextDecoder('latin1').decode(sheetsToPdf(m, [sheetId]));

describe('driveway gradient', () => {
  it('reads both ends from the terrain and points downhill', () => {
    const m = emptyModel();
    slopedSite(m);
    // Uphill from west to east: 4000 mm along rises 400 mm, 10 %.
    const a = addMark(m, { mark: 'gradient', points: [[-2000, 0], [2000, 0]] });
    const r = gradientReading(m, a)!;
    expect(r.start).toBeCloseTo(800);
    expect(r.end).toBeCloseTo(1200);
    expect(r.percent).toBeCloseTo(10);
    expect(r.fallsToEnd).toBe(false);
    expect(siteGradientLabel(r)).toBe('10.0% (1:10)');
    const out = empty();
    siteMarkPrint(m, a, 100, out);
    // The arrowhead tip is at the low (west) end.
    expect(out.fills[0].ring[0]).toEqual([-2000, 0]);
    expect(out.texts.map((t) => t.text)).toEqual(expect.arrayContaining(['10.0% (1:10)', 'RL 0.800', 'RL 1.200']));
  });

  it('takes typed RLs over the terrain, and says so when an end has no ground', () => {
    const m = emptyModel();
    const a = addMark(m, { mark: 'gradient', points: [[0, 0], [8000, 0]], levels: [1000, null] });
    expect(gradientReading(m, a)).toBeNull();
    a.levels = [2000, 1000];
    const r = gradientReading(m, a)!;
    expect(r.percent).toBeCloseTo(12.5);
    expect(siteGradientLabel(r)).toBe('12.5% (1:8)');
    const out = empty();
    siteMarkPrint(m, { ...a, levels: undefined }, 100, out);
    expect(out.texts.map((t) => t.text)).toContain('No ground');
  });
});

describe('stormwater and grid marks (core primitives)', () => {
  it('a pit draws its square, both diagonals and its label in stormwater ink', () => {
    const m = emptyModel();
    const a = addMark(m, { mark: 'pit', points: [[0, 0]], size: 600, label: 'SWP1' });
    const out = empty();
    siteMarkPrint(m, a, 100, out);
    expect(out.lines).toHaveLength(6);
    expect(out.lines.every((l) => l.color === STORMWATER_INK)).toBe(true);
    expect(out.lines[0].a).toEqual([-300, -300]);
    expect(out.texts[0].text).toBe('SWP1');
  });

  it('a downpipe draws a circle with a filled core, labelled DP by default', () => {
    const m = emptyModel();
    const a = addMark(m, { mark: 'downpipe', points: [[0, 0]] });
    const out = empty();
    siteMarkPrint(m, a, 100, out);
    expect(out.lines.length).toBe(16);
    expect(out.fills).toHaveLength(1);
    expect(out.texts[0].text).toBe('DP');
  });

  it('a pipe draws dashes, a flow arrow and its size and grade; its fall follows the grade', () => {
    const m = emptyModel();
    const a = addMark(m, { mark: 'pipe', points: [[0, 0], [10000, 0]], size: 150, grade: 2 });
    const out = empty();
    siteMarkPrint(m, a, 100, out);
    expect(out.lines.length).toBeGreaterThan(10);
    const covered = out.lines.reduce((s, l) => s + Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]), 0);
    expect(covered).toBeLessThan(10000);
    expect(out.fills).toHaveLength(1);
    expect(out.texts[0].text).toBe('DN150 SW @ 2.0%');
    expect(pipeLabel({ ...a, size: undefined, grade: undefined })).toBe('DN100 SW @ 1.0%');
    expect(pipeFall(a)).toBeCloseTo(200);
  });

  it('a grid line draws a bubble with its label at both ends', () => {
    const m = emptyModel();
    const a = addMark(m, { mark: 'grid', points: [[0, 0], [0, 10000]], label: 'B' });
    const out = empty();
    siteMarkPrint(m, a, 100, out);
    expect(out.texts.map((t) => t.text)).toEqual(['B', 'B']);
    expect(out.lines.every((l) => l.color === GRID_INK)).toBe(true);
    // Bubbles sit beyond each end (400 mm radius at 1:100).
    expect(out.texts[0].at[1]).toBeLessThan(-300);
    expect(out.texts[1].at[1]).toBeGreaterThan(10000);
  });

  it('grid labels run A, B, C (skipping I and O) and 1, 2, 3', () => {
    const m = emptyModel();
    expect(nextGridLabel(m, 'letter')).toBe('A');
    expect(nextGridLabel(m, 'number')).toBe('1');
    for (const l of 'ABCDEFGH') addMark(m, { mark: 'grid', points: [[0, 0], [1, 1]], label: l });
    addMark(m, { mark: 'grid', points: [[0, 0], [1, 1]], label: '2' });
    expect(nextGridLabel(m, 'letter')).toBe('J');
    expect(nextGridLabel(m, 'number')).toBe('3');
  });
});

describe('site walls', () => {
  it('a fence labels its height; a retaining wall its top RL and the low side ground', () => {
    const m = emptyModel();
    slopedSite(m);
    const f = createWall(m, [[0, -2000], [0, 2000]], 'Fence', { thickness: 50 });
    m.walls[f].siteKind = 'fence';
    m.walls[f].height = 1800;
    expect(siteWallLabel(m, m.walls[f])).toBe('FENCE 1800 H');
    const r = createWall(m, [[0, -2000], [0, 2000]], 'RW', { thickness: 200 });
    const w = m.walls[r];
    w.siteKind = 'retaining';
    w.baseOffset = 900;
    w.height = 400;
    const lv = retainingLevels(m, w);
    expect(lv.top).toBe(1300);
    // Ground 500 mm west of the line: 1000 - 50.
    expect(lv.bottom).toBeCloseTo(950);
    expect(siteWallLabel(m, w)).toBe('RETAINING WALL  TW RL 1.300  BW RL 0.950');
    expect(siteWallLabel(m, m.walls[createWall(m, [[0, 0], [1, 0]], 'W', {})])).toBeNull();
  });

  it('fits a retaining wall between the ground on each side', () => {
    const m = emptyModel();
    slopedSite(m);
    const r = createWall(m, [[0, -2000], [0, 2000]], 'RW', { thickness: 200 });
    const fit = retainingFromTerrain(m, m.walls[r])!;
    expect(fit.base).toBeCloseTo(950);
    expect(fit.height).toBeCloseTo(100);
    // Off the terrain: no fit.
    const off = createWall(m, [[50000, 0], [52000, 0]], 'RW2', { thickness: 200 });
    expect(retainingFromTerrain(m, m.walls[off])).toBeNull();
  });
});

describe('plan print set and both emitters', () => {
  const model = () => {
    const m = emptyModel();
    const tid = slopedSite(m);
    const c = makeId('contour');
    m.terrains[tid].contours[c] = { id: c, points: [[0, -5000, 1000], [0, 5000, 1000]] };
    const sp = makeId('spot');
    m.terrains[tid].points[sp] = { id: sp, position: [3000, 3000, 1300] };
    addMark(m, { mark: 'pit', points: [[0, 0]], label: 'SWP1' });
    addMark(m, { mark: 'pipe', points: [[0, 0], [4000, 0]], size: 100, grade: 1 });
    addMark(m, { mark: 'grid', points: [[-3000, -4000], [-3000, 4000]], label: 'A' });
    const f = createWall(m, [[5000, -3000], [5000, 3000]], 'Fence', { thickness: 50 });
    m.walls[f].siteKind = 'fence';
    m.walls[f].height = 1800;
    const { sheetId, viewId } = withSheet(m);
    return { m, sheetId, viewId };
  };

  it('a plan prints site marks and wall labels; contours and spot levels only with Site levels on', () => {
    const { m, viewId } = model();
    const off = annotationPrintSet(m, m.views[viewId], 'level-0');
    const texts = off.texts.map((t) => t.text);
    expect(texts).toEqual(expect.arrayContaining(['SWP1', 'DN100 SW @ 1.0%', 'A', 'FENCE 1800 H']));
    expect(off.lines.some((l) => l.color === SITE_LEVEL_INK)).toBe(false);
    m.views[viewId].siteLevels = true;
    const on = annotationPrintSet(m, m.views[viewId], 'level-0');
    expect(on.lines.some((l) => l.color === SITE_LEVEL_INK)).toBe(true);
    expect(on.texts.map((t) => t.text)).toEqual(expect.arrayContaining(['1.00', 'RL 1.300']));
  });

  it('a site mark on a hidden layer, or on another storey, prints nothing', () => {
    const { m, viewId } = model();
    const layerId = 'layer-site';
    m.layers[layerId] = { id: layerId, name: 'Stormwater' };
    for (const a of Object.values(m.annotations)) if (a.kind === 'siteMark' && a.mark === 'pit') a.layerId = layerId;
    m.views[viewId].hiddenLayers = [layerId];
    expect(annotationPrintSet(m, m.views[viewId], 'level-0').texts.map((t) => t.text)).not.toContain('SWP1');
    m.views[viewId].hiddenLayers = [];
    for (const a of Object.values(m.annotations)) if (a.kind === 'siteMark' && a.mark === 'pit') a.levelId = 'level-1';
    m.levels['level-1'] = { id: 'level-1', name: 'L1', elevation: 3000 };
    expect(annotationPrintSet(m, m.views[viewId], 'level-0').texts.map((t) => t.text)).not.toContain('SWP1');
  });

  it('the SVG and the PDF both print the marks, labels and site levels', () => {
    const { m, sheetId, viewId } = model();
    m.views[viewId].siteLevels = true;
    const svg = sheetToSvg(m, sheetId);
    for (const t of ['SWP1', 'DN100 SW @ 1.0%', 'FENCE 1800 H', 'RL 1.300']) expect(svg).toContain(`>${t}</text>`);
    expect(svg).toContain(`stroke="${STORMWATER_INK}"`);
    expect(svg).toContain(`stroke="${SITE_LEVEL_INK}"`);
    const pdf = pdfOf(m, sheetId);
    for (const t of ['SWP1', 'DN100 SW @ 1.0%', 'FENCE 1800 H', 'RL 1.300', 'A']) expect(pdf).toContain(`(${t}) Tj`);
  });
});

describe('grid lines in sections and elevations', () => {
  const model = () => {
    const m = emptyModel();
    addMark(m, { mark: 'grid', points: [[0, -5000], [0, 5000]], label: 'A' });
    addMark(m, { mark: 'grid', points: [[6000, -5000], [6000, 5000]], label: 'B' });
    // Parallel to the cut: never shown.
    addMark(m, { mark: 'grid', points: [[-5000, 2000], [10000, 2000]], label: '1' });
    // A wall the cut crosses, so the section has a drawing.
    createWall(m, [[2000, -2000], [2000, 4000]], 'W', { thickness: 200 });
    const lineId = makeId('secline');
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: 'Section A', kind: 'section', scale: 100, sectionLineId: lineId };
    m.sectionLines[lineId] = { id: lineId, name: 'Section A', a: [-3000, 1000], b: [10000, 1000], side: 1, viewId };
    return { m, viewId };
  };

  it('finds where each grid line crosses the cut, in drawing h', () => {
    const { m, viewId } = model();
    const xs = sectionGridCrossings(m, m.views[viewId]);
    expect(xs.map((x) => x.label)).toEqual(['A', 'B']);
    expect(xs[0].h).toBeCloseTo(3000);
    expect(xs[1].h).toBeCloseTo(9000);
  });

  it('the section print set, the SVG and the PDF carry the grid bubbles', () => {
    const { m, viewId } = model();
    const set = sectionAnnotationPrintSet(m, m.views[viewId]);
    expect(set.texts.map((t) => t.text)).toEqual(['A', 'B']);
    expect(set.lines.every((l) => l.color === GRID_INK)).toBe(true);
    const { sheetId } = withSheet(m, viewId);
    const svg = sheetToSvg(m, sheetId);
    expect(svg).toContain('>A</text>');
    expect(svg).toContain('>B</text>');
    const pdf = pdfOf(m, sheetId);
    expect(pdf).toContain('(A) Tj');
    expect(pdf).toContain('(B) Tj');
  });
});

describe('persistence (v104)', () => {
  it('round-trips marks, site walls and the Site levels switch, and drops bad records', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(120);
    const m = emptyModel();
    const good = addMark(m, { mark: 'gradient', points: [[0, 0], [1000, 0]], levels: [100, null] });
    const bad = addMark(m, { mark: 'pipe', points: [[0, 0]] });
    const odd = addMark(m, { mark: 'pit', points: [[0, 0]], size: -5, levels: ['x' as unknown as number, null] });
    (m.annotations as Record<string, unknown>).weird = { id: 'weird', kind: 'siteMark', mark: 'tree', points: [[0, 0]] };
    const w = createWall(m, [[0, 0], [1000, 0]], 'F', {});
    m.walls[w].siteKind = 'fence';
    const w2 = createWall(m, [[0, 0], [1000, 0]], 'X', {});
    (m.walls[w2] as { siteKind?: string }).siteKind = 'hedge';
    const v = makeId('view');
    m.views[v] = { id: v, name: 'P', kind: 'plan', levelId: 'level-0', scale: 100, siteLevels: true };
    const s = makeId('view');
    m.views[s] = { id: s, name: 'S', kind: '3d', scale: 100, siteLevels: true };
    const back = deserializeModel(serializeModel(m));
    expect(back.version).toBe(SCHEMA_VERSION);
    expect(back.annotations[good.id]).toMatchObject({ kind: 'siteMark', mark: 'gradient', levels: [100, null] });
    expect(back.annotations[bad.id]).toBeUndefined();
    expect(back.annotations.weird).toBeUndefined();
    expect(back.annotations[odd.id]).toMatchObject({ mark: 'pit' });
    expect((back.annotations[odd.id] as SiteMarkAnno).size).toBeUndefined();
    expect((back.annotations[odd.id] as SiteMarkAnno).levels).toBeUndefined();
    expect(back.walls[w].siteKind).toBe('fence');
    expect(back.walls[w2].siteKind).toBeUndefined();
    expect(back.views[v].siteLevels).toBe(true);
    expect(back.views[s].siteLevels).toBeUndefined();
  });
});

describe('picking and moving a site mark', () => {
  it('a pit is a siteMark pick candidate; a move carries every point', () => {
    const m = emptyModel();
    const pit = addMark(m, { mark: 'pit', points: [[1000, 1000]], levelId: 'level-0' });
    const pipe = addMark(m, { mark: 'pipe', points: [[0, 0], [4000, 0]], levelId: 'level-0' });
    const at = pickCandidatesAt(m, [1100, 1050], 50, null, null, 'level-0');
    expect(at.some((c) => c.candidate.kind === 'siteMark' && c.candidate.id === pit.id)).toBe(true);
    const onPipe = pickCandidatesAt(m, [2000, 20], 50, null, null, 'level-0');
    expect(onPipe.some((c) => c.candidate.kind === 'siteMark' && c.candidate.id === pipe.id)).toBe(true);
    // Not on another storey's plan.
    expect(pickCandidatesAt(m, [1100, 1050], 50, null, null, 'level-1').some((c) => c.candidate.kind === 'siteMark')).toBe(false);
    const moved = transformSelection(structuredClone(m), { ...emptyRefs(), annotationIds: [pipe.id] }, { kind: 'translate', dx: 100, dy: 200 });
    expect((moved.annotations[pipe.id] as SiteMarkAnno).points).toEqual([[100, 200], [4100, 200]]);
  });
});

const emptyRefs = () => ({
  edgeIds: [] as Id[],
  extrusionIds: [] as Id[],
  revolveIds: [] as Id[],
  wallIds: [] as Id[],
  terrainIds: [] as Id[],
  groupIds: [] as Id[],
  annotationIds: [] as Id[],
  filledRegionIds: [] as Id[],
});

describe('landscape catalog', () => {
  const defs = objectCatalogDefinitions().filter((d) => d.category === 'landscape');

  it('has trees to retain, to remove, proposed and shrubs, each building with a plan symbol', () => {
    expect(defs.length).toBe(11);
    for (const d of defs) {
      const e = evaluateObjectType(d);
      expect(e.planSymbol.items.length).toBeGreaterThan(0);
      expect(e.parts.length).toBeGreaterThan(0);
      expect(d.nominal.width).toBe(d.nominal.depth);
    }
  });

  it('draws each state by its convention', () => {
    const sym = (id: string) => evaluateObjectType(defs.find((d) => d.id === id)!).planSymbol.items;
    const retain = sym('landscape-tree-retain-8m');
    expect(retain[0]).toMatchObject({ kind: 'circle', radius: 4000, fill: '#e4efd8' });
    const remove = sym('landscape-tree-remove-8m');
    expect(remove[0]).toMatchObject({ kind: 'circle', radius: 4000, dashed: true });
    expect(remove.filter((i: { kind: string }) => i.kind === 'line')).toHaveLength(2);
    const proposed = sym('landscape-tree-proposed-5m');
    expect(proposed.filter((i: { kind: string }) => i.kind === 'arc')).toHaveLength(10);
    const shrub = sym('landscape-shrub-1m');
    expect(shrub.filter((i: { kind: string }) => i.kind === 'arc')).toHaveLength(7);
  });
});

describe('store: Site tool, fences, retaining walls, Site levels', () => {
  beforeEach(() => {
    useStore.getState().loadJson(serializeModel(emptyModel()));
  });
  const s = () => useStore.getState();
  const marks = () => Object.values(s().model.annotations).filter((a): a is SiteMarkAnno => a.kind === 'siteMark');

  it('places a pit per click, a grid line per two clicks with the next label, and chains pipes', () => {
    s().startSiteTool('pit');
    s().clickSiteTool([0, 0]);
    s().clickSiteTool([1000, 0]);
    expect(marks().filter((a) => a.mark === 'pit')).toHaveLength(2);
    expect(marks()[0]).toMatchObject({ size: 450, levelId: 'level-0' });

    s().startSiteTool('grid');
    expect(s().clickSiteTool([0, 0])).toBeNull();
    s().clickSiteTool([0, 5000]);
    s().clickSiteTool([3000, 0]);
    s().clickSiteTool([3000, 5000]);
    const grids = marks().filter((a) => a.mark === 'grid');
    expect(grids.map((g) => g.label)).toEqual(['A', 'B']);
    expect(grids[0].levelId).toBeUndefined();

    s().setSiteToolOptions({ mark: 'pipe', grade: 2 });
    s().clickSiteTool([0, 0]);
    s().clickSiteTool([2000, 0]);
    s().clickSiteTool([2000, 2000]);
    const pipes = marks().filter((a) => a.mark === 'pipe');
    expect(pipes).toHaveLength(2);
    expect(pipes[1].points[0]).toEqual([2000, 0]);
    expect(pipes[1].grade).toBe(2);
    s().cancelSiteTool(true);
    expect(s().siteTool?.start).toBeNull();
    s().cancelSiteTool(true);
    expect(s().siteTool).toBeNull();
  });

  it('a selected mark deletes with Delete', () => {
    const id = s().addSiteMark({ mark: 'downpipe', points: [[0, 0]] });
    s().selectAnnotation(id);
    s().deleteSelection();
    expect(s().model.annotations[id]).toBeUndefined();
  });

  it('edits a mark in one undo step and clears a field with null', () => {
    const id = s().addSiteMark({ mark: 'pit', points: [[0, 0]] });
    s().updateSiteMark(id, { label: 'SWP3', size: 600 });
    expect(s().model.annotations[id]).toMatchObject({ label: 'SWP3', size: 600 });
    s().updateSiteMark(id, { label: null });
    expect((s().model.annotations[id] as SiteMarkAnno).label).toBeUndefined();
    s().undo();
    expect((s().model.annotations[id] as SiteMarkAnno).label).toBe('SWP3');
  });

  it('draws a fence as a slim 1800 wall, and a retaining wall fitted to the terrain', () => {
    const m = emptyModel();
    slopedSite(m);
    s().loadJson(serializeModel(m));
    s().startDrawWall('fence');
    expect(s().draw?.siteKind).toBe('fence');
    s().addDrawPoint([0, -2000]);
    s().addDrawPoint([0, 2000]);
    s().closeDraw();
    const fence = Object.values(s().model.walls).find((w) => w.siteKind === 'fence')!;
    expect(fence).toMatchObject({ thickness: 50, height: 1800, name: expect.stringContaining('Fence') });

    s().startDrawWall('retaining');
    s().addDrawPoint([2000, -2000]);
    s().addDrawPoint([2000, 2000]);
    s().closeDraw();
    const rw = Object.values(s().model.walls).find((w) => w.siteKind === 'retaining')!;
    // Ground 300 + 200 = 500 mm either side of x = 2000: 1150 and 1250.
    expect(rw.baseOffset).toBe(1150);
    expect(rw.height).toBe(100);

    s().setWallSiteKind(rw.id, null);
    expect(s().model.walls[rw.id].siteKind).toBeUndefined();
    s().setWallSiteKind(rw.id, 'retaining');
    s().setWallBaseOffset(rw.id, 0);
    expect(s().fitRetainingWall(rw.id)).toBe(true);
    expect(s().model.walls[rw.id].baseOffset).toBe(1150);
  });

  it('switches a plan view\'s Site levels on and off', () => {
    const vid = s().addView('plan', 'Site', { levelId: 'level-0' });
    s().setViewSiteLevels(vid, true);
    expect(s().model.views[vid].siteLevels).toBe(true);
    s().setViewSiteLevels(vid, false);
    expect(s().model.views[vid].siteLevels).toBeUndefined();
  });

  it('the site demo builds its marks, walls, trees, a section and a Site Plan view', () => {
    s().insertSiteDemo();
    const st = s();
    expect(marks().filter((a) => a.mark === 'grid')).toHaveLength(6);
    expect(Object.values(st.model.walls).filter((w) => w.siteKind)).toHaveLength(2);
    expect(Object.values(st.model.groups).filter((g) => g.category === 'landscape')).toHaveLength(7);
    const plan = Object.values(st.model.views).find((v) => v.name === 'Site Plan')!;
    expect(plan.siteLevels).toBe(true);
    const section = Object.values(st.model.views).find((v) => v.kind === 'section')!;
    expect(sectionGridCrossings(st.model, section).map((x) => x.label)).toEqual(['A', 'B', 'C']);
  });
});

describe('core site demo', () => {
  it('lays out contours, spot levels, grids, marks, a fence and a retaining wall', () => {
    const m = emptyModel();
    const ids = insertSiteDemo(m);
    const t = m.terrains[ids.terrainId];
    expect(Object.keys(t.contours).length).toBeGreaterThanOrEqual(6);
    expect(Object.keys(t.points)).toHaveLength(3);
    expect(ids.gridIds).toHaveLength(6);
    // The driveway's typed RLs: 550 at the street, 1300 at the apron, over 11 m.
    const drive = gradientReading(m, m.annotations[ids.markIds[0]] as SiteMarkAnno)!;
    expect(drive.percent).toBeCloseTo((750 / 11000) * 100);
    // Across the fall, read from the terrain: 1 in 20.
    const apron = gradientReading(m, m.annotations[ids.markIds[1]] as SiteMarkAnno)!;
    expect(apron.percent).toBeCloseTo(5);
    expect(m.walls[ids.fenceId].siteKind).toBe('fence');
  });
});
