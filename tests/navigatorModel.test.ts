/**
 * The Navigator's pure row model (S4, D17 B / UI-10..25): what each tab lists
 * and in which order, the open item and the tab dot, the Placed / Issued
 * chips, search with ancestors, the options blocks, the inheritance marks
 * (exception tone and branch lines), the 4 + depth * 14 + inset padding, and
 * the context menu.
 */
import { describe, expect, it } from 'vitest';
import { emptyModel, type ProjectItems, type SceneModel, type Sheet, type View } from '../src/core/index';
import {
  chipsActive,
  cycleChip,
  dotTabs,
  flattenNav,
  hiddenCount,
  lensNodes,
  lineX,
  menuFor,
  openKeysOf,
  projectNodes,
  sheetsNodes,
  viewsNodes,
  issuesNodes,
  type Chips,
  type FlatItem,
  type FlatRow,
  type FlattenCtx,
  type NavInput,
  type NavNode,
  type OpenState,
} from '../src/ui/navigator/navModel';

const NO_ITEMS: ProjectItems = { drawings2d: [], sheetTemplates: [], definitions: [], otherModels: [] };

/** Two storeys, a section, presets, folders Plans > Ground and Plans > Demo, two sheets. */
const fixture = (): SceneModel => {
  const m = emptyModel();
  m.levels = {
    gf: { id: 'gf', name: 'GROUND FLOOR', elevation: 10450 },
    ff: { id: 'ff', name: 'FIRST FLOOR', elevation: 13550 },
  };
  m.layers.A = { id: 'A', name: 'Layer A' } as SceneModel['layers'][string];
  m.layerPresets.lpDA = { id: 'lpDA', name: 'DA', states: { A: 'hidden' }, otherLayers: 'visible' };
  m.viewPresets.pDA = { id: 'pDA', name: 'DA plan', settings: { layerPresetId: 'lpDA' } };
  m.viewPresets.pDemo = { id: 'pDemo', name: 'Demolition', settings: { scale: 200 } };
  const plan = (id: string, name: string, extra: Partial<View> = {}): View => ({
    id,
    name,
    kind: 'plan',
    levelId: 'gf',
    scale: 100,
    ...extra,
  });
  m.views.vIn = plan('vIn', 'Ground plan', { settingsMode: 'inherit' });
  m.views.vManual = plan('vManual', 'Ground manual');
  m.views.vDeep = plan('vDeep', 'Ground deep', { settingsMode: 'inherit' });
  m.views.vDemo = plan('vDemo', 'Demo plan', { settingsMode: 'inherit' });
  m.views.vLoose = plan('vLoose', 'Loose plan', { levelId: 'ff' });
  m.views.v3d = { id: 'v3d', name: 'Axo', kind: '3d', scale: 100 };
  m.views.vSec = { id: 'vSec', name: 'S-01', kind: 'section', scale: 50, sectionLineId: 'sl1' };
  m.sectionLines.sl1 = { id: 'sl1', name: 'S-01', a: [0, 0], b: [1000, 0], side: 1, viewId: 'vSec' };
  m.viewFolders.plans = { id: 'plans', name: 'Plans', order: 0, items: ['vIn', 'vManual'], viewPresetId: 'pDA' };
  m.viewFolders.ground = { id: 'ground', name: 'Ground', order: 0, parentId: 'plans', items: ['vDeep'] };
  m.viewFolders.demo = { id: 'demo', name: 'Demo', order: 1, parentId: 'plans', items: ['vDemo'], viewPresetId: 'pDemo' };
  const sheet = (id: string, name: string, number: string, viewports: Sheet['viewports'] = {}): Sheet => ({
    id,
    name,
    size: 'A1',
    number,
    viewports,
  });
  m.sheets.s1 = sheet('s1', 'Site plan', 'DA-01', {
    vp2: { id: 'vp2', viewId: 'vSec', sheetRect: { x: 0, y: 0, w: 10, h: 10 }, number: '10' },
    vp1: { id: 'vp1', viewId: 'vIn', sheetRect: { x: 0, y: 0, w: 10, h: 10 }, number: '2' },
  });
  m.sheets.s2 = sheet('s2', 'Elevations', 'DA-02');
  m.sheetOrder = ['s2', 's1'];
  return m;
};

