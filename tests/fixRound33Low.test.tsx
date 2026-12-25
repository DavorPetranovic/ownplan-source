// @vitest-environment jsdom
/**
 * Browser-test round 33, low items:
 * 1. A folder View preset waiting for Keep manual views / Apply is one shared
 *    choice in the store: the Navigator's folder options and the Properties
 *    rail both show it, and either confirms or cancels it.
 * 2. Duplicate from a row menu moves the Properties rail to the copy.
 * 3. The issue set editor's Documents list sizes its index to its digits and
 *    gives the document name the room (full name in a tooltip).
 * 4. A sheet tile's pan/zoom is a tile camera: saved with the session,
 *    restored on load and when the tile's sheet view remounts.
 * 5. The Navigator's remembered open rows forget the rows a loaded project
 *    does not have (headings stay), within a size cap.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { emptyModel, type SceneModel, type View } from '@core/index';
import { useStore } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { NAV_OPEN_MAX, navKeyLive } from '@state/navOpenKeys';
import { DocRail } from '@ui/panels/DocRail';
import { FolderOptionsBlock } from '@ui/navigator/ViewOptionsBlock';
import { duplicateTarget } from '@ui/navigator/navActions';
import { IssueSetEditor } from '@ui/issues/IssueSetEditor';
import { SheetView } from '@ui/SheetView';
import { TileIdContext } from '@render/tileContext';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const INITIAL_PREFS = useDisplayPrefs.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.setState(INITIAL_PREFS, true);
});

/** Folder 'plans' with manual views; vg differs from preset p, so a pick asks first. */
const folderModel = (): SceneModel => {
  const m = emptyModel();
  for (const id of ['A', 'B']) m.layers[id] = { id, name: `Layer ${id}` };
  const plan = (id: string, extra: Partial<View> = {}): View => ({ id, name: id, kind: 'plan', levelId: 'level-0', scale: 100, ...extra });
  m.views.v1 = plan('v1', { hiddenLayers: ['A'], scale: 200 });
  m.views.vg = plan('vg', { hiddenLayers: ['B'] });
  m.viewPresets.p = { id: 'p', name: 'Plans 1:200', settings: { hiddenLayers: ['A'], scale: 200 } };
  m.viewFolders.plans = { id: 'plans', name: 'Plans', order: 0, items: ['vg', 'v1'] };
  return m;
};

