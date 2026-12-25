// @vitest-environment jsdom
/**
 * Per-tile viewpoints (S6; K-20, LEG-29, UI-03): each plan, cut and 3D tile
 * keeps its own viewpoint and camera; the focused tile mirrors its viewpoint
 * into the shared view state so every tool works on the tile in hand; a
 * change made elsewhere lands in the live tile or routes to the tile showing
 * it; renderers, hover-pick and the section display read their own tile;
 * the HLR cache serves two consumers of one id with different content.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { extrudeOutline, type MeshData, type ViewCamera3D } from '@core/index';
import { useStore } from '@state/store';
import { tileViewpoint } from '@state/slices/tiles';
import { primaryTile, tileOrder, validLayout, type TileItem } from '@state/tileLayout';
import { registerCameraGetter, registerCamera3dGetter, captureCamera, captureCamera3d } from '@render/cameraBridge';
import { TileIdContext, useTileLevelId, useTileReveal, useTileViewId } from '@render/tileContext';
import { useTilePane3d } from '@render/usePane3dView';
import { tileSectionLine } from '@render/scene2d/SectionView2D';
import { resetHlrCache, useHlrPlanSegments } from '@render/projection/hlrCache';
import { tileTitle, viewpointGroups, applyViewpoint } from '@ui/tiles/tileModel';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => {
  useStore.setState(INITIAL_STATE, true);
  registerCameraGetter(null);
  registerCamera3dGetter(null);
  resetHlrCache();
});

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const storey = (levelId: string): TileItem => ({ kind: 'plan', refId: null, levelId });
const item = (id: string) => s().tiles.tiles[id].item;

/** The demo on one plan tile split in two, the right tile on another storey (picked in its menu). */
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

/** A section line across the demo, and its view. */
const addSection = () => {
  s().startSectionLine();
  s().placeSectionPoint([0, 0]);
  s().placeSectionPoint([5000, 0]);
  return Object.values(s().model.sectionLines).at(-1)!.viewId!;
};

/** A hook rendered inside a tile. */
const inTile = <T,>(tileId: string, hook: () => T) =>
  renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(TileIdContext.Provider, { value: tileId }, children),
  });