const inputOf = (m: SceneModel, over: Partial<NavInput> = {}): NavInput => ({
  host: m,
  items: NO_ITEMS,
  itemModel: () => null,
  templateSizes: {},
  issuedSheetIds: new Set(),
  issues: [],
  ...over,
});

const ctxOf = (over: Partial<FlattenCtx> = {}): FlattenCtx => ({
  isOpen: (_k, def) => def,
  filterClosed: new Set(),
  openKeys: new Set(),
  optionsOpen: new Set(),
  query: '',
  chips: null,
  marks: 'both',
  ...over,
});

const rows = (items: FlatItem[]): FlatRow[] => items.filter((it): it is FlatRow => it.type === 'row');
const keys = (items: FlatItem[]): string[] => rows(items).map((r) => r.node.key);
const row = (items: FlatItem[], key: string): FlatRow => {
  const r = rows(items).find((x) => x.node.key === key);
  if (!r) throw new Error(`no row ${key}`);
  return r;
};
const find = (nodes: NavNode[], key: string): NavNode | undefined => {
  for (const n of nodes) {
    if (n.key === key) return n;
    const c = n.children && find(n.children, key);
    if (c) return c;
  }
  return undefined;
};

describe('Project tab rows', () => {
  it('lists storeys top first with their RL, sections, one 3D row, then collapsed Contents and Presets', () => {
    const m = fixture();
    m.groups.g1 = { id: 'g1', name: 'Kitchen' } as SceneModel['groups'][string];
    const nodes = projectNodes(inputOf(m));
    expect(nodes.map((n) => [n.key, n.defaultOpen])).toEqual([
      ['p:src', true],
      ['p:contents', false],
      ['p:presets', false],
    ]);
    const storeys = find(nodes, 'pk:storeys')!;
    expect(storeys.children!.map((c) => [c.label, c.datum])).toEqual([
      ['FIRST FLOOR', 'RL 13.550'],
      ['GROUND FLOOR', 'RL 10.450'],
    ]);
    expect(find(nodes, 'section:sl1')?.action).toBe('open');
    expect(find(nodes, '3d')).toMatchObject({ label: '3D', action: 'open' });
    // Model rows select on one click and carry the ▸ chip (OQ-19 A).
    expect(find(nodes, 'group:g1')).toMatchObject({ action: 'select', enter: true });
    expect(find(nodes, 'vpreset:pDA')?.label).toBe('DA plan');
    expect(find(nodes, 'lpreset:lpDA')?.label).toBe('DA');
  });

  it('lists 2D drawings and definitions under Objects; a drawing view lists in the Views tab', () => {
    const m = fixture();
    const ref = emptyModel();
    ref.views.b = { id: 'b', name: 'Boundaries', kind: 'plan', scale: 100 };
    const nodes = projectNodes(
      inputOf(m, {
        items: {
          ...NO_ITEMS,
          drawings2d: [{ id: 'space_reference', kind: 'drawing-2d', name: 'Reference' }],
          definitions: [{ id: 'rev', kind: 'definition', name: 'Revolve 1', editor: 'revolve' }],
        },
        itemModel: (id) => (id === 'space_reference' ? ref : null),
      }),
    );
    const dwg = find(nodes, 'drawing:space_reference')!;
    expect(dwg.action).toBe('open');
    expect(dwg.children ?? []).toEqual([]);
    expect(find(nodes, 'def:rev')).toMatchObject({ action: 'select', enter: true });
  });

  it('pads rows 4 + depth * 14 + 14 under a heading', () => {
    const items = flattenNav(projectNodes(inputOf(fixture())), ctxOf());
    expect(row(items, 'p:src').pad).toBe(4);
    expect(row(items, 'pk:storeys')).toMatchObject({ depth: 0, inset: 14, pad: 18 });
    expect(row(items, 'storey:ff')).toMatchObject({ depth: 1, pad: 32 });
    // Collapsed by default: Contents shows no children.
    expect(keys(items)).not.toContain('pk:vpresets');
  });
});

