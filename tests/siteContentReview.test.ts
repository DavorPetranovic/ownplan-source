// @vitest-environment jsdom
/**
 * Review fixes for site plan content (v104, PR #99): marquee selection of
 * site marks honours the storey and hidden layers, deleting a storey keeps
 * its site marks, a typed retaining wall height is kept, landscape types
 * drop on their trunk, section grid lines honour the renovation filter, and
 * a pipe grade stays positive.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { beforeEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import {
  deserializeModel,
  emptyModel,
  entitiesInRect,
  makeId,
  sectionAnnotationPrintSet,
  sectionGridsPrint,
  serializeModel,
  siteMarkOnLevel,
  siteWallLabel,
  createWall,
  type AnnoPrintSet,
  type Id,
  type SceneModel,
  type SiteMarkAnno,
} from '@core/index';
import '@state/slices/objectCatalog';
import { objectCatalogDefinitions, evaluateObjectType } from '@state/slices/objectCatalog';

const s = () => useStore.getState();

const addMark = (m: SceneModel, spec: Omit<SiteMarkAnno, 'id' | 'kind'>): SiteMarkAnno => {
  const id = makeId('anno');
  const a: SiteMarkAnno = { id, kind: 'siteMark', ...spec };
  m.annotations[id] = a;
  return a;
};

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

describe('marquee selection of site marks', () => {
  const model = () => {
    const m = emptyModel();
    m.levels['level-1'] = { id: 'level-1', name: 'L1', elevation: 3000 };
    const pit = addMark(m, { mark: 'pit', points: [[500, 500]], levelId: 'level-0' });
    const grid = addMark(m, { mark: 'grid', points: [[1000, 0], [1000, 2000]], label: 'A' });
    return { m, pit, grid };
  };

  it('skips a mark on another storey; a grid line shows on every storey', () => {
    const { m, pit, grid } = model();
    const on0 = entitiesInRect(m, [0, 0], [2000, 2000], 'window', null, 'level-0');
    expect(on0.annotationIds).toEqual(expect.arrayContaining([pit.id, grid.id]));
    const on1 = entitiesInRect(m, [0, 0], [2000, 2000], 'window', null, 'level-1');
    expect(on1.annotationIds).not.toContain(pit.id);
    expect(on1.annotationIds).toContain(grid.id);
  });

  it('skips a mark on a hidden layer', () => {
    const { m, pit } = model();
    m.layers['layer-sw'] = { id: 'layer-sw', name: 'Stormwater' };
    pit.layerId = 'layer-sw';
    const sel = entitiesInRect(m, [0, 0], [2000, 2000], 'window', null, 'level-0', { 'layer-sw': true });
    expect(sel.annotationIds).not.toContain(pit.id);
  });
});

describe('store: storeys, retaining walls and grades', () => {
  beforeEach(() => {
    s().loadJson(serializeModel(emptyModel()));
  });

  it('deleting a storey moves its site marks to the fallback storey', () => {
    const lv = s().addLevel('L1', 3000);
    s().setActiveLevel(lv);
    const id = s().addSiteMark({ mark: 'pit', points: [[0, 0]] });
    expect((s().model.annotations[id] as SiteMarkAnno).levelId).toBe(lv);
    s().deleteLevel(lv);
    const a = s().model.annotations[id] as SiteMarkAnno;
    expect(a.levelId).toBe('level-0');
    expect(Object.keys(s().model.levels).filter((l) => siteMarkOnLevel(a, l))).toEqual(['level-0']);
  });

  it('the Levels window apply moves a removed storey\'s site marks too', () => {
    const lv = s().addLevel('L1', 3000);
    s().setActiveLevel(lv);
    const id = s().addSiteMark({ mark: 'downpipe', points: [[0, 0]] });
    s().applyLevels(Object.values(s().model.levels).filter((l) => l.id !== lv));
    expect((s().model.annotations[id] as SiteMarkAnno).levelId).toBe('level-0');
  });

  it('a typed retaining wall height is kept; the base still sits on the low side', () => {
    const m = emptyModel();
    slopedSite(m);
    s().loadJson(serializeModel(m));
    s().setToolDefaults('wall', { height: 1500 });
    s().startDrawWall('retaining');
    s().addDrawPoint([2000, -2000]);
    s().addDrawPoint([2000, 2000]);
    s().closeDraw();
    const rw = Object.values(s().model.walls).find((w) => w.siteKind === 'retaining')!;
    expect(rw.height).toBe(1500);
    expect(rw.baseOffset).toBe(1150);
  });

  it('a blank height still fits base and height to the terrain', () => {
    const m = emptyModel();
    slopedSite(m);
    s().loadJson(serializeModel(m));
    s().setToolDefaults('wall', { height: null });
    s().startDrawWall('retaining');
    s().addDrawPoint([2000, -2000]);
    s().addDrawPoint([2000, 2000]);
    s().closeDraw();
    const rw = Object.values(s().model.walls).find((w) => w.siteKind === 'retaining')!;
    expect(rw.height).toBe(100);
    expect(rw.baseOffset).toBe(1150);
  });

  it('a pipe grade of zero or less is refused by the tool, the mark and the loader', () => {
    s().startSiteTool('pipe');
    s().setSiteToolOptions({ grade: 2 });
    s().setSiteToolOptions({ grade: 0 });
    s().setSiteToolOptions({ grade: -1 });
    expect(s().siteTool?.grade).toBe(2);
    s().cancelSiteTool(true);
    s().cancelSiteTool(true);
    const id = s().addSiteMark({ mark: 'pipe', points: [[0, 0], [2000, 0]], grade: 1.5 });
    s().updateSiteMark(id, { grade: -1 });
    expect((s().model.annotations[id] as SiteMarkAnno).grade).toBe(1.5);
    const m = emptyModel();
    const bad = addMark(m, { mark: 'pipe', points: [[0, 0], [2000, 0]], grade: -1 });
    const back = deserializeModel(serializeModel(m));
    expect((back.annotations[bad.id] as SiteMarkAnno).grade).toBeUndefined();
  });
});

describe('landscape types drop on their trunk', () => {
  const landscape = objectCatalogDefinitions().filter((d) => d.category === 'landscape');

  it.each(landscape.map((d) => [d.id]))('%s is centred on the frame origin', (id) => {
    const def = landscape.find((d) => d.id === id)!;
    const ev = evaluateObjectType(def);
    const centre = (p: { x: [number, number]; y: [number, number] }) => [(p.x[0] + p.x[1]) / 2, (p.y[0] + p.y[1]) / 2];
    for (const p of ev.parts) expect(centre(p)).toEqual([0, 0]);
    const first = ev.planSymbol.items[0] as { kind: string; center?: [number, number] };
    expect(first.kind).toBe('circle');
    expect(first.center).toEqual([0, 0]);
  });

  it('a placed tree sits at the drop point', () => {
    s().loadJson(serializeModel(emptyModel()));
    const gid = s().placeCatalogObject('landscape-tree-retain-12m', [3000, 4000], 90)!;
    expect(s().model.groups[gid].transform.position).toEqual([3000, 4000]);
  });
});

describe('site RLs follow the project datum', () => {
  it('a retaining wall label adds the datum offset', () => {
    const m = emptyModel();
    slopedSite(m);
    const w = createWall(m, [[2000, -2000], [2000, 2000]], 'R', { thickness: 200 });
    m.walls[w].siteKind = 'retaining';
    const before = siteWallLabel(m, m.walls[w])!;
    m.docSettings.datumOffset = 10000;
    const after = siteWallLabel(m, m.walls[w])!;
    const rl = (s: string) => Number(/BW RL (-?[0-9.]+)/.exec(s)![1]);
    expect(rl(after) - rl(before)).toBeCloseTo(10);
  });
});

describe('section grid lines and the renovation filter', () => {
  it('the canvas helper and the print both drop a grid line the filter hides', () => {
    const m = emptyModel();
    addMark(m, { mark: 'grid', points: [[0, -5000], [0, 5000]], label: 'A' });
    const b = addMark(m, { mark: 'grid', points: [[6000, -5000], [6000, 5000]], label: 'B' });
    b.renovation = 'demolition';
    createWall(m, [[2000, -2000], [2000, 4000]], 'W', { thickness: 200 });
    const lineId = makeId('secline');
    const viewId = makeId('view');
    m.views[viewId] = { id: viewId, name: 'Section A', kind: 'section', scale: 100, sectionLineId: lineId };
    m.sectionLines[lineId] = { id: lineId, name: 'Section A', a: [-3000, 1000], b: [10000, 1000], side: 1, viewId };
    m.renovationFilters['f-no-demo'] = { id: 'f-no-demo', name: 'No demolition', perStatus: { existing: 'show', demolition: 'hide', proposed: 'show' } };
    m.views[viewId].renovationFilterId = 'f-no-demo';
    const screen: AnnoPrintSet = { lines: [], texts: [], fills: [] };
    sectionGridsPrint(m, m.views[viewId], screen);
    expect(screen.texts.map((t) => t.text)).toEqual(['A']);
    expect(sectionAnnotationPrintSet(m, m.views[viewId]).texts.map((t) => t.text)).toEqual(['A']);
  });
});
