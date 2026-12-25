// @vitest-environment jsdom
/**
 * Browser-test round 20, render group:
 * 1. A 2D fit frames the plan's reference underlays (a drawing whose content
 *    is a DXF frames the whole file, at first open and on Ctrl+').
 * 2. A camera parked for a fresh split leaves when the tile switches to
 *    another item before its canvas mounts, so a saved 3D view opens on its
 *    own camera; a load's session cameras still apply.
 * 3. The tile title menu opens on the first click right after a pick; a
 *    press and click on the open menu's own title still closes it.
 * 4. Double-clicking a section marker closes the action palette it opened.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

vi.mock('@render/Viewport2D', () => ({ Viewport2D: () => null }));
vi.mock('@render/Viewport3D', () => ({ Viewport3D: () => null }));

import { useStore } from '@state/store';
import { planFitBounds, type Reference, type SceneModel, type View } from '@core/index';
import { underlayPlanBounds } from '@core/view/extents';
import { fitBoundsOf, underlayLoading } from '@render/scene2d/ZoomExtents2D';
import { staleParked3d } from '@render/scene3d/CameraSync3D';
import { registerCamera3dGetter } from '@render/cameraBridge';
import { openSectionFromMarker } from '@render/scene2d/SectionLines2D';
import { ViewTiles } from '@ui/tiles/ViewTiles';
import type { PreparedDxf } from '@state/dxf/prepareDxf';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
/** The demo laid out as a plan over 3D split (a file opens on one 2D tile; these tests need the 3D tile). */
const loadDemoSplit = () => {
  loadDemo();
  s().setViewportLayout('split-h');
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useStore.setState(INITIAL_STATE, true);
});

const emptyModel = (): SceneModel => {
  loadDemo();
  const m = s().model;
  return { ...m, edges: {}, walls: {}, terrains: {}, annotations: {}, groups: {}, references: {} } as SceneModel;
};

const dxfRef = (id: string, placement?: Reference['placement']): Reference => ({
  id,
  name: 'SURVEY.dxf',
  kind: 'dxf',
  ...(placement ? { placement } : {}),
});

describe('1. a 2D fit frames the drawn underlays', () => {
  it('a model whose only content is a DXF frames the DXF through its placement', () => {
    const m = { ...emptyModel(), references: { r1: dxfRef('r1', { x: 1000, y: 0, scale: 2, rotation: 0 }) } };
    expect(planFitBounds(m)).toBeNull();
    const u = underlayPlanBounds(m, (id) => (id === 'r1' ? { min: [-10, -20], max: [30, 40] } : null));
    expect(u).toEqual({ minX: 980, minY: -40, maxX: 1060, maxY: 80 });
    expect(planFitBounds(m, null, u)).toEqual(u);
  });

  it('a rotated image frames its pixel frame; a hidden underlay counts for nothing', () => {
    const img: Reference = {
      id: 'i1',
      name: 'photo',
      kind: 'image',
      image: { mime: 'image/png', data: '', width: 100, height: 50 },
      placement: { x: 0, y: 0, scale: 1, rotation: 90 },
    };
    const m = { ...emptyModel(), references: { i1: img } };
    const b = underlayPlanBounds(m, () => null)!;
    expect(b.minX).toBeCloseTo(-50);
    expect(b.maxX).toBeCloseTo(0);
    expect(b.minY).toBeCloseTo(0);
    expect(b.maxY).toBeCloseTo(100);
    expect(underlayPlanBounds(m, () => null, { i1: true })).toBeNull();
  });

  it('the canvas fit adds a ready DXF to the plan extents, and waits while it is read', () => {
    loadDemo();
    const plan = planFitBounds(s().model)!;
    const far = { min: [plan.maxX + 5000, plan.maxY + 5000], max: [plan.maxX + 9000, plan.maxY + 9000] };
    useStore.setState({ model: { ...s().model, references: { ...s().model.references, r9: dxfRef('r9') } } });
    const ready = { r9: { status: 'ready' as const, prepared: { bounds: far } as unknown as PreparedDxf } };
    const fitted = fitBoundsOf(s(), ready, null)!;
    expect(fitted.maxX).toBe(plan.maxX + 9000);
    expect(fitted.minX).toBe(plan.minX);
    // A section tile frames the cut, never the plan's underlays.
    s().startSectionLine();
    s().placeSectionPoint([plan.minX, (plan.minY + plan.maxY) / 2]);
    s().placeSectionPoint([plan.maxX, (plan.minY + plan.maxY) / 2]);
    const line = Object.values(s().model.sectionLines)[0];
    expect(fitBoundsOf(s(), ready, line)!.maxX).toBeLessThan(plan.maxX + 9000);
    expect(underlayLoading(s(), {})).toBe(true);
    expect(underlayLoading(s(), ready)).toBe(false);
  });
});

