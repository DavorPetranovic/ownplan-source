// @vitest-environment jsdom
/**
 * Fix round 5, cameras group:
 * 1. a save taken while a tile's canvas has not registered its camera yet
 *    (right after a load) keeps the camera parked for that tile, and a plain
 *    capture never reads another tile's camera for the preferred one;
 * 2. a camera only carries over between items of one coordinate space: a
 *    tile going from a cut to a plan frames the plan, and a camera still
 *    parked for a cut leaves when the tile takes a plan;
 * 3. a section tile that opens with a known camera keeps it (the section's
 *    auto-fit stands down);
 * 7. at the tile limit the split buttons say why they are off.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { modelPlanBounds } from '@core/index';
import { useStore } from '@state/store';
import { captureSessionCameras, captureTileCameras } from '@state/slices/spaces';
import { primaryTile } from '@state/tileLayout';
import {
  captureCamera,
  planFitCamera,
  registerCameraGetter,
  setCameraPreference,
  takeSectionCameraHanded,
} from '@render/cameraBridge';
import { TileIdContext } from '@render/tileContext';
import { splitTitle } from '@ui/tiles/TileChrome';

// A stand-in for the r3f canvas state the camera sync reads.
const three: {
  camera: THREE.Camera;
  controls: { target: THREE.Vector3; update: () => void } | null;
  invalidate: () => void;
  size: { width: number; height: number };
} = {
  camera: new THREE.OrthographicCamera(),
  controls: null,
  invalidate: () => {},
  size: { width: 800, height: 600 },
};
const listeners = new Set<() => void>();
const setThree = (patch: Partial<typeof three>) => {
  Object.assign(three, patch);
  listeners.forEach((l) => l());
};
vi.mock('@react-three/fiber', async () => {
  const React = await import('react');
  return {
    useFrame: () => {},
    useThree: <T,>(sel: (s: typeof three) => T): T => {
      const [, force] = React.useReducer((n: number) => n + 1, 0);
      React.useEffect(() => {
        listeners.add(force);
        return () => {
          listeners.delete(force);
        };
      }, []);
      return sel(three);
    },
  };
});
const { CameraSync, initialPlanCamera } = await import('@render/scene2d/CameraSync');

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const registered: string[] = [];
afterEach(() => {
  cleanup();
  for (const id of registered.splice(0)) registerCameraGetter(null, id);
  registerCameraGetter(null);
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const controlsAt = (x: number, y: number) => ({ target: new THREE.Vector3(x, y, 0), update: () => {} });
const planTileId = () => Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;

/** A section line + view across the demo model; returns the view id. */
const addSection = (): string => {
  s().startSectionLine();
  s().placeSectionPoint([0, 2000]);
  s().placeSectionPoint([8000, 2000]);
  const line = Object.values(s().model.sectionLines).pop()!;
  return line.viewId!;
};

const SECTION_CAM = { x: 21242.9, y: 25880, zoom: 0.00994 };
const PLAN_CAM = { x: 15343.3, y: 566.7, zoom: 0.00614 };

describe('a save right after a load (no canvas registered yet)', () => {
  it('keeps the cameras parked for tiles whose canvases have not registered', () => {
    loadDemo();
    // The default opens one 2D tile: build the plan + 3D split this test needs.
    s().setViewportLayout('split-h');
    const plan = planTileId();
    const three3d = Object.values(s().tiles.tiles).find((t) => t.item.kind === '3d')!.id;
    const cam3d = { position: [1, 2, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number] };
    s().applyTileLayout(s().tiles, { [plan]: { camera: PLAN_CAM }, [three3d]: { camera3d: cam3d } });
    // No getters are registered: the parked cameras still serialize.
    expect(captureTileCameras(s().tiles, s().pendingTileCameras)).toEqual({
      [plan]: { camera: PLAN_CAM },
      [three3d]: { camera3d: cam3d },
    });
    const saved = JSON.parse(s().exportJson());
    expect(saved.session.tiles.cameras[plan]).toEqual({ camera: PLAN_CAM });
    expect(saved.session.tiles.cameras[three3d]).toEqual({ camera3d: cam3d });
    expect(saved.session.camera).toEqual(PLAN_CAM);
  });

  it('a live getter wins over the parked camera', () => {
    loadDemo();
    const plan = planTileId();
    s().applyTileLayout(s().tiles, { [plan]: { camera: PLAN_CAM } });
    registerCameraGetter(() => ({ x: 1, y: 2, zoom: 3 }), plan);
    registered.push(plan);
    expect(captureTileCameras(s().tiles, s().pendingTileCameras)[plan]).toEqual({ camera: { x: 1, y: 2, zoom: 3 } });
  });

  it("never reads another tile's camera for the preferred tile", () => {
    loadDemo();
    const plan = planTileId();
    registerCameraGetter(() => SECTION_CAM, 'tile_other_cut');
    registered.push('tile_other_cut');
    setCameraPreference(plan, null);
    expect(captureCamera()).toBeNull();
    // The session camera then falls back to the plan tile's parked camera.
    s().applyTileLayout(s().tiles, { [plan]: { camera: PLAN_CAM } });
    setCameraPreference(primaryTile(s().tiles, '2d'), null);
    expect(captureSessionCameras(s()).camera2d).toEqual(PLAN_CAM);
  });
});

