// @vitest-environment jsdom
/**
 * Fix round 2, cameras group:
 * 1. a plan or 3D canvas with no camera handed to it frames the model, and
 *    keeps that camera when drei rebuilds its controls for the new default
 *    camera (the rebuilt controls start from the `target` prop);
 * 2. a parked tile camera leaves `pendingTileCameras` once applied;
 * 3. closing a sheet brings its tile back to the plan it showed before;
 * 4. Escape closes the Tab candidate list and nothing else;
 * 5. a dragged divider keeps each tile at least MIN_TILE_PX wide.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { modelPlanBounds } from '@core/index';
import { useStore } from '@state/store';
import { dragSizes, minTileShare, MIN_TILE_PX, type TileItem } from '@state/tileLayout';
import { modelBox3, orbitFitCamera, planFitCamera } from '@render/cameraBridge';
import { escapeClosesPickList } from '@render/scene2d/pickListKeys';
import { TileIdContext } from '@render/tileContext';
import { viewpointGroups, applyViewpoint } from '@ui/tiles/tileModel';

// A stand-in for the r3f canvas state the camera syncs read.
const three: {
  camera: THREE.Camera;
  controls: { target: THREE.Vector3; update: () => void } | null;
  invalidate: () => void;
  size: { width: number; height: number };
  scene: THREE.Scene;
} = {
  camera: new THREE.OrthographicCamera(),
  controls: null,
  invalidate: () => {},
  size: { width: 800, height: 600 },
  scene: new THREE.Scene(),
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
const { CameraSync } = await import('@render/scene2d/CameraSync');
const { CameraSync3D } = await import('@render/scene3d/CameraSync3D');

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});

const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
/** Controls as drei builds them: the target starts at the `target` prop. */
const controlsAt = (x: number, y: number, z: number) => ({ target: new THREE.Vector3(x, y, z), update: () => {} });

describe('a plan canvas with no camera handed to it', () => {
  it('frames the model, and keeps the frame when the controls are rebuilt', () => {
    loadDemo();
    const tileId = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
    const camera = new THREE.OrthographicCamera();
    setThree({ camera, controls: controlsAt(4000, 3000, 0), size: { width: 800, height: 600 } });
    render(
      <TileIdContext.Provider value={tileId}>
        <CameraSync />
      </TileIdContext.Provider>,
    );
    const fit = planFitCamera(modelPlanBounds(s().model), { width: 800, height: 600 })!;
    expect(three.controls!.target.x).toBeCloseTo(fit.x);
    expect(camera.zoom).toBeCloseTo(fit.zoom);
    // drei builds new MapControls once the OrthographicCamera is the default:
    // they start at the prop target again.
    act(() => setThree({ controls: controlsAt(4000, 3000, 0) }));
    expect(three.controls!.target.x).toBeCloseTo(fit.x);
    expect(three.controls!.target.y).toBeCloseTo(fit.y);
    expect(camera.position.x).toBeCloseTo(fit.x);
  });

  it('applies a parked tile camera and removes it from pendingTileCameras', () => {
    loadDemo();
    const tileId = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
    useStore.setState({ pendingTileCameras: { [tileId]: { camera: { x: 123, y: 456, zoom: 0.5 } } } });
    const camera = new THREE.OrthographicCamera();
    setThree({ camera, controls: controlsAt(4000, 3000, 0), size: { width: 800, height: 600 } });
    render(
      <TileIdContext.Provider value={tileId}>
        <CameraSync />
      </TileIdContext.Provider>,
    );
    expect(three.controls!.target.x).toBe(123);
    expect(camera.zoom).toBe(0.5);
    expect(s().pendingTileCameras[tileId]).toBeUndefined();
    act(() => setThree({ controls: controlsAt(4000, 3000, 0) }));
    expect(three.controls!.target.y).toBe(456);
  });

  it('a session camera applied over the view camera survives the controls rebuild', () => {
    loadDemo();
    const viewId = s().saveCurrentView({ x: 1, y: 2, zoom: 0.3 });
    s().setActiveView(viewId);
    useStore.setState({ pendingCamera2d: { x: 500, y: 600, zoom: 0.9 } });
    const camera = new THREE.OrthographicCamera();
    setThree({ camera, controls: controlsAt(4000, 3000, 0), size: { width: 800, height: 600 } });
    render(<CameraSync />);
    expect(three.controls!.target.x).toBe(500);
    // The rebuilt controls must not take the view's camera again.
    act(() => setThree({ controls: controlsAt(4000, 3000, 0) }));
    expect(three.controls!.target.x).toBe(500);
    expect(camera.zoom).toBe(0.9);
    // A later switch to the view still applies its camera.
    act(() => s().setActiveView(null));
    act(() => s().setActiveView(viewId));
    expect(three.controls!.target.x).toBe(1);
  });
});

