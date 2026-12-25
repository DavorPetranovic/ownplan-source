// @vitest-environment jsdom
/**
 * Browser-test round 16, state group:
 * 1. Opening a file without a session starts from the default display state
 *    (no hidden layers, no works status, default 3D style); a file with a
 *    session gets the session's.
 * 2. A view preset made from the canvas or from a view carries the drawing
 *    scale (3D leaves it to each view).
 * 3. Place on open sheet with no free spot keeps "never stack", tells the
 *    user and leaves the drawing selected.
 * 4. The draw capture plane is mounted before a draw is armed, so the first
 *    click after arming (a handler from the unarmed render) places a point.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useEffect } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@state/store';
import { addViewPreset } from '@core/doc/ops';
import { NO_FREE_SPOT_NOTICE, freeDrawingRect, rectOffPaper } from '@core/layout/drawings';
import { newViewPresetFromScreen, placeOnOpenSheet } from '@ui/navigator/navActions';

// The draw overlay's r3f parts, stubbed for a DOM render. The capture plane
// records its props and counts its mounts.
const plane = vi.hoisted(() => ({ props: null as null | Record<string, unknown>, mounts: 0 }));
vi.mock('../src/render/scene2d/capturePlane', () => ({
  CapturePlane: (p: Record<string, unknown>) => {
    plane.props = p;
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useEffect(() => {
      plane.mounts += 1;
    }, []);
    return null;
  },
}));
vi.mock('@react-three/drei', () => ({ Line: () => null }));
vi.mock('../src/render/scene2d/planSnap', () => ({
  usePlanSnap: () => ({
    zoom: 1,
    origin: null,
    resolve: (p: [number, number]) => ({ active: p, kind: null, snapped: false }),
  }),
  SnapMarker: () => null,
  OriginMarker: () => null,
}));
vi.mock('../src/render/scene2d/useOverlayScale', () => ({ useOverlayScale: () => ({ px: (n: number) => n }) }));
vi.mock('../src/render/scene2d/context', () => ({
  ActiveContextGroup: ({ children }: { children?: unknown }) => <>{children as never}</>,
}));

import { DrawOverlay } from '../src/render/scene2d/DrawOverlay';

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const demoText = () => readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8');
const loadDemo = () => s().loadJson(demoText());

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('1. loadJson resets the display state a file does not carry', () => {
  it('a file without a session opens with no hidden layers, works status or 3D style', () => {
    loadDemo();
    const layer = Object.keys(s().model.layers)[0];
    expect(layer).toBeTruthy();
    useStore.setState({ hiddenLayerIds: { [layer]: true }, activeRenovationFilterId: 'reno-x', activeStyle3dId: 'style-x' });
    expect(JSON.parse(demoText()).session).toBeUndefined();
    loadDemo();
    expect(s().hiddenLayerIds).toEqual({});
    expect(s().activeRenovationFilterId).toBeNull();
    expect(s().activeStyle3dId).toBeNull();
  });

  it('a file with a session opens with the session hidden layers', () => {
    loadDemo();
    const layer = Object.keys(s().model.layers)[0];
    useStore.setState({ hiddenLayerIds: { [layer]: true } });
    const saved = s().exportJson();
    useStore.setState({ hiddenLayerIds: {} });
    s().loadJson(saved);
    expect(s().hiddenLayerIds).toEqual({ [layer]: true });
  });
});

describe('2. a view preset carries the drawing scale', () => {
  it('from a plan view: its scale; from a 3D view: none', () => {
    loadDemo();
    const m = structuredClone(s().model);
    const level = Object.keys(m.levels)[0];
    m.views.vp = { id: 'vp', name: 'P', kind: 'plan', levelId: level, scale: 200 } as never;
    m.views.v3 = { id: 'v3', name: '3D', kind: '3d', scale: 100 } as never;
    expect(addViewPreset(m, 'pre1', 'From plan', undefined, 'vp')).toBe(true);
    expect(m.viewPresets.pre1.settings.scale).toBe(200);
    expect(addViewPreset(m, 'pre2', 'From 3D', undefined, 'v3')).toBe(true);
    expect(m.viewPresets.pre2.settings.scale).toBeUndefined();
  });

  it('from what the canvas shows now: the working scale', () => {
    loadDemo();
    s().setViewportLayout('2d');
    const plan = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!;
    s().focusTile(plan.id);
    s().setWorkingScale(100);
    const id = newViewPresetFromScreen();
    expect(id).toBeTruthy();
    expect(s().model.viewPresets[id!].settings.scale).toBe(100);
  });
});

describe('3. Place on open sheet with no free spot', () => {
  it('the off-paper check', () => {
    const page = { width: 420, height: 297 };
    const full = freeDrawingRect([{ x: 0, y: 0, w: 420, h: 297 }], { w: 100, h: 100 }, page);
    expect(rectOffPaper(full, page)).toBe(true);
    expect(rectOffPaper(freeDrawingRect([], { w: 100, h: 100 }, page), page)).toBe(false);
  });

  it('places beside the paper, never stacked, tells the user and selects the drawing', () => {
    loadDemo();
    const level = Object.keys(s().model.levels)[0];
    const viewId = s().addView('plan', 'Plan', { levelId: level });
    const filler = s().addView('plan', 'Filler', { levelId: level });
    const sheetId = s().addSheet('A3', 'Sheet');
    s().setActiveSheet(sheetId);
    expect(s().activeSheetId).toBe(sheetId);
    // Fill the paper with one drawing frame (another view: one view is never drawn twice on a sheet).
    const m = structuredClone(s().model);
    m.sheets[sheetId].viewports.full = { id: 'full', viewId: filler, sheetRect: { x: 0, y: 0, w: 420, h: 297 } } as never;
    useStore.setState({ model: m });
    s().setNotice(null);
    expect(placeOnOpenSheet({ t: 'view', id: viewId })).toBe(true);
    const sel = s().selectedDrawing;
    expect(sel?.sheetId).toBe(sheetId);
    const r = s().model.sheets[sheetId].viewports[sel!.viewportId].sheetRect;
    expect(r.x).toBeGreaterThanOrEqual(420);
    expect(s().notice).toBe(NO_FREE_SPOT_NOTICE);
  });

  it('no notice when the drawing fits on the paper', () => {
    loadDemo();
    const level = Object.keys(s().model.levels)[0];
    const viewId = s().addView('plan', 'Plan', { levelId: level });
    const sheetId = s().addSheet('A1', 'Sheet');
    s().setActiveSheet(sheetId);
    s().setNotice(null);
    expect(placeOnOpenSheet({ t: 'view', id: viewId })).toBe(true);
    expect(s().notice).toBeNull();
  });
});

describe('4. the draw capture plane is mounted before a draw is armed', () => {
  it('a click through the unarmed handler, right after arming, places the point', () => {
    plane.props = null;
    plane.mounts = 0;
    render(<DrawOverlay />);
    expect(s().draw).toBeNull();
    expect(plane.props).not.toBeNull();
    const unarmedClick = plane.props!.onClick as (e: unknown) => void;
    const ev = (x: number, y: number) => ({
      point: { x, y, z: 0 },
      nativeEvent: { shiftKey: false, detail: 1 },
      stopPropagation: () => {},
    });
    // Unarmed: the click does nothing.
    unarmedClick(ev(0, 0));
    expect(s().draw).toBeNull();
    // Arm and click with the handler of the unarmed render (React has not
    // committed the armed render yet).
    s().startDrawWall();
    unarmedClick(ev(1000, 2000));
    expect(s().draw?.points.length).toBe(1);
    // The armed render keeps the same plane mounted.
    act(() => {});
    expect(plane.mounts).toBe(1);
  });
});