describe('Views tab rows', () => {
  it('lists folders (subfolders first) and puts loose views under kind headings', () => {
    const nodes = viewsNodes(inputOf(fixture()));
    expect(nodes.map((n) => n.key)).toEqual(['folder:plans', 'vk:plans', 'vk:sections', 'vk:3d', 'vk:vpresets']);
    // The view presets close the list, by name, each with the dialog button.
    expect(find(nodes, 'vk:vpresets')!.children!.map((c) => c.key)).toEqual(['vpreset:pDA', 'vpreset:pDemo']);
    expect(find(nodes, 'vpreset:pDA')).toMatchObject({ action: 'select', options: 'preset' });
    expect(find(nodes, 'folder:plans')!.children!.map((c) => c.key)).toEqual([
      'folder:ground',
      'folder:demo',
      'view:vIn',
      'view:vManual',
    ]);
    expect(find(nodes, 'vk:plans')!.children!.map((c) => c.key)).toEqual(['view:vLoose']);
    // A view's datum is its resolved scale (a preset's scale when it sets one).
    expect(find(nodes, 'view:vDemo')?.datum).toBe('1:200');
    expect(find(nodes, 'view:vIn')?.datum).toBe('1:100');
    expect(find(nodes, 'view:v3d')?.datum).toBeUndefined();
  });

  it('sorts a folder by name when asked', () => {
    const m = fixture();
    m.viewFolders.plans.items = ['vManual', 'vIn'];
    expect(find(viewsNodes(inputOf(m)), 'folder:plans')!.children!.slice(2).map((c) => c.label)).toEqual([
      'Ground manual',
      'Ground plan',
    ]);
    m.viewFolders.plans.sort = 'name';
    expect(find(viewsNodes(inputOf(m)), 'folder:plans')!.children!.slice(2).map((c) => c.label)).toEqual([
      'Ground manual',
      'Ground plan',
    ].sort());
  });

  it('marks exceptions and branch relations (UI-2 A)', () => {
    const nodes = viewsNodes(inputOf(fixture()));
    // A manual view in a folder with a preset is an exception; inheriting views are not.
    expect(find(nodes, 'view:vManual')?.exception).toBe(true);
    expect(find(nodes, 'view:vIn')?.exception).toBe(false);
    expect(find(nodes, 'view:vLoose')?.exception).toBe(false);
    // Plans carries a preset: it starts a line; Ground inherits it and branches off;
    // Demo has its own preset: a new branch, not a branch of Plans.
    expect(find(nodes, 'folder:plans')).toMatchObject({ line: true });
    expect(find(nodes, 'folder:ground')).toMatchObject({ line: true, branchOf: 'folder:plans' });
    expect(find(nodes, 'folder:demo')?.branchOf).toBeUndefined();
    expect(find(nodes, 'view:vIn')?.branchOf).toBe('folder:plans');
    expect(find(nodes, 'view:vManual')?.branchOf).toBeUndefined();
    expect(find(nodes, 'view:vDeep')?.branchOf).toBe('folder:ground');
  });

  it('draws branch lines only when the marks setting includes them', () => {
    const nodes = viewsNodes(inputOf(fixture()));
    const both = flattenNav(nodes, ctxOf({ marks: 'both' }));
    const plans = row(both, 'folder:plans');
    expect(plans.marks).toEqual([{ cls: 'lns', x: lineX(0, 0) }]);
    // Ground branches off Plans' line with an elbow into its icon and the line runs on.
    const ground = row(both, 'folder:ground');
    expect(ground.marks).toContainEqual({ cls: 'lne', x: 31, w: 21 + 14 - 31 });
    expect(ground.marks).toContainEqual({ cls: 'lnv', x: 31 });
    // Ground starts its own line under its icon.
    expect(ground.marks).toContainEqual({ cls: 'lns', x: lineX(1, 0) });
    // The last inheriting row ends the line: an elbow, no continuation.
    const last = row(both, 'view:vIn');
    expect(last.marks.filter((mk) => mk.x === 31)).toEqual([{ cls: 'lne', x: 31, w: 21 + 14 - 31 }]);
    // The manual exception after it is passed by (nothing beyond the last branch).
    expect(row(both, 'view:vManual').marks).toEqual([]);
    for (const off of ['off', 'tone'] as const) {
      expect(rows(flattenNav(nodes, ctxOf({ marks: off }))).every((r) => r.marks.length === 0)).toBe(true);
    }
  });

  it('puts the options block right under its row, and lines pass through it', () => {
    const nodes = viewsNodes(inputOf(fixture()));
    const items = flattenNav(nodes, ctxOf({ optionsOpen: new Set(['folder:ground', 'view:vManual']) }));
    const at = items.findIndex((it) => it.type === 'row' && it.node.key === 'folder:ground');
    expect(items[at + 1]).toMatchObject({ type: 'options', depth: 2 });
    expect((items[at + 1] as { marks: unknown[] }).marks).toContainEqual({ cls: 'lnv', x: 31 });
    const v = items.findIndex((it) => it.type === 'row' && it.node.key === 'view:vManual');
    expect(items[v + 1]).toMatchObject({ type: 'options', node: { key: 'view:vManual' } });
  });
});