describe('two storeys side by side', () => {
  it('each plan tile shows its own storey; focus mirrors it into the shared storey', () => {
    const { left, right, ground, upper } = twoStoreys();
    expect(item(left)).toEqual(storey(ground));
    expect(item(right)).toEqual(storey(upper));
    expect(s().tiles.focusedTileId).toBe(right);
    expect(s().activeLevelId).toBe(upper);
    // The renderers read their own tile.
    expect(tileViewpoint(s(), left)).toEqual({ levelId: ground, viewId: null, live: false });
    expect(tileViewpoint(s(), right)).toEqual({ levelId: upper, viewId: null, live: true });
    expect(inTile(left, useTileLevelId).result.current).toBe(ground);
    expect(inTile(right, useTileLevelId).result.current).toBe(upper);
    // Focus moves: the shared storey follows, both tiles keep theirs.
    s().focusTile(left);
    expect(s().activeLevelId).toBe(ground);
    expect(item(right)).toEqual(storey(upper));
    s().focusTile(right);
    expect(s().activeLevelId).toBe(upper);
    expect(item(left)).toEqual(storey(ground));
    // Titles and menu ticks name each tile's own storey.
    expect(tileTitle(s(), s().tiles.tiles[left]).name).toBe(s().model.levels[ground].name);
    expect(tileTitle(s(), s().tiles.tiles[right]).name).toBe(s().model.levels[upper].name);
    const ticked = viewpointGroups(s(), s().tiles.tiles[left])[0].entries.filter((e) => e.checked);
    expect(ticked.map((e) => e.levelId)).toEqual([ground]);
  });

  it('each tile keeps its own camera after focus changes (LEG-29)', () => {
    const { left, right } = twoStoreys();
    registerCameraGetter(() => ({ x: 1, y: 1, zoom: 0.1 }), left);
    registerCameraGetter(() => ({ x: 9, y: 9, zoom: 0.9 }), right);
    s().focusTile(left);
    expect(captureCamera()).toEqual({ x: 1, y: 1, zoom: 0.1 }); // plain captures follow focus
    s().focusTile(right);
    expect(captureCamera(left)).toEqual({ x: 1, y: 1, zoom: 0.1 });
    expect(captureCamera(right)).toEqual({ x: 9, y: 9, zoom: 0.9 });
    expect(captureCamera()).toEqual({ x: 9, y: 9, zoom: 0.9 }); // the focused tile speaks
    // Focus moves park no camera and touch no shared camera.
    expect(s().pendingTileCameras).toEqual({});
    expect(s().pendingCamera2d).toBeNull();
  });

  it('a wall drawn in the focused tile lands on that tile storey', () => {
    const { left, right, ground, upper } = twoStoreys();
    const draw = () => {
      s().startDrawWall();
      s().setDrawShape('rectangle');
      s().addDrawPoint([900000, 900000]);
      s().setDrawDelta('x', 1000);
      s().setDrawDelta('y', 500);
      s().commitDrawShape();
      return Object.values(s().model.walls).at(-1)!;
    };
    expect(draw().levelId).toBe(upper);
    s().focusTile(left);
    expect(draw().levelId).toBe(ground);
    expect(item(right)).toEqual(storey(upper));
  });

  it('hover picks on the storey of the tile under the cursor', () => {
    const { right, upper, ground } = twoStoreys();
    s().startDrawWall();
    s().setDrawShape('rectangle');
    s().addDrawPoint([900000, 900000]);
    s().setDrawDelta('x', 1000);
    s().setDrawDelta('y', 500);
    s().commitDrawShape();
    // One wall per run (v77): the rectangle's first run lies along y = 900000.
    const wall = Object.values(s().model.walls).at(-4)!;
    expect(wall.baseline[0][1]).toBe(900000);
    expect(wall.levelId).toBe(upper);
    s().focusTile(tileOrder(s().tiles.tree)[0]); // the ground floor tile has focus ...
    expect(s().activeLevelId).toBe(ground);
    const hit = (levelId: string) => {
      s().clearHover();
      s().updateHoverAt([900500, 900000], 100, [0, 0], { levelId, viewId: null });
      return (s().hover?.candidates ?? []).some((c) => c.kind === 'wall' && c.id === wall.id);
    };
    // ... the cursor over the upper floor tile still finds the wall there.
    expect(hit(tileViewpoint(s(), right).levelId)).toBe(true);
    expect(hit(ground)).toBe(false);
  });

  it('a storey opened elsewhere goes to the tile showing it, else the plan tile used last', () => {
    const { left, right, ground, upper } = twoStoreys();
    s().focusTile(left);
    s().setActiveLevel(upper); // e.g. the Navigator
    expect(s().tiles.focusedTileId).toBe(right);
    expect(item(left)).toEqual(storey(ground));
    // From a 3D tile, a third storey lands in the plan tile used last.
    const third = s().addLevel('Roof');
    const threeD = s().splitTile(right, 'down')!;
    s().showInTile(threeD, { kind: '3d', refId: null });
    expect(primaryTile(s().tiles, '2d')).toBe(right);
    s().setActiveLevel(third);
    expect(item(right)).toEqual(storey(third));
    expect(item(left)).toEqual(storey(ground));
  });

  it('a tile whose storey is deleted falls back to the shared storey', () => {
    const { left, right, ground, upper } = twoStoreys();
    s().focusTile(left);
    s().deleteLevel(upper);
    expect(s().model.levels[upper]).toBeUndefined();
    expect(item(right)).toEqual(storey(ground));
    expect(tileViewpoint(s(), right).levelId).toBe(ground);
  });

  it('the session and a viewspace keep each tile its storey', () => {
    const { left, right, ground, upper } = twoStoreys();
    const json = s().exportJson();
    s().setViewportLayout('2d');
    s().closeOtherTiles();
    s().loadJson(json);
    expect(item(left)).toEqual(storey(ground));
    expect(item(right)).toEqual(storey(upper));
    expect(s().activeLevelId).toBe(upper);
    const id = s().saveViewspace('Two storeys');
    s().focusTile(left);
    s().closeOtherTiles();
    s().applyViewspace(id);
    expect(item(right)).toEqual(storey(upper));
    expect(s().tiles.focusedTileId).toBe(right);
    expect(s().activeLevelId).toBe(upper); // the recalled focus mirrors
    // A stored layout keeps the storey and the live tile per canvas.
    const l = validLayout(JSON.parse(JSON.stringify(s().tiles)))!;
    expect(l.tiles[left].item.levelId).toBe(ground);
    expect(l.live?.['2d']).toBe(right);
  });

  it('only the live tile ghosts hidden elements in reveal mode', () => {
    const { left, right } = twoStoreys();
    useStore.setState({ revealHiddenInView: true });
    expect(inTile(right, useTileReveal).result.current).toBe(true);
    expect(inTile(left, useTileReveal).result.current).toBe(false);
  });

  it('the eye hides survive moving between storey tiles and clear when a tile opens another storey', () => {
    const { left, right } = twoStoreys();
    useStore.setState({ hiddenElementIds: { x: true } });
    s().focusTile(left);
    s().focusTile(right);
    expect(s().hiddenElementIds).toEqual({ x: true });
    s().splitTile(right, 'down'); // the same storey again: nothing new opened
    expect(s().hiddenElementIds).toEqual({ x: true });
    const roof = s().addLevel('Roof');
    s().setActiveLevel(roof);
    expect(s().hiddenElementIds).toEqual({});
  });
});

