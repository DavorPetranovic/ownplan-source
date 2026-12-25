// @vitest-environment jsdom
/**
 * Doc workspace save and reload round trip (S10; DM-17, DM-50, UI-141, INV-04).
 * Through the store's own `exportJson` / `loadJson`, as the Save button and a
 * hard reload do:
 * - every documentation collection (folders, view presets, layer presets,
 *   sheet groups, numbers, book order, issue sets, settings modes) comes back
 *   deep-equal, and undo starts empty;
 * - the session: the tile tree, the focused tile, each tile's item, the
 *   Navigator tab, and the item that was open (with its own tiles, and the
 *   model's context and cameras behind it);
 * - the issue ledger is outside the save and survives a load untouched;
 * - the bundled demo (v23), a v5 save (tests/fixtures/save-v5.json) and a v70 save (re-saved by main's v70 core:
 *   tests/fixtures/save-v70.json) and a v81 save (that file re-exported by
 *   the v81 app with a typed door, a level view range, stair height relations
 *   and a calculated parameter added through the store:
 *   tests/fixtures/save-v81.json) all load at the current schema and reload
 *   identically.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION, deserializeProject, resolveOpeningObject, type SceneModel } from '@core/index';
import type { Issue } from '@core/issue/types';
import { useStore, hostModel } from '@state/store';
import { useDisplayPrefs } from '@state/displayPrefs';
import { registerCameraGetter } from '@render/cameraBridge';
import { tileOrder } from '@state/tileLayout';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const INITIAL_TAB = useDisplayPrefs.getState().navTab;
const usedTileIds: string[] = [];
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  useDisplayPrefs.getState().setNavTab(INITIAL_TAB);
  for (const id of usedTileIds.splice(0)) registerCameraGetter(null, id);
});

const s = () => useStore.getState();
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8');
const loadDemo = () => s().loadJson(read('examples', 'demo.json'));

const REFERENCE = 'space_reference';

/** What a reload starts from: a fresh store, as after a hard reload. */
const reload = (json: string) => {
  useStore.setState(INITIAL_STATE, true);
  s().loadJson(json);
};

/** The documentation slice of a model (S1 fields plus stored numbers and modes). */
const docData = (m: SceneModel) => ({
  viewFolders: m.viewFolders,
  viewPresets: m.viewPresets,
  layerPresets: m.layerPresets,
  sheetGroups: m.sheetGroups,
  sheetOrder: m.sheetOrder,
  issueSets: m.issueSets,
  docSettings: m.docSettings,
  sheets: Object.fromEntries(
    Object.values(m.sheets).map((sh) => [
      sh.id,
      { number: sh.number, groupId: sh.groupId, drawings: Object.values(sh.viewports).map((v) => [v.id, v.number, v.viewId]) },
    ]),
  ),
  views: Object.fromEntries(
    Object.values(m.views).map((v) => [v.id, [v.settingsMode, v.viewPresetId, v.layerPresetId]]),
  ),
});

/** Build a small documentation set on the demo: every collection non-empty. */
const buildDocSet = () => {
  loadDemo();
  const plan = s().addView('plan', 'Ground plan')!;
  const plan2 = s().addView('plan', 'Roof plan')!;
  const folder = s().addViewFolder('Plans')!;
  s().moveViewToFolder(plan, folder);
  const preset = s().addViewPreset('Plans 1:100')!;
  expect(s().setViewPreset(plan, preset)).toBe(true);
  expect(s().setViewSettingsMode(plan2, 'manual')).toBe(true);
  const layerId = Object.keys(s().model.layers)[0];
  const layers = s().addLayerPreset('No furniture', [layerId])!;
  const group = s().addSheetGroup('DA', { numberPrefix: 'DA' })!;
  const sheet = s().addSheet(undefined, 'Plans', { groupId: group });
  expect(s().addDrawing(sheet, plan)).toBeTruthy();
  expect(s().addDrawing(sheet, plan2)).toBeTruthy();
  const set = s().addIssueSet('DA lodgement')!;
  s().addIssueDocument(set, 'Plans', [{ kind: 'group', groupId: group }] as never);
  return { plan, plan2, folder, preset, layers, group, sheet, set };
};

