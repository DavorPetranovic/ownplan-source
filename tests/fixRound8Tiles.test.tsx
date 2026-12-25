// @vitest-environment jsdom
/**
 * Browser-test round 8, tiles:
 * 1. a storey opened while a 3D tile has focus goes to the plan tile focused
 *    last (`live`), even when another plan tile's content changed later;
 * 2. the capture plane refits at pick time, so a press into a tile that has
 *    not drawn since its camera moved still lands;
 * 3. a sheet opened over a focused 3D tile gives the 3D view back when it
 *    closes;
 * 4. a disabled Split down on a short tile says 'Too short to split';
 * 5. on a narrow tile the hidden split buttons and separator leave the flow
 *    (the title gets their room) and sit left of the link badge and close.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { useStore } from '@state/store';
import { routeTarget, setTileItem, singleLayout, splitTile, focusTile, type TileLayout } from '@state/tileLayout';
import { openTarget } from '@ui/navigator/navActions';
import { splitTitle } from '@ui/tiles/TileChrome';
import { captureRaycast, fitCapturePlane } from '../src/render/scene2d/capturePlane';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => useStore.setState(INITIAL_STATE, true));

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const planTileId = () => Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;

describe('1. routing prefers the plan tile focused last over the one changed last', () => {
  it('pure layout: the live plan tile wins over a later-stamped plan tile', () => {
    let l: TileLayout = singleLayout('a', { kind: 'plan', refId: null, levelId: 'L1' });
    l = splitTile(l, 'a', 'right', 'b')!;
    l = setTileItem(l, 'b', { kind: 'plan', refId: null, levelId: 'L2' }); // b changed last
    l = splitTile(l, 'b', 'down', 'c')!;
    l = setTileItem(l, 'c', { kind: '3d', refId: null });
    l = focusTile(l, 'a'); // the user works in a
    l = focusTile(l, 'c'); // then in the 3D tile
    expect(l.tiles.b.at).toBeGreaterThan(l.tiles.a.at);
    expect(l.live?.['2d']).toBe('a');
    expect(routeTarget(l, { kind: 'plan', refId: null, levelId: 'L3' })).toBe('a');
  });

  it('store: Navigator storey from a focused 3D tile lands in the left plan tile', () => {
    loadDemo();
    const levels = Object.keys(s().model.levels);
    expect(levels.length).toBeGreaterThan(2);
    const left = planTileId();
    const right = s().splitTile(left, 'right')!;
    const other = levels.find((id) => id !== s().activeLevelId)!;
    s().showInTile(right, { kind: 'plan', refId: null, levelId: other });
    const t3 = s().splitTile(right, 'down')!;
    s().showInTile(t3, { kind: '3d', refId: null });
    s().focusTile(left);
    s().focusTile(t3);
    expect(s().tiles.tiles[right].at).toBeGreaterThan(s().tiles.tiles[left].at);
    const leftBefore = s().tiles.tiles[left].item;
    const rightBefore = s().tiles.tiles[right].item;
    const target = levels.find((id) => id !== (leftBefore as { levelId?: string }).levelId && id !== other)!;

    openTarget({ t: 'storey', id: target } as Parameters<typeof openTarget>[0]);

    expect(s().tiles.tiles[left].item).toMatchObject({ kind: 'plan', levelId: target });
    expect(s().tiles.tiles[right].item).toEqual(rightBefore);
    expect(s().tiles.focusedTileId).toBe(left);
  });
});

describe('2. the capture plane refits when a pick is cast', () => {
  const camAt = (x: number, y: number) => {
    const cam = new THREE.OrthographicCamera(-800, 800, 450, -450, 0.1, 10000);
    cam.position.set(x, y, 1000);
    cam.zoom = 0.05;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    return cam;
  };

  it('a plane fitted to an old camera still takes the press after the camera moved', () => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
    fitCapturePlane(mesh, camAt(0, 0), 1);
    const moved = camAt(500_000, -300_000);
    const cast = () => {
      const rc = new THREE.Raycaster();
      rc.setFromCamera(new THREE.Vector2(0.5, -0.5), moved);
      return rc.intersectObject(mesh).length;
    };
    expect(cast()).toBe(0); // the stale plane (what the bug hit)
    mesh.raycast = captureRaycast(1, () => undefined);
    expect(cast()).toBe(1);
    expect(mesh.position.z).toBe(1);
  });

  it('the CapturePlane mesh uses the refitting raycast', () => {
    const src = readFileSync(join(ROOT, 'src', 'render', 'scene2d', 'capturePlane.tsx'), 'utf8');
    expect(src).toMatch(/<mesh ref=\{ref\} raycast=\{raycast\}/);
  });
});

describe('3. a sheet over a focused 3D tile gives the 3D view back', () => {
  it('closing the sheet turns the tile back into the 3D view', () => {
    loadDemo();
    const plan = planTileId();
    const t3 = s().splitTile(plan, 'right')!;
    s().showInTile(t3, { kind: '3d', refId: null });
    expect(s().tiles.focusedTileId).toBe(t3);
    const sheetId = s().addSheet('A3', 'Over 3D');
    s().setActiveSheet(sheetId);
    expect(s().tiles.tiles[t3].item).toEqual({ kind: 'sheet', refId: sheetId });
    expect(s().tiles.tiles[t3].back).toEqual({ kind: '3d', refId: null });

    s().setActiveSheet(null);

    expect(s().tiles.tiles[t3].item).toEqual({ kind: '3d', refId: null });
    expect(s().tiles.tiles[plan].item.kind).toBe('plan');
    expect(s().activeSheetId).toBeNull();
  });
});

describe('4. split tooltips name the side that is too small', () => {
  it('down says too short, right says too narrow', () => {
    expect(splitTitle('down', false, true)).toBe('Too short to split');
    expect(splitTitle('right', false, true)).toBe('Too narrow to split');
    expect(splitTitle('down', true, true)).toBe('Split down (six tiles at most: close one first)');
  });
});

describe('5. narrow tiles give the title the room of the hidden split buttons', () => {
  it('hidden split buttons and separator leave the flow and sit left of the link badge', () => {
    const css = readFileSync(join(ROOT, 'src', 'ui', 'tiles', 'tiles.css'), 'utf8').replace(/\r\n/g, '\n');
    expect(css).toMatch(/\.vt-tbar \{ position: relative; \}/);
    const rule = css.slice(css.indexOf('@container vt (max-width: 300px)'));
    const body = rule.slice(0, rule.indexOf('}\n}') + 3);
    // Round 14: out of the flow with display: none (no hidden box over Close).
    expect(body).toMatch(/:not\(:focus-within\) \.vt-sep \{ display: none; \}/);
    expect(body).toMatch(/\.vt-tbar > \.vt-split \{ order: -2; \}/);
    expect(body).toMatch(/\.vt-tbar > \.vt-sep \{ order: -1; \}/);
  });
});
