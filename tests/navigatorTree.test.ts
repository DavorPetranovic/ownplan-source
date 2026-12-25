/**
 * The Navigator's Tree style (S4b; D17 B, D20 B, K-34 A, UI-26 / UI-96..99):
 * the Documentation lens lists every Tabs-style row under its same key; the
 * Model lenses bucket Ownplan's own element kinds, then storeys, then
 * elements; the Unused lens lists views on no sheet and unused presets with
 * Purge ticks; the eye's element hides ride the renovation context; Purge is
 * one undo step and keeps anything that gained a use.
 */
import { describe, expect, it } from 'vitest';
import {
  docOps,
  emptyModel,
  eyeHiddenEdgeIds,
  isRenoHidden,
  renoContext,
  renoHiddenCandidate,
  withElementHides,
  type ProjectItems,
  type SceneModel,
} from '../src/core/index';
import { lensNodes, menuFor, openKeysOf, type NavInput, type NavNode } from '../src/ui/navigator/navModel';
import {
  ancestorsOf,
  docLensNodes,
  holdsKey,
  modelElements,
  purgePick,
  storeyLensNodes,
  typeLensNodes,
  unusedLensNodes,
} from '../src/ui/navigator/treeLenses';

const NO_ITEMS: ProjectItems = { drawings2d: [], sheetTemplates: [], definitions: [], otherModels: [] };
type Any = never;

/** Two storeys; walls on each, a door, a solid, a group whose member is a solid, a line, text, a view's dimension, an underlay. */
const fixture = (): SceneModel => {
  const m = emptyModel();
  m.levels = {
    gf: { id: 'gf', name: 'GROUND FLOOR', elevation: 0 },
    ff: { id: 'ff', name: 'FIRST FLOOR', elevation: 3000 },
  };
  m.layers.L = { id: 'L', name: 'Locked', locked: true };
  const wall = (id: string, name: string, levelId: string, extra = {}) =>
    ({ id, name, baseline: [[0, 0], [1000, 0]], justification: 'center', levelId, ...extra }) as unknown as Any;
  m.walls.w1 = wall('w1', 'Wall', 'gf');
  m.walls.w2 = wall('w2', 'Wall', 'gf');
  m.walls.w3 = wall('w3', 'Party wall', 'gf', { layerId: 'L' });
  m.walls.w4 = wall('w4', 'Wall', 'ff');
  m.openings = { o1: { id: 'o1', wallId: 'w1', segIndex: 0, distance: 100, width: 900, kind: 'door' } as unknown as Any };
  m.profiles.pr1 = { id: 'pr1', name: '', type: 'region', edgeIds: ['e1'] } as unknown as Any;
  m.profiles.pr2 = { id: 'pr2', name: '', type: 'region', edgeIds: ['e2'] } as unknown as Any;
  m.profiles.line1 = { id: 'line1', name: 'Boundary', type: 'openPath', edgeIds: ['e3'], levelId: 'gf' } as unknown as Any;
  for (const [id, profileId] of [['e1', 'pr1'], ['e2', 'pr2'], ['e3', 'line1']])
    m.edges[id] = { id, start: [0, 0], end: [1, 0], profileId } as unknown as Any;
  m.extrusions.ex1 = { id: 'ex1', name: 'Slab', type: 'extrusion', outerProfileId: 'pr1', holeProfileIds: [], height: 200, levelId: 'ff' } as unknown as Any;
  m.extrusions.ex2 = { id: 'ex2', name: 'Leg', type: 'extrusion', outerProfileId: 'pr2', holeProfileIds: [], height: 700 } as unknown as Any;
  m.componentDefs.d1 = { id: 'd1', name: 'Table', memberIds: ['ex2'] };
  m.groups.g1 = { id: 'g1', name: 'Table', defId: 'd1', transform: { tx: 0, ty: 0, rot: 0 }, levelId: 'gf' } as unknown as Any;
  m.annotations.a1 = { id: 'a1', kind: 'text', position: [0, 0], text: 'Kitchen', levelId: 'gf' } as unknown as Any;
  m.annotations.a2 = { id: 'a2', kind: 'dimension', dimType: 'aligned', a: [0, 0], b: [1, 0], viewId: 'vSec' } as unknown as Any;
  m.references.r1 = { id: 'r1', name: 'Survey', kind: 'dxf' };
  return m;
};

const inputOf = (m: SceneModel): NavInput => ({
  host: m,
  items: NO_ITEMS,
  itemModel: () => null,
  templateSizes: {},
  issuedSheetIds: new Set(),
  issues: [],
});