describe('Sheets and Issues tab rows', () => {
  it('lists sheets in book order with numbers, drawings by number, and templates collapsed', () => {
    const m = fixture();
    const nodes = sheetsNodes(
      inputOf(m, {
        items: { ...NO_ITEMS, sheetTemplates: [{ id: 'tplA', kind: 'sheet-template', name: 'A1 Template' }] },
        templateSizes: { tplA: 'A1' },
      }),
    );
    expect(nodes.map((n) => n.key)).toEqual(['sk:templates', 'sheet:s2', 'sheet:s1']);
    expect(nodes[0]).toMatchObject({ defaultOpen: false });
    expect(nodes[0].children![0]).toMatchObject({ label: 'A1 Template', datum: 'A1' });
    const s1 = find(nodes, 'sheet:s1')!;
    expect(s1).toMatchObject({ no: 'DA-01', placed: true });
    expect(find(nodes, 'sheet:s2')!.placed).toBe(false);
    expect(s1.children!.map((c) => [c.no, c.label, c.datum])).toEqual([
      ['2', 'Ground plan', '1:100'],
      ['10', 'S-01', '1:50'],
    ]);
  });

  it('nests sheets under their sheet group', () => {
    const m = fixture();
    m.sheetGroups.da = { id: 'da', name: 'DA set', order: 0, numberPrefix: 'DA-' };
    m.sheets.s1.groupId = 'da';
    const nodes = sheetsNodes(inputOf(m));
    expect(nodes.map((n) => n.key)).toEqual(['sgroup:da', 'sheet:s2']);
    // Spec 4, Sheet group row: label "prefix and name", no datum.
    expect(nodes[0]).toMatchObject({ no: 'DA-', label: 'DA set', action: 'toggle' });
    expect(nodes[0].datum).toBeUndefined();
    expect(nodes[0].children!.map((c) => c.key)).toEqual(['sheet:s1']);
  });

  it('shows the empty lines of an Issues tab with nothing in it', () => {
    const items = flattenNav(issuesNodes(inputOf(fixture())), ctxOf());
    expect(items.filter((it) => it.type === 'empty').map((it) => (it as { text: string }).text)).toEqual([
      'No issue sets yet',
      'Nothing issued yet',
    ]);
  });
});