describe('a plan and a section side by side', () => {
  it('the section draws in its own tile while the plan tile keeps the plan', () => {
    loadDemo();
    s().setViewportLayout('2d');
    const plan = s().tiles.focusedTileId;
    const ground = s().activeLevelId;
    const sec = addSection();
    s().setActiveView(null);
    const cut = s().splitTile(plan, 'right')!;
    applyViewpoint(s, cut, { key: 'x', label: 'Section', item: { kind: 'cut', refId: sec }, viewId: sec, checked: false });
    expect(item(cut)).toEqual({ kind: 'cut', refId: sec });
    expect(s().activeViewId).toBe(sec);
    expect(item(plan)).toEqual(storey(ground));
    expect(tileSectionLine(s(), cut)).not.toBeNull();
    expect(tileSectionLine(s(), plan)).toBeNull();
    expect(inTile(cut, useTileViewId).result.current).toBe(sec);
    expect(inTile(plan, useTileViewId).result.current).toBeNull();
    // Focus the plan: the shared view leaves the section, the cut tile keeps it.
    s().focusTile(plan);
    expect(s().activeViewId).toBeNull();
    expect(tileSectionLine(s(), cut)).not.toBeNull();
    // Another section opened from the Navigator goes to the section tile.
    const sec2 = addSection();
    s().setActiveView(sec2);
    expect(s().tiles.focusedTileId).toBe(cut);
    expect(item(cut)).toEqual({ kind: 'cut', refId: sec2 });
    expect(item(plan)).toEqual(storey(ground));
  });

  it('a tile whose section is deleted turns into a plan', () => {
    loadDemo();
    s().setViewportLayout('2d');
    const plan = s().tiles.focusedTileId;
    const sec = addSection();
    s().setActiveView(sec);
    const cut = s().splitTile(plan, 'right')!; // the new tile takes the section
    applyViewpoint(s, plan, viewpointGroups(s(), s().tiles.tiles[plan])[0].entries[0]);
    expect(item(cut)).toEqual({ kind: 'cut', refId: sec });
    s().deleteView(sec);
    expect(item(cut).kind).toBe('plan');
    expect(tileSectionLine(s(), cut)).toBeNull();
  });
});

describe('3D tiles', () => {
  it('two 3D tiles keep their own 3D views; focus mirrors the applied one; display stays shared (K-20)', () => {
    loadDemo();
    s().setViewportLayout('3d');
    const a = s().tiles.focusedTileId;
    const v1 = s().addView('3d', 'One');
    const v2 = s().addView('3d', 'Two');
    s().setActiveView3d(v1);
    const b = s().splitTile(a, 'right')!;
    applyViewpoint(s, b, { key: 'x', label: 'Two', item: { kind: '3d', refId: v2 }, viewId: v2, checked: false });
    expect(item(a)).toEqual({ kind: '3d', refId: v1 });
    expect(item(b)).toEqual({ kind: '3d', refId: v2 });
    expect(s().activeView3dId).toBe(v2);
    s().focusTile(a);
    expect(s().activeView3dId).toBe(v1);
    expect(item(b)).toEqual({ kind: '3d', refId: v2 });
    expect(inTile(b, useTilePane3d).result.current).toBeNull();
  });

  it('a plain 3D capture follows the focused 3D tile', () => {
    loadDemo();
    s().setViewportLayout('3d');
    const a = s().tiles.focusedTileId;
    const v1 = s().addView('3d', 'One');
    const v2 = s().addView('3d', 'Two');
    s().setActiveView3d(v1);
    const b = s().splitTile(a, 'right')!;
    applyViewpoint(s, b, { key: 'x', label: 'Two', item: { kind: '3d', refId: v2 }, viewId: v2, checked: false });
    const camA = { position: [1, 1, 1], target: [0, 0, 0] } as unknown as ViewCamera3D;
    const camB = { position: [2, 2, 2], target: [0, 0, 0] } as unknown as ViewCamera3D;
    registerCamera3dGetter(() => camA, a);
    registerCamera3dGetter(() => camB, b);
    s().focusTile(a);
    expect(s().activeView3dId).toBe(v1);
    expect(captureCamera3d()).toBe(camA);
    s().focusTile(b);
    expect(s().activeView3dId).toBe(v2);
    expect(captureCamera3d()).toBe(camB);
  });
});

describe('HLR cache keyed safely', () => {
  const box = (w: number): MeshData => extrudeOutline([[0, 0], [w, 0], [w, 1000], [0, 1000]], [], 0, 3000)!;
  const maxX = (segs: Float32Array | null) => {
    if (!segs) return null;
    let m = -Infinity;
    for (let i = 0; i < segs.length; i += 2) m = Math.max(m, segs[i]);
    return Math.round(m);
  };

  it('two consumers of one id with different content each get their own linework', async () => {
    const one = [box(1000)];
    const two = [box(4000)];
    const a = renderHook(() => useHlrPlanSegments('line_x', one));
    const b = renderHook(() => useHlrPlanSegments('line_x', two));
    await waitFor(() => {
      expect(maxX(a.result.current)).toBe(1000);
      expect(maxX(b.result.current)).toBe(4000);
    });
  });
});