const find = (nodes: NavNode[], key: string): NavNode | undefined => {
  for (const n of nodes) {
    if (n.key === key) return n;
    const c = n.children && find(n.children, key);
    if (c) return c;
  }
  return undefined;
};
const allKeys = (nodes: NavNode[]): string[] => nodes.flatMap((n) => [n.key, ...allKeys(n.children ?? [])]);

describe('Documentation lens', () => {
  it('lists every Tabs-style row under the same key, below bold roots in the prototype order', () => {
    const m = fixture();
    m.views.v1 = { id: 'v1', name: 'Ground plan', kind: 'plan', levelId: 'gf', scale: 100 };
    m.viewPresets.p1 = { id: 'p1', name: 'DA plan', settings: {} };
    m.sheets.s1 = { id: 's1', name: 'Site', size: 'A1', number: 'DA-01', viewports: {} };
    m.sheetOrder = ['s1'];
    const input = inputOf(m);
    const doc = docLensNodes(input);
    expect(doc.map((n) => n.label)).toEqual(['Sheets', 'Views', 'Sources', 'Presets', 'Contents', 'Issue sets', 'Issues']);
    expect(doc.every((n) => n.root && !n.heading)).toBe(true);
    const tabs = lensNodes(input);
    const docKeys = new Set(allKeys(doc));
    for (const tab of Object.values(tabs))
      // The Views tab's View presets box is left out: its rows sit under the Presets root.
      for (const k of allKeys(tab).filter((k) => !k.startsWith('i:') && !k.startsWith('p:') && k !== 'vk:vpresets'))
        expect(docKeys.has(k), k).toBe(true);
  });
});

describe('Model lenses (K-34 A, D20 B)', () => {
  it('lists top-level elements only: group members and view annotations stay with their owner', () => {
    const ids = modelElements(fixture()).map((e) => e.ref.id);
    expect(ids).toContain('g1');
    expect(ids).not.toContain('ex2');
    expect(ids).not.toContain('a2');
    expect(ids).toContain('line1');
    expect(ids).toContain('r1');
  });

  it('Model by type: Ownplan kinds in order as bold roots, Solids split into its kinds, then storeys, then elements', () => {
    const nodes = typeLensNodes(fixture());
    expect(nodes.map((n) => n.label)).toEqual(['Walls', 'Openings', 'Solids', 'Groups', 'Lines', 'Annotations', 'Underlays']);
    expect(nodes.every((n) => n.root)).toBe(true);
    const walls = find(nodes, 'mt:walls')!;
    expect(walls.datum).toBe('4');
    // Storeys top first; the ground floor's repeated "Wall" folds under a counted row.
    expect(walls.children!.map((c) => c.label)).toEqual(['FIRST FLOOR', 'GROUND FLOOR']);
    const gf = find(nodes, 'mt:walls/gf')!;
    expect(gf.children!.map((c) => [c.label, c.datum])).toEqual([
      ['Wall', '2'],
      ['Party wall', undefined],
    ]);
    expect(find(nodes, 'mt:walls/gf/n:Wall')!.children!.map((c) => c.label)).toEqual(['Wall 1', 'Wall 2']);
    expect(find(nodes, 'mt:solids')!.children!.map((c) => c.label)).toEqual(['Extrusions']);
    // Underlays sit on no storey: listed straight under their kind.
    expect(find(nodes, 'mt:underlays')!.children!.map((c) => c.key)).toEqual(['el:r1']);
  });

  it('a container selects its elements and carries their eye; an opening has no eye of its own', () => {
    const nodes = typeLensNodes(fixture());
    const gf = find(nodes, 'mt:walls/gf')!;
    expect(gf.action).toBe('select');
    // The locked wall is listed but left out of the container's selection.
    expect(gf.target).toEqual({ t: 'elements', refs: [{ kind: 'wall', id: 'w1' }, { kind: 'wall', id: 'w2' }] });
    expect(gf.els!.map((r) => r.id)).toEqual(['w1', 'w2', 'w3']);
    const door = find(nodes, 'el:o1')!;
    expect(door.label).toBe('Door');
    expect(door.els).toBeUndefined();
    expect(find(nodes, 'mt:openings')!.els).toBeUndefined();
    expect(find(nodes, 'el:g1')!.enter).toBe(true);
  });

  it('Model by storey: storeys top first with their RL, then kinds, then what sits on no storey', () => {
    const nodes = storeyLensNodes(fixture());
    expect(nodes.map((n) => [n.label, n.datum])).toEqual([
      ['FIRST FLOOR', 'RL 3.000'],
      ['GROUND FLOOR', 'RL 0.000'],
      ['No storey', '1'],
    ]);
    expect(find(nodes, 'ms:ff')!.children!.map((c) => c.label)).toEqual(['Walls', 'Solids']);
    expect(find(nodes, 'ms:ff/solids/extrusions')!.children!.map((c) => c.key)).toEqual(['el:ex1']);
  });

  it('element rows rename and delete through their ordinary commands; a locked one takes neither (UI-97)', () => {
    const nodes = typeLensNodes(fixture());
    const ctx = { sheetOpen: false, host: fixture() };
    expect(menuFor(find(nodes, 'el:w4')!, ctx).map((i) => i.id)).toEqual(['rename', 'delete']);
    expect(menuFor(find(nodes, 'el:w3')!, ctx)).toEqual([]);
    expect(menuFor(find(nodes, 'el:o1')!, ctx).map((i) => i.id)).toEqual(['delete']);
    expect(menuFor(find(nodes, 'mt:walls')!, ctx)).toEqual([]);
  });

  it('an entered group marks its Model lens row as open', () => {
    const keys = openKeysOf({
      host: fixture(),
      openItem: null,
      activeSheetId: null,
      activeViewId: null,
      activeView3dId: null,
      activeLevelId: 'gf',
      activeGroupId: 'g1',
      activeTerrainId: null,
      layout: '2d',
    });
    expect(keys.has('el:g1')).toBe(true);
    expect(keys.has('group:g1')).toBe(true);
  });
});