describe('filters and search', () => {
  it('chips cycle all, yes, no', () => {
    expect(cycleChip(0)).toBe(1);
    expect(cycleChip(1)).toBe(2);
    expect(cycleChip(2)).toBe(0);
    expect(chipsActive({ placed: 0, issued: 0 })).toBe(false);
    expect(chipsActive({ placed: 2, issued: 0 })).toBe(true);
  });

  it('Placed keeps placed views and their ancestors; the open item stays, muted; hidden ones are counted', () => {
    const nodes = viewsNodes(inputOf(fixture()));
    const placed: Chips = { placed: 1, issued: 0 };
    const open = new Set(['view:vLoose']);
    const items = flattenNav(nodes, ctxOf({ chips: placed, openKeys: open }));
    // The chips judge views only: the view presets stay listed, like a sheet template under Sheets.
    expect(keys(items)).toEqual([
      'folder:plans',
      'view:vIn',
      'vk:plans',
      'view:vLoose',
      'vk:sections',
      'view:vSec',
      'vk:vpresets',
      'vpreset:pDA',
      'vpreset:pDemo',
    ]);
    expect(row(items, 'view:vLoose')).toMatchObject({ on: true, outside: true });
    expect(row(items, 'view:vIn')).toMatchObject({ outside: false, forced: false });
    // Folders opened by the filter fold for this filter only.
    expect(row(items, 'folder:plans').forced).toBe(true);
    // vManual, vDeep, vDemo, v3d are hidden; vLoose is open, so not counted.
    expect(hiddenCount(nodes, placed, open)).toBe(4);
    expect(hiddenCount(nodes, { placed: 0, issued: 0 }, open)).toBe(0);
  });

  it('a sheet counts as placed with one drawing or more (UI-6 A); Issued reads the ledger', () => {
    const m = fixture();
    const nodes = sheetsNodes(inputOf(m, { issuedSheetIds: new Set(['s2']) }));
    expect(keys(flattenNav(nodes, ctxOf({ chips: { placed: 2, issued: 0 } })))).toEqual(['sheet:s2']);
    expect(keys(flattenNav(nodes, ctxOf({ chips: { placed: 0, issued: 1 } })))).toEqual(['sheet:s2']);
    expect(keys(flattenNav(nodes, ctxOf({ chips: { placed: 0, issued: 2 } })))).toEqual(['sheet:s1']);
  });

  it('search matches name and number, keeps ancestors, and a matching folder keeps its contents', () => {
    const m = fixture();
    const views = viewsNodes(inputOf(m));
    expect(keys(flattenNav(views, ctxOf({ query: 'deep' })))).toEqual(['folder:plans', 'folder:ground', 'view:vDeep']);
    // A folder name match keeps everything under it.
    // ... and the Demolition view preset matches too.
    expect(keys(flattenNav(views, ctxOf({ query: 'demo' })))).toEqual([
      'folder:plans',
      'folder:demo',
      'view:vDemo',
      'vk:vpresets',
      'vpreset:pDemo',
    ]);
    // A view also matches its source's name (GROUND FLOOR), so every ground plan shows.
    expect(keys(flattenNav(views, ctxOf({ query: 'ground' })))).toEqual([
      'folder:plans',
      'folder:ground',
      'view:vDeep',
      'folder:demo',
      'view:vDemo',
      'view:vIn',
      'view:vManual',
    ]);
    // Sheet numbers are searched too; a drawing match keeps its sheet.
    const sheets = sheetsNodes(inputOf(m));
    expect(keys(flattenNav(sheets, ctxOf({ query: 'da-02' })))).toEqual(['sheet:s2']);
    expect(keys(flattenNav(sheets, ctxOf({ query: 's-01' })))).toEqual(['sheet:s1', 'dw:s1:vp2']);
    // Folding a row under the filter hides its matches until the filter changes.
    expect(keys(flattenNav(views, ctxOf({ query: 'deep', filterClosed: new Set(['folder:ground']) })))).toEqual([
      'folder:plans',
      'folder:ground',
    ]);
    expect(flattenNav(views, ctxOf({ query: 'zzz' }))).toEqual([]);
  });
});

