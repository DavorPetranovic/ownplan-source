// @vitest-environment jsdom
/**
 * Browser-test round 31, group B:
 * 1. the Navigator marks every item a tile shows (each plan tile's storey or
 *    view, each cut, each 3D view, each sheet), the focused tile's first;
 * 2. a folder made with New > Folder takes the Properties rail;
 * 3. a live entry whose tile changes canvas moves to the other tile of that
 *    canvas used last;
 * 4. a sheet template opened from a sheet names the sheet on its back crumb.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { focusTile, setTileItem, singleLayout, splitTile, type TileLayout } from '@state/tileLayout';
import { openKeysOf, type OpenState } from '@ui/navigator/navModel';
import { shownTilesOf, shownTilesSig } from '@ui/navigator/DocNavigator';
import { railItemOfKey } from '@ui/navigator/navActions';
import { backCrumbName } from '@ui/ContextBar';
import { openItemOf, sheetNumberOf } from '@core/index';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const planTileId = () => Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;

/** The Navigator's open keys for the store as it stands, built the way DocNavigator builds them. */
const openKeysNow = (): string[] => {
  const st = s();
  const input: OpenState = {
    host: st.model,
    openItem: openItemOf(st),
    activeSheetId: st.activeSheetId,
    activeViewId: st.activeViewId,
    activeView3dId: st.activeView3dId,
    activeLevelId: st.activeLevelId,
    activeGroupId: st.activeGroupId,
    activeTerrainId: st.activeTerrainId,
    layout: st.viewportLayout,
    tiles: { has2d: false, has3d: false, sheetIds: [], shown: shownTilesOf(shownTilesSig(st)) },
  };
  return [...openKeysOf(input)];
};

describe('1. every tile marks its item in the Navigator', () => {
  it('two plan tiles on different storeys and a 3D tile all mark, whichever has focus', () => {
    loadDemo();
    const levels = Object.keys(s().model.levels);
    expect(levels.length).toBeGreaterThan(1);
    const a = planTileId();
    const levelA = s().activeLevelId;
    const levelB = levels.find((id) => id !== levelA)!;
    const b = s().splitTile(a, 'right')!;
    s().showInTile(b, { kind: 'plan', refId: null, levelId: levelB });
    const c = s().splitTile(b, 'down')!;
    s().showInTile(c, { kind: '3d', refId: null });
    s().focusTile(c);
    let keys = openKeysNow();
    expect(keys[0]).toBe('3d');
    expect(keys).toContain(`storey:${levelA}`);
    expect(keys).toContain(`storey:${levelB}`);
    s().focusTile(a);
    keys = openKeysNow();
    expect(keys[0]).toBe(`storey:${s().activeLevelId}`);
    expect(keys).toEqual(expect.arrayContaining([`storey:${levelA}`, `storey:${levelB}`, '3d']));
  });

  it('a second 3D tile showing a saved 3D view and a sheet tile mark too', () => {
    loadDemo();
    const a = planTileId();
    const v3 = s().addView('3d', 'Corner');
    const view3d = s().model.views[v3];
    const sid = s().addSheet('A3', 'Plans');
    const sheet = s().model.sheets[sid];
    expect(view3d && sheet).toBeTruthy();
    s().setActiveView3d(null);
    s().setActiveSheet(null);
    s().focusTile(a);
    const b = s().splitTile(a, 'right')!;
    s().showInTile(b, { kind: '3d', refId: null });
    const c = s().splitTile(b, 'down')!;
    s().showInTile(c, { kind: '3d', refId: view3d!.id });
    const d = s().splitTile(a, 'down')!;
    s().showInTile(d, { kind: 'sheet', refId: sheet.id });
    s().focusTile(b);
    const keys = openKeysNow();
    expect(keys).toEqual(expect.arrayContaining([`view:${view3d!.id}`, `sheet:${sheet.id}`, `storey:${s().activeLevelId}`]));
    expect(keys.length).toBe(4);
    expect(keys).toContain('3d');
  });

  it('pure: a cut tile that is not live marks its view and its section line', () => {
    const host = {
      views: { vSec: { id: 'vSec', kind: 'section', sectionLineId: 'sl1' } },
      sectionLines: { sl1: { id: 'sl1', viewId: 'vSec' } },
      sheets: {},
      issueSets: {},
    } as unknown as OpenState['host'];
    const keys = openKeysOf({
      host,
      openItem: null,
      activeSheetId: null,
      activeViewId: null,
      activeView3dId: null,
      activeLevelId: 'gf',
      activeGroupId: null,
      activeTerrainId: null,
      layout: '2d',
      tiles: {
        has2d: false,
        has3d: false,
        sheetIds: [],
        shown: [
          { kind: 'plan', refId: null, live: true, focused: false },
          { kind: 'cut', refId: 'vSec', levelId: 'gf', live: false, focused: true },
        ],
      },
    });
    expect([...keys]).toEqual(['view:vSec', 'section:sl1', 'storey:gf']);
  });
});