describe('the lens of a 3D view', () => {
  it('stays behind with its view', () => {
    loadDemo();
    const plain = s().saveCurrentView3d({ position: [1, 2, 3], target: [4, 5, 6] });
    const tele = s().saveCurrentView3d({ position: [9000, -9000, 3000], target: [0, 0, 0], fov: 12, shift: 0.4 });
    s().updateView(plain, { camera3d: undefined });
    s().setViewportLayout('split-h');
    const tileId = Object.values(s().tiles.tiles).find((t) => t.item.kind === '3d')!.id;
    const camera = new THREE.PerspectiveCamera(45, 4 / 3);
    setThree({ camera, controls: controlsAt(0, 0, 0), size: { width: 800, height: 600 } });
    render(
      <TileIdContext.Provider value={tileId}>
        <CameraSync3D />
      </TileIdContext.Provider>,
    );
    const lens = () => [camera.fov, camera.view?.enabled ? -camera.view.offsetY : 0];
    const show = (refId: string | null) => act(() => s().showInTile(tileId, { kind: '3d', refId } as TileItem));
    show(tele);
    expect(lens()).toEqual([12, 0.4]);
    const eye = camera.position.clone();
    // The plain 3D view, then a view that saves no camera: the pose stays, the standard lens comes back.
    show(null);
    expect(lens()).toEqual([45, 0]);
    expect(camera.position.equals(eye)).toBe(true);
    show(tele);
    show(plain);
    expect(lens()).toEqual([45, 0]);
  });
});

describe('a 3D canvas with no camera handed to it', () => {
  it('frames the model from the default direction', () => {
    loadDemo();
    // The default opens on one plan tile: build the plan + 3D split explicitly.
    s().setViewportLayout('split-h');
    const tileId = Object.values(s().tiles.tiles).find((t) => t.item.kind === '3d')!.id;
    const camera = new THREE.PerspectiveCamera(45, 4 / 3, 10, 100000);
    camera.position.set(12000, -12000, 9000);
    setThree({ camera, controls: controlsAt(4000, 3000, 1500), size: { width: 800, height: 600 } });
    render(
      <TileIdContext.Provider value={tileId}>
        <CameraSync3D />
      </TileIdContext.Provider>,
    );
    const box = modelBox3(s().model)!;
    expect(three.controls!.target.x).toBeCloseTo((box.min[0] + box.max[0]) / 2);
    expect(three.controls!.target.z).toBeCloseTo((box.min[2] + box.max[2]) / 2);
    expect(camera.position.x).not.toBe(12000);
  });

  it('orbitFitCamera keeps the view direction and backs off to hold the box', () => {
    const cam = orbitFitCamera({ min: [0, 0, 0], max: [1000, 1000, 1000] }, [1, -1, 1], 45, 1)!;
    expect(cam.target).toEqual([500, 500, 500]);
    const d = cam.position.map((v, i) => v - cam.target[i]);
    expect(d[0]).toBeCloseTo(-d[1]);
    expect(d[0]).toBeCloseTo(d[2]);
    expect(Math.hypot(...d)).toBeGreaterThan(866);
  });
});