const cam3d = { position: [1, 2, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number] };
const viewCam = { position: [7, 8, 9] as [number, number, number], target: [1, 1, 1] as [number, number, number] };

const withView3d = (): string => {
  loadDemoSplit();
  const v = { id: 'v3', name: 'View 3D', kind: '3d', scale: 100, camera3d: viewCam } as unknown as View;
  useStore.setState({ model: { ...s().model, views: { ...s().model.views, v3: v } } });
  return 'v3';
};
const tile3d = () => Object.values(s().tiles.tiles).find((t) => t.item.kind === '3d')!.id;

describe('2. a parked split camera belongs to the item it was captured for', () => {
  it('a fresh split keeps the source camera; picking a saved view drops it so the view camera applies', () => {
    const viewId = withView3d();
    const src = tile3d();
    registerCamera3dGetter(() => cam3d, src);
    try {
      const nt = s().splitTile(src, 'right')!;
      expect(s().pendingTileCameras[nt]?.camera3d).toEqual(cam3d);
      s().showInTile(nt, { kind: '3d', refId: viewId });
      expect(s().tiles.tiles[nt].item).toEqual({ kind: '3d', refId: viewId });
      expect(s().pendingTileCameras[nt]?.camera3d).toBeUndefined();
    } finally {
      registerCamera3dGetter(null, src);
    }
  });

  it('a load parks session cameras after laying out the tiles, so they stay', () => {
    const viewId = withView3d();
    const id = tile3d();
    const layout = { ...s().tiles, tiles: { ...s().tiles.tiles, [id]: { ...s().tiles.tiles[id], item: { kind: '3d' as const, refId: viewId } } } };
    expect(s().applyTileLayout(layout, { [id]: { camera3d: cam3d } })).toBe(true);
    expect(s().pendingTileCameras[id]?.camera3d).toEqual(cam3d);
  });

  it('staleParked3d names only tiles whose item changed', () => {
    loadDemoSplit();
    const l = s().tiles;
    const id = tile3d();
    const next = { ...l, tiles: { ...l.tiles, [id]: { ...l.tiles[id], item: { kind: '3d' as const, refId: 'v3' } } } };
    expect(staleParked3d(l, next, { [id]: { camera3d: cam3d } })).toEqual([id]);
    expect(staleParked3d(l, l, { [id]: { camera3d: cam3d } })).toEqual([]);
  });
});

describe('3. the tile title menu opens on the first click', () => {
  const title = (id: string) => document.querySelector(`[data-tile="${id}"] .vt-vpsel`) as HTMLButtonElement;
  const menu = () => document.querySelector('[role="menu"]');

  it('right after a pick, one click on the title opens the menu again', () => {
    loadDemoSplit();
    render(<ViewTiles />);
    const id = tile3d();
    fireEvent.mouseDown(title(id));
    fireEvent.click(title(id));
    expect(menu()).not.toBeNull();
    const item = menu()!.querySelector('button') as HTMLButtonElement;
    fireEvent.mouseDown(item);
    act(() => item.click());
    expect(menu()).toBeNull();
    const t = title(id);
    fireEvent.mouseDown(t);
    fireEvent.click(t);
    expect(menu()).not.toBeNull();
  });

  it('a press and click on the open menu\'s own title closes it and leaves it closed', () => {
    loadDemoSplit();
    render(<ViewTiles />);
    const id = tile3d();
    fireEvent.click(title(id));
    expect(menu()).not.toBeNull();
    fireEvent.mouseDown(title(id));
    fireEvent.click(title(id));
    expect(menu()).toBeNull();
  });
});

describe('4. section marker double-click', () => {
  it('opens the section and closes the action palette', () => {
    loadDemo();
    s().startSectionLine();
    s().placeSectionPoint([0, 2000]);
    s().placeSectionPoint([8000, 2000]);
    s().clearSelection();
    const line = Object.values(s().model.sectionLines).pop();
    expect(line).toBeTruthy();
    s().openPalette({ kind: 'sectionLine', id: line!.id }, 10, 10);
    expect(s().palette).not.toBeNull();
    openSectionFromMarker(line!);
    expect(s().palette).toBeNull();
    expect(s().activeViewId).toBe(line!.viewId);
  });
});