describe('2. New > Folder: the rail follows the new folder', () => {
  it('a folder row key names its rail item', () => {
    expect(railItemOfKey('folder:f1')).toEqual({ kind: 'folder', id: 'f1' });
  });
});

describe('3. live follows the canvas to another open tile', () => {
  it('a plan tile turned 3D hands the live 2D entry to the other plan tile', () => {
    let l: TileLayout = singleLayout('a', { kind: 'plan', refId: null, levelId: 'L1' });
    l = splitTile(l, 'a', 'right', 'b')!;
    expect(l.live?.['2d']).toBe('b');
    l = setTileItem(l, 'b', { kind: '3d', refId: null });
    expect(l.live?.['3d']).toBe('b');
    expect(l.live?.['2d']).toBe('a');
  });

  it('the most recent other tile of that canvas takes it, and none leaves it out', () => {
    let l: TileLayout = singleLayout('a', { kind: 'plan', refId: null, levelId: 'L1' });
    l = splitTile(l, 'a', 'right', 'b')!;
    l = splitTile(l, 'b', 'right', 'c')!;
    l = setTileItem(l, 'b', { kind: 'plan', refId: null, levelId: 'L2' }); // b received an item last
    l = focusTile(l, 'c');
    l = setTileItem(l, 'c', { kind: '3d', refId: null });
    expect(l.live?.['2d']).toBe('b');
    l = setTileItem(l, 'b', { kind: '3d', refId: null });
    l = setTileItem(l, 'a', { kind: '3d', refId: null });
    expect(l.live?.['2d']).toBeUndefined();
  });
});

describe('4. the back crumb names the sheet the template was opened from', () => {
  it('reads the sheet number and name while the model returns to a sheet tile', () => {
    loadDemo();
    const a = planTileId();
    const sid = s().addSheet('A3', 'Plans');
    const sheet = s().model.sheets[sid];
    s().showInTile(a, { kind: 'sheet', refId: sheet.id });
    s().focusTile(a);
    expect(backCrumbName(s())).toBe('Model'); // nothing open yet: the model is the host
    const label = `${sheetNumberOf(s().model, sheet)} ${sheet.name}`;
    s().addItem('sheet-template');
    expect(openItemOf(s())?.kind).toBe('sheet-template');
    expect(backCrumbName(s())).toBe(label);
    s().closeItem();
    expect(openItemOf(s())).toBeNull();
    expect(s().tiles.tiles[s().tiles.focusedTileId].item).toMatchObject({ kind: 'sheet', refId: sheet.id });
  });

  it('reads Model when the model returns to a plan tile', () => {
    loadDemo();
    s().addItem('sheet-template');
    expect(openItemOf(s())?.kind).toBe('sheet-template');
    expect(backCrumbName(s())).toBe('Model');
  });
});