describe('closing a sheet', () => {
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
  const storey = (levelId: string): TileItem => ({ kind: 'plan', refId: null, levelId });

  it('brings the tile back on the storey it showed before the sheet (Esc / Close Sheet)', () => {
    const { right, ground, upper } = twoStoreys();
    s().addSheet('A1', 'Plans');
    expect(s().activeLevelId).toBe(ground);
    s().setActiveSheet(null);
    expect(s().tiles.tiles[right].item).toEqual(storey(upper));
    expect(s().activeLevelId).toBe(upper);
  });

  it('a second sheet in the same tile still closes back to the plan before the first', () => {
    const { right, upper } = twoStoreys();
    s().addSheet('A1', 'Plans');
    s().addSheet('A1', 'Sections');
    expect(s().tiles.tiles[right].item.kind).toBe('sheet');
    s().setActiveSheet(null);
    expect(s().tiles.tiles[right].item).toEqual(storey(upper));
  });
});

describe('Escape and the Tab candidate list', () => {
  const hover = (listVisible: boolean) =>
    ({ candidates: [{ kind: 'edge', id: 'e1' }], index: 0, screen: [0, 0], listVisible }) as unknown as NonNullable<
      ReturnType<typeof s>['hover']
    >;
  it('closes an open list and keeps the pre-highlight', () => {
    const next = escapeClosesPickList(hover(true), 'Escape');
    expect(next?.listVisible).toBe(false);
    expect(next?.candidates).toHaveLength(1);
  });
  it('leaves Escape to the other handlers when no list shows', () => {
    expect(escapeClosesPickList(hover(false), 'Escape')).toBeNull();
    expect(escapeClosesPickList(null, 'Escape')).toBeNull();
    expect(escapeClosesPickList(hover(true), 'Tab')).toBeNull();
  });
  it('a capture-phase Escape with the list open closes it and keeps the selection', () => {
    loadDemo();
    const tileId = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
    const edge = Object.keys(s().model.edges)[0];
    useStore.setState({ hover: hover(true), selectedEdgeIds: [edge] });
    // PickOverlay registers the listener; mount it with a stub plane.
    return import('@render/scene2d/PickOverlay').then(({ PickOverlay }) => {
      setThree({ camera: new THREE.OrthographicCamera() });
      render(
        <TileIdContext.Provider value={tileId}>
          <PickOverlay />
        </TileIdContext.Provider>,
      );
      const later = vi.fn();
      window.addEventListener('keydown', later);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      window.removeEventListener('keydown', later);
      expect(s().hover?.listVisible).toBe(false);
      expect(s().selectedEdgeIds).toEqual([edge]);
      expect(later).not.toHaveBeenCalled();
    });
  });
});

describe('dragging a tile divider', () => {
  it('keeps each tile at least MIN_TILE_PX wide in a short split', () => {
    const splitPx = 460;
    const min = minTileShare(splitPx);
    expect(min * splitPx).toBeCloseTo(MIN_TILE_PX);
    const box = { x: 0.5, y: 0, w: 0.5, h: 1 };
    expect(dragSizes([0.5, 0.5], 0, box, 'row', 0.5, min)[0]).toBeCloseTo(min);
    expect(dragSizes([0.5, 0.5], 0, box, 'row', 1, min)[1]).toBeCloseTo(min);
  });
  it('keeps the share minimum in a long split and the middle when both cannot fit', () => {
    expect(minTileShare(4000)).toBe(0.08);
    const box = { x: 0, y: 0, w: 1, h: 1 };
    expect(dragSizes([0.5, 0.5], 0, box, 'row', 0, minTileShare(200))).toEqual([0.5, 0.5]);
  });
});
