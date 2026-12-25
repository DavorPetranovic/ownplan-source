// @vitest-environment jsdom
/**
 * Fix round 5, review follow-ups:
 * 1. a section canvas handed a known camera keeps it when drei builds its
 *    controls again (the section fit stood down once; it must not fit on the
 *    next controls instance);
 * 2. a sheet template opens framed on its paper page, even when empty.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { cleanup, render, act } from '@testing-library/react';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAPER_SIZES_MM } from '@core/index';
import { useStore } from '@state/store';
import { markSectionCameraHanded } from '@render/cameraBridge';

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
const { CameraFit } = await import('@render/scene2d/SectionView2D');
const { initialPlanCamera } = await import('@render/scene2d/CameraSync');

const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();
const controlsAt = (x: number, y: number) => ({ target: new THREE.Vector3(x, y, 0), update: () => {} });

describe('section fit and a controls rebuild', () => {
  it('a handed section camera survives the next controls instance', () => {
    useStore.setState({ activeViewId: null });
    const camera = new THREE.OrthographicCamera();
    camera.zoom = 0.5;
    setThree({ camera, controls: controlsAt(111, 222), size: { width: 800, height: 600 } });
    markSectionCameraHanded(camera, true);
    const bounds = { hMin: 0, hMax: 10000, vMin: 0, vMax: 5000 };
    render(<CameraFit lineId="line_a" bounds={bounds} />);
    expect(three.controls!.target.x).toBe(111);
    // drei builds the controls again; CameraSync puts the handed camera on them.
    act(() => setThree({ controls: controlsAt(111, 222) }));
    expect(three.controls!.target.x).toBe(111);
    expect(camera.zoom).toBe(0.5);
  });

  it('a fitted section is fitted again on a new controls instance', () => {
    useStore.setState({ activeViewId: null });
    const camera = new THREE.OrthographicCamera();
    setThree({ camera, controls: controlsAt(0, 0), size: { width: 800, height: 600 } });
    const bounds = { hMin: 0, hMax: 10000, vMin: 0, vMax: 5000 };
    render(<CameraFit lineId="line_b" bounds={bounds} />);
    expect(three.controls!.target.x).toBe(5000);
    act(() => setThree({ controls: controlsAt(0, 0) }));
    expect(three.controls!.target.x).toBe(5000);
  });
});

describe('a sheet template opens on its page', () => {
  it('an empty template centres on the page and leaves the zoom to the fit', () => {
    let id = '';
    act(() => {
      id = s().addMasterSpace('A1');
    });
    if (s().activeSpaceId !== id) act(() => s().switchSpace(id));
    expect(s().spaces[s().activeSpaceId]?.master).toEqual({ size: 'A1' });
    const page = PAPER_SIZES_MM.A1;
    const init = initialPlanCamera(s(), null);
    expect(init).toEqual({ x: page.width / 2, y: page.height / 2, zoom: null });
  });
});
