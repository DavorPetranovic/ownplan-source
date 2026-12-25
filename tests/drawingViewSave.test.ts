// @vitest-environment jsdom
/**
 * Views of a 2D drawing (bugs 2026-12-08: "A view of 2D drawings can't be
 * saved", then "Saving a 2D view creates the view in the project area, not the
 * views"). One view list (v115): Save view with a drawing open writes into the
 * model's view list, tagged with the drawing (`itemId`), so it lists in the
 * Views tab beside every other view, files into any folder, opens its drawing
 * from the model, renames and deletes from inside the drawing, survives a save
 * and load, and goes when its drawing is deleted.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@state/store';
import { hostModelOf, migrateDrawingViews, emptyModel, viewOf, type SceneModel, type Space, type ViewCamera } from '@core/index';
import { viewsNodes, type NavNode } from '@ui/navigator/navModel';
import { clickNode, deleteTarget, renameTarget } from '@ui/navigator/navActions';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const REF = 'space_reference';

const openReference = () => {
  s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
  expect(s().openItem({ kind: 'drawing-2d', id: REF })).toBe(true);
  expect(s().activeSpaceId).toBe(REF);
};

const camera: ViewCamera = { x: 12000, y: -3400, zoom: 0.05 };
const views = () => hostModelOf(s()).views;
const drawingModel = (): SceneModel =>
  s().activeSpaceId === REF ? s().model : s().inactiveSpaceData[REF].model;

describe('a view of a 2D drawing', () => {
  it("saves into the model's view list, tagged with the drawing, and stays there through save and load", () => {
    openReference();
    const name = s().spaces[REF].name;
    const id = s().saveCurrentView(camera);
    const v = views()[id];
    expect(v).toMatchObject({ kind: 'plan', spaceId: REF, itemId: REF, camera, name });
    expect(drawingModel().views[id]).toBeUndefined();
    expect(s().activeViewId).toBe(id);
    expect(s().activeSpaceId).toBe(REF);

    // A second save takes the next free name.
    const id2 = s().saveCurrentView(camera);
    expect(views()[id2].name).toBe(`${name} 2`);

    s().loadJson(s().exportJson());
    expect(views()[id]).toMatchObject({ name, itemId: REF });
    expect(views()[id2]?.name).toBe(`${name} 2`);
  });

  it('lists in the Views tab and files into a folder like any plan view', () => {
    openReference();
    const id = s().saveCurrentView(camera);
    const keys = (ns: NavNode[]): string[] => ns.flatMap((n) => [n.key, ...keys(n.children ?? [])]);
    const input = {
      host: hostModelOf(s()),
      items: { drawings2d: [], definitions: [] },
      itemModel: () => null,
      templateSizes: {},
      issuedSheetIds: new Set(),
      issues: [],
    } as unknown as Parameters<typeof viewsNodes>[0];
    expect(keys(viewsNodes(input))).toContain(`view:${id}`);

    const folderId = s().addViewFolder('Survey')!;
    expect(folderId).toBeTruthy();
    s().moveViewToFolder(id, folderId);
    expect(s().activeSpaceId).toBe(REF);
    expect(hostModelOf(s()).viewFolders?.[folderId]?.items).toEqual([id]);
  });

  it('opens its drawing from the model, renames and deletes from inside it', () => {
    openReference();
    const id = s().saveCurrentView(camera);
    s().ensureHostActive();
    expect(s().activeSpaceId).not.toBe(REF);

    clickNode({ key: `view:${id}`, label: 'x', action: 'open', target: { t: 'view', id } }, false);
    expect(s().activeSpaceId).toBe(REF);
    expect(s().activeViewId).toBe(id);

    renameTarget({ t: 'view', id }, 'Survey north');
    expect(s().activeSpaceId).toBe(REF);
    expect(views()[id].name).toBe('Survey north');

    deleteTarget({ t: 'view', id });
    expect(views()[id]).toBeUndefined();
    expect(s().activeSpaceId).toBe(REF);
  });

  it('goes when its drawing is deleted, and an undo in the model does not bring it back', () => {
    openReference();
    const id = s().saveCurrentView(camera);
    s().ensureHostActive();
    s().renameView(id, 'Renamed'); // an undo step on the model that still holds the view
    s().deleteSpace(REF);
    expect(views()[id]).toBeUndefined();
    s().undo();
    expect(views()[id]).toBeUndefined();
  });

  it("Update view keeps a layer only the drawing has (review 2026-12-08)", () => {
    openReference();
    const id = s().saveCurrentView(camera);
    const layer = s().addLayer('Drawing only');
    s().toggleLayerVisibility(layer);
    expect(s().updateViewFromWorking()).toBe(true);
    expect(views()[id].hiddenLayers).toContain(layer);
    // The Changed dot reads the drawing's layers too: nothing differs now.
    s().setActiveView(id);
    expect(s().hiddenLayerIds[layer]).toBe(true);
  });

  it('a layer preset of the drawing applies to its view', () => {
    openReference();
    const id = s().saveCurrentView(camera);
    const presetId = Object.keys(s().model.layerPresets)[0];
    if (!presetId) return; // the demo drawing carries none
    s().setViewLayerPreset(id, presetId);
    expect(views()[id].layerPresetId).toBe(presetId);
  });

  it('a folder deletes from inside a drawing', () => {
    openReference();
    const folderId = s().addViewFolder('Gone')!;
    s().deleteFolder(folderId);
    expect(hostModelOf(s()).viewFolders[folderId]).toBeUndefined();
    expect(s().activeSpaceId).toBe(REF);
  });

  it('a hidden edge of the open drawing view reads from the one list', () => {
    openReference();
    const id = s().saveCurrentView(camera);
    expect(viewOf(s(), id)).toBe(views()[id]);
    expect(s().model.views[id]).toBeUndefined();
  });
});

describe('a file holding a view whose drawing is gone', () => {
  it('drops the view on load', () => {
    openReference();
    const id = s().saveCurrentView(camera);
    s().ensureHostActive();
    const json = JSON.parse(s().exportJson()) as { spaces: Record<string, { kind: string }> };
    // A drawing removed by hand from the file: its view is an orphan.
    json.spaces[REF].kind = '2d3d';
    s().loadJson(JSON.stringify(json));
    expect(views()[id]).toBeUndefined();
  });
});

describe('loading a file saved before v115', () => {
  const space = (id: string, kind: Space['kind']): Space => ({ id, name: id, kind }) as Space;

  it("moves a drawing's plan views into the model, keeping ids, and is idempotent", () => {
    const host = emptyModel();
    host.views.vm = { id: 'vm', name: 'Ground', kind: 'plan', scale: 100 };
    const dwg = emptyModel();
    dwg.views.b = { id: 'b', name: 'Boundaries', kind: 'plan', scale: 100 };
    dwg.views.vm = { id: 'vm', name: 'Clash', kind: 'plan', scale: 200 };
    dwg.views.d3 = { id: 'd3', name: '3D', kind: '3d', scale: 100 };
    const spaces = { m: space('m', '2d3d'), r: space('r', '2d') };
    const models: Record<string, SceneModel> = { m: host, r: dwg };

    migrateDrawingViews(spaces, ['m', 'r'], 'm', models);
    const hv = models.m.views;
    expect(hv.b).toMatchObject({ name: 'Boundaries', itemId: 'r', spaceId: 'r' });
    expect(hv.vm.name).toBe('Ground');
    const clash = Object.values(hv).find((v) => v.name === 'Clash')!;
    expect(clash.id).not.toBe('vm');
    expect(clash.itemId).toBe('r');
    expect(Object.keys(models.r.views)).toEqual(['d3']);

    const before = JSON.stringify(models);
    migrateDrawingViews(spaces, ['m', 'r'], 'm', models);
    expect(JSON.stringify(models)).toBe(before);
  });
});