describe('the open item', () => {
  const base = (m: SceneModel, over: Partial<OpenState> = {}): OpenState => ({
    host: m,
    openItem: null,
    activeSheetId: null,
    activeViewId: null,
    activeView3dId: null,
    activeLevelId: 'gf',
    activeGroupId: null,
    activeTerrainId: null,
    layout: '2d',
    ...over,
  });

  it('is one thing per pane: the storey plan, a view (a section marks its source too), a sheet, an item', () => {
    const m = fixture();
    expect([...openKeysOf(base(m))]).toEqual(['storey:gf']);
    expect([...openKeysOf(base(m, { activeViewId: 'vSec' }))]).toEqual(['view:vSec', 'section:sl1']);
    expect([...openKeysOf(base(m, { activeViewId: 'vIn', activeSheetId: 's1' }))]).toEqual(['sheet:s1']);
    expect([...openKeysOf(base(m, { layout: '3d' }))]).toEqual(['3d']);
    expect([...openKeysOf(base(m, { layout: 'split-v', activeView3dId: 'v3d' }))]).toEqual(['storey:gf', 'view:v3d']);
    expect([...openKeysOf(base(m, { openItem: { kind: 'drawing-2d', id: 'ref' } }))]).toEqual(['drawing:ref']);
    expect([...openKeysOf(base(m, { openItem: { kind: 'drawing-2d', id: 'ref' }, activeViewId: 'b' }))]).toEqual([
      'view:b',
      'drawing:ref',
    ]);
    expect([...openKeysOf(base(m, { openItem: { kind: 'sheet-template', id: 't' } }))]).toEqual(['tpl:t']);
  });

  it('is bold on its row, a dot on a collapsed row holding it, and a dot on the hidden tab holding it', () => {
    const m = fixture();
    const open = openKeysOf(base(m, { activeViewId: 'vDeep' }));
    const nodes = viewsNodes(inputOf(m));
    const items = flattenNav(nodes, ctxOf({ openKeys: open }));
    expect(row(items, 'view:vDeep').on).toBe(true);
    const folded = flattenNav(nodes, ctxOf({ openKeys: open, isOpen: (k, d) => (k === 'folder:plans' ? false : d) }));
    expect(row(folded, 'folder:plans')).toMatchObject({ open: false, holdsOpen: true });
    const lenses = lensNodes(inputOf(m));
    expect([...dotTabs(lenses, open, 'project')]).toEqual(['views']);
    expect([...dotTabs(lenses, open, 'views')]).toEqual([]);
    // A section is open in both Project (its source) and Views: no dot from either.
    const sec = openKeysOf(base(m, { activeViewId: 'vSec' }));
    expect([...dotTabs(lenses, sec, 'project')]).toEqual([]);
    expect([...dotTabs(lenses, openKeysOf(base(m, { activeSheetId: 's1' })), 'views')]).toEqual(['sheets']);
  });
});

describe('context menu (UI-23)', () => {
  it('lists what applies to the row; Place on open sheet only while a sheet is open', () => {
    const m = fixture();
    const nodes = lensNodes(inputOf(m));
    const ids = (key: string, sheetOpen: boolean) => {
      const n = find([...nodes.project, ...nodes.views, ...nodes.sheets], key)!;
      return menuFor(n, { sheetOpen, host: m }).map((i) => i.id);
    };
    expect(ids('view:vIn', false)).toEqual(['open', 'rename', 'duplicate', 'moveToFolder', 'delete']);
    expect(ids('view:vIn', true)).toEqual(['open', 'rename', 'duplicate', 'place', 'moveToFolder', 'delete']);
    // 3D views print as hidden-line drawings (G22): Place is offered.
    expect(ids('view:v3d', true)).toContain('place');
    expect(ids('storey:gf', true)).toEqual(['open', 'rename', 'place', 'storeySettings', 'delete']);
    // Storey settings (Dev Note 2026-11-10): the Storeys box and every storey;
    // listed but disabled while an item is open (storeys belong to the model).
    expect(ids('pk:storeys', false)).toEqual(['storeySettings']);
    const box = find(nodes.project, 'pk:storeys')!;
    expect(menuFor(box, { sheetOpen: false, host: m, onModel: false })[0]).toMatchObject({ id: 'storeySettings', disabled: true });
    expect(ids('folder:plans', false)).toEqual(['rename', 'newSubfolder', 'delete']);
    expect(ids('sheet:s1', false)).toEqual(['open', 'rename', 'duplicate', 'addToIssueSet', 'delete']);
    expect(ids('dw:s1:vp1', false)).toEqual(['open', 'openView']);
    // Update camera: on the model with no sheet open only.
    const n = find(nodes.views, 'view:vIn')!;
    expect(menuFor(n, { sheetOpen: false, host: m, onModel: true }).map((i) => i.id)).toContain('updateCamera');
    expect(menuFor(n, { sheetOpen: true, host: m, onModel: true }).map((i) => i.id)).not.toContain('updateCamera');
    expect(menuFor(n, { sheetOpen: false, host: m, onModel: false }).map((i) => i.id)).not.toContain('updateCamera');
  });
});