describe('save and reload: documentation data', () => {
  it('every documentation collection round-trips deep-equal, and undo starts empty', () => {
    const ids = buildDocSet();
    const before = docData(hostModel(s()));
    expect(Object.keys(before.viewFolders)).toContain(ids.folder);
    expect(Object.keys(before.issueSets)).toEqual([ids.set]);
    expect(s().history.past.length).toBeGreaterThan(0);
    const json = s().exportJson();
    reload(json);
    expect(docData(hostModel(s()))).toEqual(before);
    expect(s().history).toEqual({ past: [], future: [] });
    // A second save of the reloaded project is byte-identical in its models.
    const again = JSON.parse(s().exportJson()) as { models: unknown };
    expect(again.models).toEqual((JSON.parse(json) as { models: unknown }).models);
  });

  it('the issue ledger lives outside the save: a load leaves it as it was', () => {
    loadDemo();
    const issue = { id: 'issue_1', seq: 1, recordVersion: 1 } as unknown as Issue;
    useStore.setState({ issues: [issue], issueLedger: 'ready' });
    const json = s().exportJson();
    expect(json).not.toContain('issue_1');
    s().loadJson(json);
    expect(s().issues).toEqual([issue]);
    expect(s().issueLedger).toBe('ready');
  });
});

describe('save and reload: session', () => {
  it('the tile tree, focused tile, tile items and Navigator tab come back', () => {
    const ids = buildDocSet();
    const first = s().tiles.focusedTileId;
    const second = s().splitTile(first, 'right')!;
    s().openSheet(ids.sheet);
    expect(s().tiles.tiles[second].item).toEqual({ kind: 'sheet', refId: ids.sheet });
    const third = s().splitTile(second, 'down')!;
    s().showInTile(third, { kind: 'issueSet', refId: ids.set });
    s().focusTile(second);
    useDisplayPrefs.getState().setNavTab('sheets');
    const saved = s().tiles;

    const json = s().exportJson();
    useDisplayPrefs.getState().setNavTab('project');
    reload(json);

    expect(useDisplayPrefs.getState().navTab).toBe('sheets');
    expect(tileOrder(s().tiles.tree)).toEqual(tileOrder(saved.tree));
    expect(s().tiles.tree).toEqual(saved.tree);
    expect(s().tiles.focusedTileId).toBe(second);
    for (const id of [first, second, third]) expect(s().tiles.tiles[id].item).toEqual(saved.tiles[id].item);
    // The sheet follows the focused tile.
    expect(s().activeSheetId).toBe(ids.sheet);
  });

  it('an unknown Navigator tab in a file is ignored', () => {
    loadDemo();
    useDisplayPrefs.getState().setNavTab('views');
    const raw = JSON.parse(s().exportJson()) as { session: Record<string, unknown> };
    raw.session.navTab = 'nonsense';
    reload(JSON.stringify(raw));
    expect(useDisplayPrefs.getState().navTab).toBe('views');
  });

  it('the item open at save reopens with its own tiles; the model and its cameras wait behind it', () => {
    loadDemo();
    const viewId = s().addView('plan', 'Ground plan')!;
    s().setActiveView(viewId);
    const layerId = Object.keys(s().model.layers)[0];
    useStore.setState({ hiddenLayerIds: { [layerId]: true } });
    const hostTile = s().tiles.focusedTileId;
    // The model tile's canvas reports a camera as the item opens over it.
    const CAM_SAVED = { x: 10, y: 20, zoom: 0.5 };
    usedTileIds.push(hostTile);
    registerCameraGetter(() => CAM_SAVED, hostTile);
    expect(s().openItem({ id: REFERENCE })).toBe(true);
    const itemTile = s().tiles.focusedTileId;
    const itemSplit = s().splitTile(itemTile, 'right')!;
    const itemTiles = s().tiles;

    const json = s().exportJson();
    const saved = JSON.parse(json) as { activeSpaceId: string; session: { openItem?: { id: string } } };
    expect(saved.activeSpaceId).toBe('space_model');
    expect(saved.session.openItem?.id).toBe(REFERENCE);

    // After the reload the model's canvas shows something else.
    registerCameraGetter(() => ({ x: -1, y: -1, zoom: 9 }), hostTile);
    reload(json);
    expect(s().activeSpaceId).toBe(REFERENCE);
    expect(s().tiles.tree).toEqual(itemTiles.tree);
    expect(s().tiles.tiles[itemSplit]).toBeDefined();
    // Behind it, the model's parked copy carries the saved camera, not the live one.
    expect(s().workingCopies.space_model.tileCameras[hostTile]).toEqual({ camera: CAM_SAVED });
    expect(s().workingCopies.space_model.camera2d).toEqual(CAM_SAVED);

    s().closeItem();
    expect(s().activeSpaceId).toBe('space_model');
    expect(s().activeViewId).toBe(viewId);
    expect(s().hiddenLayerIds).toEqual({ [layerId]: true });
    expect(s().pendingTileCameras[hostTile]).toEqual({ camera: CAM_SAVED });
  });

  it('a file naming an item that is gone opens on the model', () => {
    loadDemo();
    s().openItem({ id: REFERENCE });
    const raw = JSON.parse(s().exportJson()) as { session: { openItem: { id: string } } };
    raw.session.openItem.id = 'space_gone';
    reload(JSON.stringify(raw));
    expect(s().activeSpaceId).toBe('space_model');
  });
});