describe('1. one pending folder preset for the Navigator and the rail', () => {
  const navBlock = () => {
    const ui = () => (
      <FolderOptionsBlock
        host={s().model}
        folderId="plans"
        pad={0}
        marks={[]}
        openCell={null}
        openPicker={() => {}}
        pending={s().pendingFolderPreset}
        onPreset={(id) => s().chooseFolderPreset('plans', id)}
        onResolvePending={(p) => s().resolveFolderPreset(p)}
      />
    );
    return ui;
  };

  it('a pick in the Navigator shows in the rail as the waiting value, and the Navigator confirms it', () => {
    useStore.setState({ model: folderModel() });
    // The Navigator's folder options pick the preset (what onFolderPreset runs).
    act(() => s().chooseFolderPreset('plans', 'p'));
    expect(s().pendingFolderPreset).toMatchObject({ folderId: 'plans', presetId: 'p', viewIds: ['vg'] });
    expect(s().model.viewFolders.plans.viewPresetId).toBeUndefined();
    render(<DocRail item={{ kind: 'folder', id: 'plans' }} />);
    expect((screen.getByLabelText('View preset') as HTMLSelectElement).value).toBe('p');
    // Round 34: the question shows once, where it was asked; the rail points there.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for your choice in Navigator');
    act(() => s().resolveFolderPreset('keepManual'));
    expect(s().pendingFolderPreset).toBeNull();
    expect(s().model.viewFolders.plans.viewPresetId).toBe('p');
    expect(s().model.views.vg.settingsMode ?? 'manual').toBe('manual');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('a pick in the rail shows in the Navigator options as the waiting value; the rail applies it', () => {
    useStore.setState({ model: folderModel() });
    const rail = render(<DocRail item={{ kind: 'folder', id: 'plans' }} />);
    act(() => {
      fireEvent.change(screen.getByLabelText('View preset'), { target: { value: 'p' } });
    });
    expect(s().pendingFolderPreset).toMatchObject({ folderId: 'plans', presetId: 'p' });
    expect(screen.getByRole('alert')).toHaveTextContent(/inherit Plans 1:200\?/);
    // The rail stays open (closing it ends the choice it asks about).
    const Nav = navBlock();
    const nav = render(<Nav />);
    // The row cell shows the waiting choice; the question stays in Properties.
    expect(within(nav.container).getAllByRole('button', { name: /Plans 1:200/ })[0]).toBeInTheDocument();
    expect(within(nav.container).queryByRole('alert')).toBeNull();
    expect(within(nav.container).getByRole('status')).toHaveTextContent('Waiting for your choice in Properties');
    nav.unmount();
    expect(s().pendingFolderPreset).not.toBeNull();
    act(() => {
      fireEvent.click(within(rail.container).getByRole('button', { name: 'Apply' }));
    });
    expect(s().pendingFolderPreset).toBeNull();
    expect(s().model.viewFolders.plans.viewPresetId).toBe('p');
    expect(s().model.views.vg.settingsMode).toBe('inherit');
    cleanup();
    // Cancel: a new pick, then the Navigator closes its options without a choice.
    useStore.setState({ model: folderModel() });
    act(() => s().chooseFolderPreset('plans', 'p'));
    act(() => s().resolveFolderPreset(null));
    expect(s().pendingFolderPreset).toBeNull();
    expect(s().model.viewFolders.plans.viewPresetId).toBeUndefined();
  });

  it('undo and redo drop a waiting choice counted on the previous model', () => {
    useStore.setState({ model: folderModel(), history: { past: [], future: [] } });
    s().addViewFolder('Other');
    act(() => s().chooseFolderPreset('plans', 'p'));
    expect(s().pendingFolderPreset).not.toBeNull();
    act(() => s().undo());
    expect(s().pendingFolderPreset).toBeNull();
    act(() => s().chooseFolderPreset('plans', 'p'));
    act(() => s().redo());
    expect(s().pendingFolderPreset).toBeNull();
  });

  it('a choice whose folder went meanwhile resolves to nothing, without leaving an open item', () => {
    useStore.setState({ model: folderModel() });
    act(() => s().chooseFolderPreset('plans', 'p'));
    const m = { ...s().model, viewFolders: {} };
    const ensureHostActive = vi.fn();
    useStore.setState({ model: m, ensureHostActive });
    act(() => s().resolveFolderPreset('apply'));
    expect(ensureHostActive).not.toHaveBeenCalled();
    expect(s().pendingFolderPreset).toBeNull();
  });

  it('a file load drops a waiting choice', () => {
    useStore.setState({ model: folderModel() });
    act(() => s().chooseFolderPreset('plans', 'p'));
    loadDemo();
    expect(s().pendingFolderPreset).toBeNull();
  });
});

describe('2. Duplicate moves the rail to the copy', () => {
  it('a duplicated sheet takes the rail from its source', () => {
    loadDemo();
    const src = s().addSheet('A3', 'Plans')!;
    s().setRailItem({ kind: 'sheet', id: src });
    const key = duplicateTarget({ t: 'sheet', id: src })!;
    const id = key.split(':')[1];
    expect(id).not.toBe(src);
    expect(s().model.sheets[id]).toBeDefined();
    expect(s().railItem).toEqual({ kind: 'sheet', id });
  });

  it('a duplicated view takes the rail from its source', () => {
    loadDemo();
    const src = s().addView('plan', 'GROUND FLOOR', { levelId: s().activeLevelId })!;
    s().setRailItem({ kind: 'view', id: src });
    const key = duplicateTarget({ t: 'view', id: src })!;
    const id = key.split(':')[1];
    expect(id).not.toBe(src);
    expect(s().railItem).toEqual({ kind: 'view', id });
  });
});

describe('3. issue set Documents list', () => {
  it('the index sizes to its digits and the name carries its full text', () => {
    const css = readFileSync(join(ROOT, 'src', 'ui', 'issues', 'issues.css'), 'utf8');
    const rule = css.slice(css.indexOf('.is-no.is-idx {'), css.indexOf('}', css.indexOf('.is-no.is-idx {')));
    expect(rule).toMatch(/min-width:\s*0/);
    expect(rule).toMatch(/flex:\s*none/);
    loadDemo();
    const id = s().addIssueSet('DA')!;
    const { container } = render(<IssueSetEditor setId={id} />);
    const name = screen.getAllByText('Drawings').find((el) => el.classList.contains('is-name'))!;
    expect(name).toHaveAttribute('title', 'Drawings');
    const idx = name.previousElementSibling!;
    expect(idx).toHaveClass('is-no', 'is-idx');
    expect(container.querySelectorAll('.is-no.is-idx').length).toBe(s().model.issueSets[id].documents.length);
  });
});

describe('4. a sheet tile keeps its pan/zoom', () => {
  const stubSvg = () => {
    const proto = (window as unknown as { SVGSVGElement: { prototype: Record<string, unknown> } }).SVGSVGElement.prototype;
    const ident = { a: 1, d: 1, inverse: () => ident };
    proto.getScreenCTM = () => ident;
    proto.createSVGPoint = () => {
      const p = { x: 0, y: 0, matrixTransform: () => ({ x: p.x, y: p.y }) };
      return p;
    };
  };
  const viewOf = (container: HTMLElement) => {
    const g = container.querySelector('svg.sheet-svg')!.firstElementChild as SVGGElement;
    const m = /translate\(([-\d.e]+) ([-\d.e]+)\) scale\(([-\d.e]+)\)/.exec(g.getAttribute('transform') ?? '')!;
    return { x: Number(m[1]), y: Number(m[2]), k: Number(m[3]) };
  };
  const sheetTile = (sheetId: string) =>
    Object.values(s().tiles.tiles).find((t) => t.item.kind === 'sheet' && t.item.refId === sheetId)!.id;
  const mount = (tileId: string, sheetId: string) =>
    render(
      <TileIdContext.Provider value={tileId}>
        <SheetView sheetId={sheetId} />
      </TileIdContext.Provider>,
    );
  const zoom = (container: HTMLElement) => {
    const svg = container.querySelector('svg.sheet-svg')!;
    for (let i = 0; i < 3; i++)
      act(() => {
        svg.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 200, clientY: 120, bubbles: true, cancelable: true }));
      });
  };

  it('a save records it in session.tiles.cameras and a load brings it back', () => {
    stubSvg();
    loadDemo();
    const sh = s().addSheet('A3', 'Plans')!;
    s().openSheet(sh);
    const tileId = sheetTile(sh);
    const first = mount(tileId, sh);
    zoom(first.container);
    const zoomed = viewOf(first.container);
    expect(zoomed.k).toBeCloseTo(1.1 ** 3);
    const json = s().exportJson();
    const saved = JSON.parse(json).session.tiles.cameras[tileId];
    expect(saved.paper.zoom).toBeCloseTo(zoomed.k);
    expect(saved.paper.x).toBeCloseTo(zoomed.x);
    expect(saved.paper.y).toBeCloseTo(zoomed.y);
    first.unmount();
    cleanup();

    s().loadJson(json);
    expect(s().pendingTileCameras[tileId]?.paper?.zoom).toBeCloseTo(zoomed.k);
    const again = mount(tileId, sh);
    const back = viewOf(again.container);
    expect(back.k).toBeCloseTo(zoomed.k);
    expect(back.x).toBeCloseTo(zoomed.x);
    expect(back.y).toBeCloseTo(zoomed.y);
    // Applied once: the parked copy is used up, the live view answers the next save.
    expect(s().pendingTileCameras[tileId]?.paper).toBeUndefined();
    expect(JSON.parse(s().exportJson()).session.tiles.cameras[tileId].paper.zoom).toBeCloseTo(zoomed.k);
  });

  it('a remount of the same tile and sheet keeps the view; another sheet opens fresh', () => {
    stubSvg();
    loadDemo();
    const sh = s().addSheet('A3', 'Plans')!;
    const other = s().addSheet('A3', 'Sections')!;
    s().openSheet(sh);
    const tileId = sheetTile(sh);
    const first = mount(tileId, sh);
    zoom(first.container);
    const zoomed = viewOf(first.container);
    first.unmount();
    const again = mount(tileId, sh);
    expect(viewOf(again.container).k).toBeCloseTo(zoomed.k);
    again.unmount();
    // The tile moves on to another sheet: the parked view of the first is dropped.
    s().showInTile(tileId, { kind: 'sheet', refId: other });
    expect(s().pendingTileCameras[tileId]?.paper).toBeUndefined();
  });

  it('a view parked by a load in the same render as an unmount wins over the live one', () => {
    stubSvg();
    loadDemo();
    const sh = s().addSheet('A3', 'Plans')!;
    s().openSheet(sh);
    const tileId = sheetTile(sh);
    const first = mount(tileId, sh);
    zoom(first.container);
    // A load (or a viewspace) parks its saved view while the sheet view unmounts.
    act(() => {
      s().parkTilePaper(tileId, { x: 7, y: 9, zoom: 2.5 });
      first.unmount();
    });
    expect(s().pendingTileCameras[tileId]?.paper).toEqual({ x: 7, y: 9, zoom: 2.5 });
    const again = mount(tileId, sh);
    expect(viewOf(again.container)).toEqual({ x: 7, y: 9, k: 2.5 });
  });

  it('an unreadable saved paper view is ignored', () => {
    loadDemo();
    const sh = s().addSheet('A3', 'Plans')!;
    s().openSheet(sh);
    const tileId = sheetTile(sh);
    expect(s().applyTileLayout(s().tiles, { [tileId]: { paper: { x: 1, y: 2, zoom: -3 } } })).toBe(true);
    expect(s().pendingTileCameras[tileId]).toBeUndefined();
  });
});

