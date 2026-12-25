// @vitest-environment jsdom
/**
 * Browser-test round 16, review of the fixes:
 * 1. The always-mounted draw capture plane stays inert while no draw is armed:
 *    an idle click or move never stops propagation (box selection, hover
 *    picking and the elements behind still get it) and never touches the store.
 * 2. A preset made from what the canvas shows takes the browser default scale
 *    only on a plan canvas: a sheet tile with no working scale gives none.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@state/store';
import { newViewPresetFromScreen } from '@ui/navigator/navActions';

const plane = vi.hoisted(() => ({ props: null as null | Record<string, unknown> }));
vi.mock('../src/render/scene2d/capturePlane', () => ({
  CapturePlane: (p: Record<string, unknown>) => {
    plane.props = p;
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

const INITIAL_STATE = useStore.getState();
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(__dirname, '..', 'examples', 'demo.json'), 'utf8'));

afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

describe('1. the idle draw capture plane lets every event through', () => {
  it('an idle click or move never stops propagation and changes nothing', () => {
    plane.props = null;
    render(<DrawOverlay />);
    expect(s().draw).toBeNull();
    const stop = vi.fn();
    const ev = { point: { x: 5, y: 5, z: 0 }, nativeEvent: { shiftKey: false, detail: 1 }, stopPropagation: stop };
    const before = s();
    (plane.props!.onPointerMove as (e: unknown) => void)(ev);
    (plane.props!.onClick as (e: unknown) => void)(ev);
    expect(stop).not.toHaveBeenCalled();
    expect(s()).toBe(before);
    // The plane carries no press handler, so a box selection's press is never taken.
    expect(plane.props!.onPointerDown).toBeUndefined();
    // Armed, the same click is the draw tool's.
    s().startDrawWall();
    (plane.props!.onClick as (e: unknown) => void)(ev);
    expect(stop).toHaveBeenCalled();
    expect(s().draw?.points.length).toBe(1);
  });
});

describe('2. a preset from the canvas takes the default scale only on a plan', () => {
  it('a focused sheet tile with no working scale gives no scale', () => {
    loadDemo();
    const sheetId = s().addSheet('A3', 'Sheet');
    s().setActiveSheet(sheetId);
    const focused = s().tiles.tiles[s().tiles.focusedTileId];
    expect(focused?.item.kind).toBe('sheet');
    useStore.setState({ workingScale: null });
    const id = newViewPresetFromScreen();
    expect(id).toBeTruthy();
    expect(s().model.viewPresets[id!].settings.scale).toBeUndefined();
  });
});