describe('older files load (A6)', () => {
  /**
   * An opening type's snapshot `def` is rebuilt from its object Space on every
   * load, under fresh ids (openingTypes.test.ts "a load rebuilds each
   * snapshot"): compare it with each id renamed by its first appearance.
   */
  const withoutSnapshotIds = (models: Record<string, { openingTypes?: Record<string, { def: unknown }> }>) => {
    for (const m of Object.values(models)) {
      for (const t of Object.values(m.openingTypes ?? {})) {
        const seen = new Map<string, string>();
        const text = JSON.stringify(t.def).replace(/\b[a-z]+_[a-z0-9]+_[a-z0-9]+\b/g, (id) => {
          if (!seen.has(id)) seen.set(id, `#${seen.size}`);
          return seen.get(id)!;
        });
        t.def = JSON.parse(text);
      }
    }
    return models;
  };

  /** Load through the store, then save and reload: the models must not move. */
  const loadsAndReloads = (json: string) => {
    reload(json);
    const host = hostModel(s());
    expect(host.version).toBe(SCHEMA_VERSION);
    const out = s().exportJson();
    expect(deserializeProject(out)).not.toBeNull();
    reload(out);
    expect(withoutSnapshotIds(JSON.parse(s().exportJson()).models)).toEqual(withoutSnapshotIds(JSON.parse(out).models));
    return host;
  };

  it('the bundled demo (v23) runs the whole migration chain to the current schema', () => {
    expect(JSON.parse(read('examples', 'demo.json')).version).toBe(23);
    const host = loadsAndReloads(read('examples', 'demo.json'));
    expect(host.viewFolders).toEqual({});
    expect(host.sheetOrder).toEqual(Object.keys(host.sheets).length ? expect.any(Array) : []);
  });

  it('a v70 save (written by the v70 core) loads with stamped numbers', () => {
    const raw = read('tests', 'fixtures', 'save-v70.json');
    expect(JSON.parse(raw).version).toBe(70);
    const host = loadsAndReloads(raw);
    const sheets = Object.values(host.sheets);
    expect(sheets.length).toBeGreaterThan(0);
    for (const sh of sheets) {
      expect(sh.number).toBeTruthy();
      for (const d of Object.values(sh.viewports)) expect(d.number).toBeTruthy();
    }
    expect(host.sheetOrder.slice().sort()).toEqual(sheets.map((sh) => sh.id).sort());
  });

  it('a v81 save (written by the v81 app export: tests/fixtures/save-v81.json) loads and reloads unchanged', () => {
    const raw = read('tests', 'fixtures', 'save-v81.json');
    // The fixture's own version: fixed, never bumped with SCHEMA_VERSION.
    expect(JSON.parse(raw).version).toBe(81);
    const host = loadsAndReloads(raw);
    expect(Object.keys(host.sheets).length).toBeGreaterThan(0);
    expect(Object.keys(JSON.parse(s().exportJson()).models).sort()).toEqual(Object.keys(JSON.parse(raw).models).sort());
    // The v71-v81 fields it carries survive the load and the reload (after
    // loadsAndReloads the store holds the reloaded save).
    const m = hostModel(s());
    const door = m.openings!['opening_exhs01_d1'];
    expect(door.typeId).toBeTruthy(); // v81 typed door with an override
    expect(Object.values(door.values ?? {})).toEqual([30]);
    expect(m.openingTypes?.[door.typeId!]).toMatchObject({ kind: 'door' });
    expect(resolveOpeningObject(m, door)?.length).toBeGreaterThan(0);
    expect(m.levels['level-0']).toMatchObject({ cutHeight: 1500, viewDepth: 300, viewTop: 2700 }); // v73
    expect(m.stairs!['stair_exhs01_1']).toMatchObject({ baseOffset: 50, topLinked: false, height: 2950 }); // v80
    const calc = Object.values(m.parameters).find((p) => p.name === 'Slab Twice'); // v74
    expect(calc?.expr).toMatch(/^@\S+ \* 2$/);
    expect(calc?.value).toBe(400);
  });

  it('the oldest save fixture (v5, tests/fixtures/save-v5.json) loads through the store', () => {
    // A v5 single-model save gains its global parameters' `originSpaceId` on
    // the first project-format save (v58 sync, older than this workspace), so
    // it is checked to be stable from that save on.
    reload(read('tests', 'fixtures', 'save-v5.json'));
    expect(hostModel(s()).version).toBe(SCHEMA_VERSION);
    loadsAndReloads(s().exportJson());
  });
});
