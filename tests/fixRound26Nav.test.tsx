// @vitest-environment jsdom
/**
 * Browser-test round 26, nav group: the Documentation lens leads with Sheets
 * and Views and folds the issue history; an empty Properties rail follows a
 * refocused view tile; the Unused lens datum is always the folder, with an
 * "in a tile" suffix; the folder preset prompt asks before it changes anything.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { afterEach, describe, expect, it } from 'vitest';
import { emptyModel, type ProjectItems, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { railAfterFocus } from '@ui/panels/DocRail';
import type { NavInput, NavNode } from '@ui/navigator/navModel';
import { docLensNodes, unusedLensNodes } from '@ui/navigator/treeLenses';
import { folderPendingText } from '@ui/navigator/ViewOptionsBlock';

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const NO_ITEMS: ProjectItems = { drawings2d: [], sheetTemplates: [], definitions: [], otherModels: [] };
const inputOf = (m: SceneModel, issues: NavInput['issues'] = []): NavInput => ({
  host: m,
  items: NO_ITEMS,
  itemModel: () => null,
  templateSizes: {},
  issuedSheetIds: new Set(),
  issues,
});
const find = (nodes: NavNode[], key: string): NavNode | undefined => {
  for (const n of nodes) {
    if (n.key === key) return n;
    const below = n.children ? find(n.children, key) : undefined;
    if (below) return below;
  }
  return undefined;
};

describe('1. Documentation lens order', () => {
  it('lists Sheets and Views first, the issue roots last, with the history folded', () => {
    const m = emptyModel();
    m.views.v1 = { id: 'v1', name: 'Ground plan', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.viewPresets.p1 = { id: 'p1', name: 'DA plan', settings: {} };
    const issues = Array.from({ length: 30 }, (_, i) => ({ id: `i${i}`, seq: i + 1, rev: 'A', purpose: 'DA lodgement' }));
    const doc = docLensNodes(inputOf(m, issues));
    const labels = doc.map((n) => n.label);
    expect(labels.slice(0, 2)).toEqual(['Sheets', 'Views']);
    expect(labels.slice(-2)).toEqual(['Issue sets', 'Issues']);
    const history = doc.find((n) => n.key === 'i:history')!;
    expect(history.defaultOpen).toBe(false);
    expect(history.children).toHaveLength(30);
  });
});

describe('2. an empty rail follows a refocused view tile', () => {
  const setup = () => {
    const v = s().addView('plan', 'GROUND FLOOR', { levelId: s().activeLevelId });
    const tiles = s().tiles;
    const f = tiles.focusedTileId;
    const show = (kind: 'plan' | '3d' | 'sheet', refId: string | null) =>
      useStore.setState({
        tiles: { ...tiles, tiles: { ...tiles.tiles, [f]: { ...tiles.tiles[f], item: { kind, refId } } } },
      });
    return { v, show };
  };

  it('a null rail picks up the view the focused tile shows', () => {
    const { v, show } = setup();
    s().setRailItem(null);
    show('plan', v);
    expect(railAfterFocus(s())).toEqual({ kind: 'view', id: v });
  });

  it('a null rail stays empty on the open sheet tile (it already describes that sheet)', () => {
    const { show } = setup();
    const sh = s().addSheet('A3', 'Site');
    useStore.setState({ activeSheetId: sh });
    s().setRailItem(null);
    show('sheet', sh);
    expect(railAfterFocus(s())).toBeUndefined();
  });

  it('a drawing, sheet group or template rail is kept', () => {
    const { v, show } = setup();
    s().setRailItem({ kind: 'sheetGroup', id: 'g' });
    show('plan', v);
    expect(railAfterFocus(s())).toBeUndefined();
  });
});

describe('3. Unused lens datum', () => {
  it('always shows the folder; a view in a tile adds the suffix', () => {
    const m = emptyModel();
    m.views.gf = { id: 'gf', name: 'GROUND FLOOR', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.views.ga = { id: 'ga', name: 'GARAGE', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.views.lo = { id: 'lo', name: 'LOOSE', kind: 'plan', levelId: 'level-0', scale: 100 };
    m.viewFolders.f1 = { id: 'f1', name: 'Plans', items: ['gf', 'ga'] } as SceneModel['viewFolders'][string];
    const nodes = unusedLensNodes(m, new Set(['ga', 'lo']));
    expect(find(nodes, 'view:gf')!.datum).toBe('Plans');
    expect(find(nodes, 'view:ga')!.datum).toBe('Plans · in a tile');
    expect(find(nodes, 'view:lo')!.datum).toBe('in a tile');
    expect(find(nodes, 'view:ga')!.title).toMatch(/shown in a tile/);
    expect(find(nodes, 'view:gf')!.title).toBeUndefined();
  });
});

describe('4. folder preset prompt is a question', () => {
  it('asks before anything changes', () => {
    expect(folderPendingText(3, 1, 'Plans 1:200')).toBe('Make 3 manual views inherit Plans 1:200? 1 would change, 2 already match');
    expect(folderPendingText(1, 1, 'Plans 1:200')).toBe('Make 1 manual view inherit Plans 1:200?');
    expect(folderPendingText(2, 0, 'Plans 1:200')).toBe('Make 2 manual views inherit Plans 1:200? All already match');
    expect(folderPendingText(3, 1, 'X')).not.toMatch(/will/);
  });
});