describe('the eye hides the element itself (UI-97, K-30a A)', () => {
  it('rides the renovation context: no hides leaves the context as it was', () => {
    const m = fixture();
    expect(withElementHides(null, m.renovationStyles, {})).toBeNull();
    const ctx = withElementHides(null, m.renovationStyles, { w1: true, ex1: true, line1: true })!;
    expect(isRenoHidden(m.walls.w1, ctx)).toBe(true);
    expect(isRenoHidden(m.walls.w2, ctx)).toBe(false);
    // The layer is untouched: the other wall on the same storey still draws.
    expect(isRenoHidden(m.walls.w4, ctx)).toBe(false);
    expect([...eyeHiddenEdgeIds(m, ctx)].sort()).toEqual(['e1', 'e3']);
    expect(renoHiddenCandidate(m, ctx, { kind: 'edge', id: 'e1' } as never)).toBe(true);
    expect(renoHiddenCandidate(m, ctx, { kind: 'edge', id: 'e2' } as never)).toBe(false);
  });

  it('keeps an active filter and adds the hides to it', () => {
    const m = fixture();
    const filterId = Object.keys(m.renovationFilters)[0];
    const base = renoContext(m, filterId);
    const ctx = withElementHides(base, m.renovationStyles, { w2: true })!;
    expect(ctx.filter).toBe(base!.filter);
    expect(isRenoHidden(m.walls.w2, ctx)).toBe(true);
  });
});