describe('5. remembered Navigator rows are pruned', () => {
  it('a project load forgets rows it does not have and keeps headings and live rows', () => {
    loadDemo();
    const folder = s().addViewFolder('Working plans')!;
    const sheet = s().addSheet('A3', 'Plans')!;
    const json = s().exportJson();
    useDisplayPrefs.setState({
      navOpen: {
        'folder:gone1': true,
        'sheet:gone2': false,
        'sgroup:gone3': true,
        'dw:gone4:vp': true,
        'vk:plans': false,
        'pk:storeys': true,
        [`folder:${folder}`]: true,
        [`sheet:${sheet}`]: true,
      },
    });
    s().loadJson(json);
    expect(Object.keys(useDisplayPrefs.getState().navOpen).sort()).toEqual(
      [`folder:${folder}`, `sheet:${sheet}`, 'pk:storeys', 'vk:plans'].sort(),
    );
    expect(JSON.parse(localStorage.getItem('cadd.nav.open')!)).toEqual(useDisplayPrefs.getState().navOpen);
  });

  it('record keys check their record; unknown kinds count as headings', () => {
    const m = emptyModel();
    m.viewFolders.f = { id: 'f', name: 'F', order: 0, items: [] };
    const spaces = new Set(['space_a']);
    expect(navKeyLive('folder:f', m, spaces)).toBe(true);
    expect(navKeyLive('folder:x', m, spaces)).toBe(false);
    expect(navKeyLive('tpl:space_a', m, spaces)).toBe(true);
    expect(navKeyLive('tpl:space_b', m, spaces)).toBe(false);
    expect(navKeyLive('ms:anything', m, spaces)).toBe(true);
    expect(navKeyLive('3d', m, spaces)).toBe(true);
  });

  it('the map is capped, dropping the rows left alone longest', () => {
    const set = useDisplayPrefs.getState().setNavOpen;
    for (let i = 0; i < NAV_OPEN_MAX + 50; i++) set(`folder:f${i}`, true);
    const keys = Object.keys(useDisplayPrefs.getState().navOpen);
    expect(keys.length).toBe(NAV_OPEN_MAX);
    expect(keys).not.toContain('folder:f0');
    expect(keys).toContain(`folder:f${NAV_OPEN_MAX + 49}`);
    // Toggling an old row makes it the newest.
    set('folder:f60', false);
    set('folder:new', true);
    const after = Object.keys(useDisplayPrefs.getState().navOpen);
    expect(after).toContain('folder:f60');
    expect(after).not.toContain('folder:f50');
  });
});
