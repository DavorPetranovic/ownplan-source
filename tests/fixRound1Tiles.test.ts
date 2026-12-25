// @vitest-environment jsdom
/**
 * Fix round 1, tiles group: a sheet opened in the focused plan tile leaves
 * the other plan tile on its storey; live ids never point at a tile that is
 * gone or shows another canvas; a split tile starts at its source's camera;
 * an unfitted canvas has a fit camera; a file without saved tiles opens on
 * the default tiles; the status bar storey leaves a plan view of another
 * storey.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ViewCamera3D } from '@core/index';
import { useStore } from '@state/store';
import { chooseEditStorey } from '@state/slices/levels';
import { primaryTile, setTileItem, singleLayout, splitTile, closeTile, type TileItem } from '@state/tileLayout';
import { planFitCamera, registerCameraGetter, registerCamera3dGetter } from '@render/cameraBridge';
import { viewpointGroups, applyViewpoint } from '@ui/tiles/tileModel';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  registerCameraGetter(null);
  registerCamera3dGetter(null);
});

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const storey = (levelId: string): TileItem => ({ kind: 'plan', refId: null, levelId });
const item = (id: string) => s().tiles.tiles[id].item;

/** The demo on two plan tiles: left on the ground storey, right (focused) on another. */
const twoStoreys = () => {
  loadDemo();
  s().setViewportLayout('2d');
  const left = s().tiles.focusedTileId;
  const ground = s().activeLevelId;
  const upper = Object.values(s().model.levels).find((l) => l.id !== ground)!.id;
  const right = s().splitTile(left, 'right')!;
  const entry = viewpointGroups(s(), s().tiles.tiles[right])
    .find((g) => g.label === 'Storeys')!
    .entries.find((e) => e.levelId === upper)!;
  applyViewpoint(s, right, entry);
  return { left, right, ground, upper };
};

describe('a sheet replacing the focused plan tile', () => {
  it('leaves the other plan tile on its own storey and mirrors it into the shared storey', () => {
    const { left, right, ground, upper } = twoStoreys();
    expect(s().activeLevelId).toBe(upper);
    const sheet = s().addSheet('A1', 'Plans');
    expect(item(right)).toEqual({ kind: 'sheet', refId: sheet });
    expect(item(left)).toEqual(storey(ground));
    expect(primaryTile(s().tiles, '2d')).toBe(left);
    expect(s().activeLevelId).toBe(ground);
    expect(s().tiles.live?.['2d']).not.toBe(right);
  });

  it('closing the sheet again routes the plan without moving the other tile', () => {
    const { left, ground } = twoStoreys();
    s().addSheet('A1', 'Plans');
    s().setActiveSheet(null);
    expect(item(left)).toEqual(storey(ground));
  });
});

describe('live tile ids', () => {
  it('drop a tile that changed canvas or closed', () => {
    let l = singleLayout('a', { kind: 'plan', refId: null });
    l = splitTile(l, 'a', 'right', 'b')!;
    expect(l.live?.['2d']).toBe('b');
    l = setTileItem(l, 'b', { kind: 'sheet', refId: 'sh' });
    // The 2D entry moves to the other open plan tile (round 31).
    expect(l.live?.['2d']).toBe('a');
    expect(l.live?.sheet).toBe('b');
    l = closeTile(l, 'b')!;
    expect(l.live?.sheet).toBeUndefined();
    expect(l.live?.['2d']).toBe('a');
  });
});

describe('split', () => {
  it('parks the source tile camera for the new 2D tile', () => {
    loadDemo();
    s().setViewportLayout('2d');
    const src = s().tiles.focusedTileId;
    const cam = { x: 123, y: 456, zoom: 0.5 };
    registerCameraGetter(() => cam, src);
    const id = s().splitTile(src, 'down')!;
    expect(s().pendingTileCameras[id]?.camera).toEqual(cam);
    registerCameraGetter(null, src);
  });

  it('parks the source tile camera for the new 3D tile', () => {
    loadDemo();
    s().setViewportLayout('3d');
    const src = s().tiles.focusedTileId;
    const cam = { position: [1, 2, 3], target: [0, 0, 0] } as unknown as ViewCamera3D;
    registerCamera3dGetter(() => cam, src);
    const id = s().splitTile(src, 'right')!;
    expect(s().pendingTileCameras[id]?.camera3d).toEqual(cam);
    registerCamera3dGetter(null, src);
  });
});

describe('fit camera for an unfitted canvas', () => {
  it('frames the bounds in the canvas', () => {
    const cam = planFitCamera({ minX: 0, minY: 0, maxX: 1000, maxY: 500 }, { width: 900, height: 900 });
    expect(cam).toEqual({ x: 500, y: 250, zoom: 0.81 });
    expect(planFitCamera(null, { width: 10, height: 10 })).toBeNull();
    expect(planFitCamera({ minX: 0, minY: 0, maxX: 1, maxY: 1 }, { width: 0, height: 10 })).toBeNull();
  });
});

describe('loading a file without saved tiles', () => {
  it('resets the tiles and the parked tile cameras', () => {
    loadDemo();
    const a = s().tiles.focusedTileId;
    const b = s().splitTile(a, 'right')!;
    s().splitTile(b, 'down');
    useStore.setState({ pendingTileCameras: { [b]: { camera: { x: 1, y: 2, zoom: 1 } } } });
    const before = Object.keys(s().tiles.tiles);
    loadDemo();
    const after = Object.keys(s().tiles.tiles);
    expect(after.length).toBeLessThanOrEqual(2);
    expect(after.some((id) => before.includes(id))).toBe(false);
    expect(s().pendingTileCameras).toEqual({});
  });
});

describe('status bar storey', () => {
  it('leaves a plan view of another storey so the plan follows the chosen storey', () => {
    loadDemo();
    s().setViewportLayout('2d');
    const ground = s().activeLevelId;
    const upper = Object.values(s().model.levels).find((l) => l.id !== ground)!.id;
    const view = s().addView('plan', 'Ground plan', { levelId: ground });
    s().setActiveView(view);
    expect(s().activeViewId).toBe(view);
    chooseEditStorey(s(), upper);
    expect(s().activeViewId).toBeNull();
    expect(s().activeLevelId).toBe(upper);
    expect(item(s().tiles.focusedTileId)).toEqual(storey(upper));
  });

  it('keeps a plan view of the chosen storey', () => {
    loadDemo();
    const ground = s().activeLevelId;
    const view = s().addView('plan', 'Ground plan', { levelId: ground });
    s().setActiveView(view);
    chooseEditStorey(s(), ground);
    expect(s().activeViewId).toBe(view);
  });
});
