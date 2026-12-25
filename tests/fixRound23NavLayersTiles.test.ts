/**
 * Browser-test round 23:
 * 1. a sheet group row reads "prefix name" with no datum (spec 4), and a
 *    prefix that only repeats the name ("DA", "DA-" on group DA) is left out;
 * 2. the Layers window usage count covers every layered element kind
 *    (terrains included), and deleting a layer unassigns all of them;
 * 3. a section (cut) tile taking focus mirrors the storey of the plan it
 *    showed before the cut; other tiles keep their items and the changed tile
 *    keeps focus (round 12).
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyModel, layerUsage, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import type { TileItem } from '@state/tileLayout';
import { sheetsNodes, type NavInput } from '@ui/navigator/navModel';
import { applyViewpoint } from '@ui/tiles/tileModel';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

describe('1. sheet group row datum', () => {
  const input = (m: SceneModel): NavInput =>
    ({
      host: m,
      items: { drawings2d: [], sheetTemplates: [], definitions: [], otherModels: [] },
      itemModel: () => null,
      templateSizes: {},
      issuedSheetIds: new Set(),
      issues: [],
    }) as unknown as NavInput;

  it('reads "prefix name" with no datum, leaving out a prefix that repeats the name', () => {
    const m = emptyModel();
    m.sheetGroups.da = { id: 'da', name: 'DA', order: 0, numberPrefix: 'da' };
    m.sheetGroups.dh = { id: 'dh', name: 'DA', order: 1, numberPrefix: 'DA-' };
    m.sheetGroups.cc = { id: 'cc', name: 'Construction', order: 2, numberPrefix: 'CC-' };
    m.sheetGroups.np = { id: 'np', name: 'Misc', order: 3 };
    const rows = sheetsNodes(input(m));
    const row = (id: string) => rows.find((n) => n.key === `sgroup:${id}`)!;
    for (const id of ['da', 'dh', 'cc', 'np']) expect(row(id).datum).toBeUndefined();
    expect(row('da')).toMatchObject({ label: 'DA', no: undefined });
    expect(row('dh')).toMatchObject({ label: 'DA', no: undefined });
    // Spec 4 User interface, Sheet group row: label "prefix and name", datum none.
    expect(row('cc')).toMatchObject({ label: 'Construction', no: 'CC-' });
    expect(row('np')).toMatchObject({ label: 'Misc', no: undefined });
  });
});

describe('2. layer usage counts every layered element', () => {
  it('the demo terrains count on their layers', () => {
    loadDemo();
    const m = s().model;
    const byName = (name: string) => Object.values(m.layers).find((l) => l.name === name)!.id;
    const usage = layerUsage(m);
    const terrainsOn = (id: string) => Object.values(m.terrains).filter((t) => t.layerId === id).length;
    expect(terrainsOn(byName('Site'))).toBeGreaterThan(0);
    expect(usage.get(byName('Site'))).toBeGreaterThanOrEqual(terrainsOn(byName('Site')));
    expect(usage.get(byName('Neighbour'))).toBeGreaterThanOrEqual(terrainsOn(byName('Neighbour')));
  });

  it('counts terrains, solids, walls, section markers and polylines; deleting the layer clears them all', () => {
    loadDemo();
    const layer = s().addLayer('Probe');
    const m = structuredClone(s().model);
    const put = (rec: Record<string, { layerId?: string }> | undefined) => {
      const first = rec && Object.values(rec)[0];
      if (first) first.layerId = layer;
      return first ? 1 : 0;
    };
    let expected = 0;
    expected += put(m.terrains);
    expected += put(m.extrusions);
    expected += put(m.revolves);
    expected += put(m.walls);
    expected += put(m.importedModels);
    expected += put(m.sectionLines);
    const open = Object.values(m.profiles).find((p) => p.type === 'openPath');
    if (open) {
      open.layerId = layer;
      expected += 1;
    }
    expect(expected).toBeGreaterThanOrEqual(2);
    expect(layerUsage(m).get(layer)).toBe(expected);
    useStore.setState({ model: m });
    s().deleteLayer(layer);
    expect(layerUsage(s().model).get(layer)).toBeUndefined();
  });
});

describe('3. a cut tile taking focus mirrors its back plan storey', () => {
  const storey = (levelId: string): TileItem => ({ kind: 'plan', refId: null, levelId });
  const addSection = () => {
    s().startSectionLine();
    s().placeSectionPoint([0, 0]);
    s().placeSectionPoint([5000, 0]);
    return Object.values(s().model.sectionLines).at(-1)!.viewId!;
  };

  it('the status storey follows the section tile to its plan', () => {
    loadDemo();
    s().setViewportLayout('2d');
    const a = s().tiles.focusedTileId!;
    const ground = s().activeLevelId;
    const other = Object.keys(s().model.levels).find((id) => id !== ground)!;
    const sec = addSection();
    s().setActiveView(null);
    const b = s().splitTile(a, 'right')!;
    s().showInTile(b, storey(other));
    expect(s().activeLevelId).toBe(other);

    // Tile A (on the ground storey) turns into the section: it keeps focus,
    // B keeps its storey, and the shared storey is A's back plan.
    s().focusTile(a);
    expect(s().activeLevelId).toBe(ground);
    applyViewpoint(s, a, { key: 'x', label: 'Section', item: { kind: 'cut', refId: sec }, viewId: sec, checked: false });
    expect(s().tiles.tiles[a].item).toEqual({ kind: 'cut', refId: sec });
    expect(s().tiles.tiles[a].back).toEqual(storey(ground));
    expect(s().tiles.focusedTileId).toBe(a);
    expect(s().tiles.tiles[b].item).toEqual(storey(other));

    // Focus B, then the section tile again: the storey goes back to ground.
    s().focusTile(b);
    expect(s().activeLevelId).toBe(other);
    s().focusTile(a);
    expect(s().activeViewId).toBe(sec);
    expect(s().activeLevelId).toBe(ground);
    expect(s().tiles.tiles[b].item).toEqual(storey(other));
    expect(s().tiles.tiles[a].item).toEqual({ kind: 'cut', refId: sec });
  });

  it('a section tile with no plan behind it leaves the storey as it is', () => {
    loadDemo();
    s().setViewportLayout('2d');
    const a = s().tiles.focusedTileId!;
    const ground = s().activeLevelId;
    const other = Object.keys(s().model.levels).find((id) => id !== ground)!;
    const sec = addSection();
    s().setActiveView(null);
    const b = s().splitTile(a, 'right')!;
    useStore.setState({
      tiles: {
        ...s().tiles,
        tiles: { ...s().tiles.tiles, [b]: { ...s().tiles.tiles[b], item: { kind: 'cut', refId: sec }, back: undefined } },
      },
    });
    s().setActiveLevel(other);
    s().focusTile(a);
    const before = s().activeLevelId;
    s().focusTile(b);
    expect(s().activeViewId).toBe(sec);
    expect(s().activeLevelId).toBe(before);
  });
});