describe('cameras and coordinate spaces', () => {
  it('splitting a cut tile parks its camera; switching the new tile to a plan drops it', () => {
    loadDemo();
    const viewId = addSection();
    const src = planTileId();
    s().showInTile(src, { kind: 'cut', refId: viewId });
    registerCameraGetter(() => SECTION_CAM, src);
    registered.push(src);
    const nt = s().splitTile(src, 'right')!;
    expect(s().pendingTileCameras[nt]?.camera).toEqual(SECTION_CAM);
    s().showInTile(nt, { kind: 'plan', refId: null, levelId: s().activeLevelId });
    expect(s().pendingTileCameras[nt]?.camera).toBeUndefined();
  });

  it('a tile going from a cut to a plan frames the plan instead of keeping the section camera', () => {
    loadDemo();
    const viewId = addSection();
    const plan = planTileId();
    // A second tile takes the focus, so the first keeps its own item.
    const other = s().splitTile(plan, 'right')!;
    expect(primaryTile(s().tiles, '2d')).toBe(other);
    s().showInTile(plan, { kind: 'cut', refId: viewId });
    useStore.setState({ pendingTileCameras: { [plan]: { camera: SECTION_CAM } } });
    const camera = new THREE.OrthographicCamera();
    setThree({ camera, controls: controlsAt(0, 0), size: { width: 800, height: 600 } });
    render(
      <TileIdContext.Provider value={plan}>
        <CameraSync initial={initialPlanCamera(s(), plan)} />
      </TileIdContext.Provider>,
    );
    expect(three.controls!.target.x).toBeCloseTo(SECTION_CAM.x);
    // Opened on a section with a known camera: the section fit stands down once.
    expect(takeSectionCameraHanded(camera)).toBe(true);
    expect(takeSectionCameraHanded(camera)).toBe(false);
    act(() => s().showInTile(plan, { kind: 'plan', refId: null, levelId: s().activeLevelId }));
    const fit = planFitCamera(modelPlanBounds(s().model), { width: 800, height: 600 })!;
    expect(three.controls!.target.x).toBeCloseTo(fit.x);
    expect(three.controls!.target.y).toBeCloseTo(fit.y);
    expect(camera.zoom).toBeCloseTo(fit.zoom);
  });

  it('a plan tile visiting a section comes back to its own plan camera', () => {
    loadDemo();
    const viewId = addSection();
    const plan = planTileId();
    s().splitTile(plan, 'right');
    useStore.setState({ pendingTileCameras: { [plan]: { camera: PLAN_CAM } } });
    const camera = new THREE.OrthographicCamera();
    setThree({ camera, controls: controlsAt(0, 0), size: { width: 800, height: 600 } });
    render(
      <TileIdContext.Provider value={plan}>
        <CameraSync initial={initialPlanCamera(s(), plan)} />
      </TileIdContext.Provider>,
    );
    expect(takeSectionCameraHanded(camera)).toBe(false);
    act(() => s().showInTile(plan, { kind: 'cut', refId: viewId }));
    // The section fit (SectionView2D) moves the camera into section coordinates.
    act(() => {
      three.controls!.target.set(SECTION_CAM.x, SECTION_CAM.y, 0);
      (camera as THREE.OrthographicCamera).zoom = SECTION_CAM.zoom;
    });
    act(() => s().showInTile(plan, { kind: 'plan', refId: null, levelId: s().activeLevelId }));
    expect(three.controls!.target.x).toBeCloseTo(PLAN_CAM.x);
    expect(camera.zoom).toBeCloseTo(PLAN_CAM.zoom);
  });
});

describe('split buttons at the tile limit', () => {
  it('say why they are off', () => {
    expect(splitTitle('right', false)).toBe('Split right');
    expect(splitTitle('right', true)).toBe('Split right (six tiles at most: close one first)');
    expect(splitTitle('down', true)).toBe('Split down (six tiles at most: close one first)');
  });
});