describe('Unused lens and Purge (UI-26 / UI-99)', () => {
  const unusedFixture = () => {
    const m = fixture();
    m.views.vOn = { id: 'vOn', name: 'On a sheet', kind: 'plan', levelId: 'gf', scale: 100 };
    m.views.vOff = { id: 'vOff', name: 'Spare plan', kind: 'plan', levelId: 'gf', scale: 100 };
    m.views.vWork = { id: 'vWork', name: 'Sketch', kind: 'plan', levelId: 'ff', scale: 100 };
    m.views.vSec = { id: 'vSec', name: 'S-01', kind: 'section', scale: 50, sectionLineId: 'sl1' };
    m.sectionLines.sl1 = { id: 'sl1', name: 'S-01', a: [0, 0], b: [1000, 0], side: 1, viewId: 'vSec' };
    m.viewFolders.work = { id: 'work', name: 'Working', order: 0, items: ['vWork'] };
    m.sheets.s1 = {
      id: 's1', name: 'Plans', size: 'A1', number: '1',
      viewports: { vp: { id: 'vp', viewId: 'vOn', number: '1', sheetRect: { x: 0, y: 0, w: 1, h: 1 } } },
    };
    m.layerPresets.lpUsed = { id: 'lpUsed', name: 'Used', states: {}, otherLayers: 'visible' };
    m.layerPresets.lpFree = { id: 'lpFree', name: 'Free', states: {}, otherLayers: 'visible' };
    m.viewPresets.vpUsed = { id: 'vpUsed', name: 'Used', settings: { layerPresetId: 'lpUsed' } };
    m.viewPresets.vpFree = { id: 'vpFree', name: 'Free', settings: {} };
    m.views.vOn.viewPresetId = 'vpUsed';
    m.views.vOn.settingsMode = 'preset';
    return m;
  };

  it('lists views on no sheet (not a section line\'s own view) and presets nothing uses', () => {
    const u = docOps.unusedOf(unusedFixture());
    expect(u.viewIds.sort()).toEqual(['vOff', 'vWork']);
    expect(u.viewPresetIds).toEqual(['vpFree']);
    expect(u.layerPresetIds).toEqual(['lpFree']);
  });

  it('ticks every row for Purge except views in a Working folder; the pick follows the ticks', () => {
    const nodes = unusedLensNodes(unusedFixture());
    expect(nodes.map((n) => n.label)).toEqual(['Views on no sheet', 'Unused presets']);
    expect(find(nodes, 'view:vOff')!.tick).toBe(true);
    expect(find(nodes, 'view:vWork')!.tick).toBe(false);
    expect(find(nodes, 'view:vWork')!.datum).toBe('Working');
    const pick = purgePick(nodes, (n) => !!n.tick);
    expect(pick).toEqual({ viewIds: ['vOff'], viewPresetIds: ['vpFree'], layerPresetIds: ['lpFree'], folderIds: [] });
  });

  it('Purge removes what is still unused and keeps what gained a use', () => {
    const m = unusedFixture();
    m.views.vOff.layerPresetId = 'lpFree'; // gained a use since the preview
    expect(docOps.purgeUnused(m, { viewIds: ['vOff', 'vOn'], viewPresetIds: ['vpFree'], layerPresetIds: ['lpFree'] })).toBe(true);
    expect(m.views.vOff).toBeUndefined();
    expect(m.views.vOn).toBeDefined();
    expect(m.viewPresets.vpFree).toBeUndefined();
    expect(m.layerPresets.lpFree).toBeDefined();
    expect(docOps.purgeUnused(m, { viewIds: ['vOn'] })).toBe(false);
  });

  it('lists a 3D view but leaves it out of Purge (it keeps a saved 3D camera)', () => {
    const m = unusedFixture();
    m.views.v3d = { id: 'v3d', name: 'Street view', kind: '3d', scale: 100 };
    const nodes = unusedLensNodes(m);
    expect(find(nodes, 'view:v3d')!.tick).toBe(false);
    expect(purgePick(nodes, (n) => !!n.tick).viewIds).toEqual(['vOff']);
  });

  it('Purge drops the annotations bound to a removed view and keeps the rest', () => {
    const m = unusedFixture();
    m.annotations.tOff = { id: 'tOff', kind: 'text', position: [0, 0], text: 'Off', viewId: 'vOff' };
    m.annotations.tOn = { id: 'tOn', kind: 'text', position: [0, 0], text: 'On', viewId: 'vOn' };
    m.annotations.tModel = { id: 'tModel', kind: 'text', position: [0, 0], text: 'Model' };
    expect(docOps.purgeUnused(m, { viewIds: ['vOff'] })).toBe(true);
    expect(m.annotations.tOff).toBeUndefined();
    expect(m.annotations.tOn).toBeDefined();
    expect(m.annotations.tModel).toBeDefined();
  });
});

describe('switching styles keeps the row', () => {
  it('finds a row\'s ancestors in either style', () => {
    const m = fixture();
    m.views.v1 = { id: 'v1', name: 'Ground plan', kind: 'plan', levelId: 'gf', scale: 100 };
    const input = inputOf(m);
    expect(ancestorsOf(docLensNodes(input), 'view:v1')).toEqual(['R:views', 'vk:plans']);
    expect(ancestorsOf(lensNodes(input).views, 'view:v1')).toEqual(['vk:plans']);
    expect(holdsKey(typeLensNodes(m), 'el:w4')).toBe(true);
    expect(holdsKey(lensNodes(input).project, 'el:w4')).toBe(false);
  });
});

describe('one key per row in every lens', () => {
  it('lists a legacy elevation once in the Documentation lens (under Views)', () => {
    const m = fixture();
    m.views.vEl = { id: 'vEl', name: 'North Elevation', kind: 'elevation', scale: 100 };
    const input = inputOf(m);
    for (const nodes of [docLensNodes(input), typeLensNodes(m), storeyLensNodes(m), unusedLensNodes(m)]) {
      const keys = allKeys(nodes);
      expect(new Set(keys).size).toBe(keys.length);
    }
    expect(ancestorsOf(docLensNodes(input), 'view:vEl')).toEqual(['R:views', 'vk:elevations']);
  });
});
