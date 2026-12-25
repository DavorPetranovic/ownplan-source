// @vitest-environment jsdom
/**
 * Fix round 3, render group:
 * 1. a demand-frameloop canvas asks for a frame again AFTER React committed
 *    the re-render a store change caused (the first invalidate, from the
 *    store subscription, can be spent on a frame that still shows the old
 *    scene: a section marker placed in a tile stayed invisible there);
 * 2. a plan canvas starts on its orthographic camera at the camera it is
 *    about to take (parked, session, view, or the model fit), and the fit
 *    zoom lands before the controls exist, so the first frame shows the model;
 * 3. two tiles side by side in a 1600 px window keep their split buttons.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { modelPlanBounds } from '@core/index';
import { useStore } from '@state/store';
import { planFitCamera } from '@render/cameraBridge';
import { TileIdContext } from '@render/tileContext';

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
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));
const { InvalidateOnStore } = await import('@render/InvalidateOnStore');
const { CameraSync, initialPlanCamera } = await import('@render/scene2d/CameraSync');

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

describe('a store change repaints a demand canvas after the commit', () => {
  it('invalidates again once the components reading the change have committed', () => {
    const log: string[] = [];
    three.invalidate = () => log.push('invalidate');
    // Stands in for a renderer that writes three objects in a layout effect
    // (drei Line's points), outside what r3f's reconciler sees.
    const Marker = () => {
      const n = useStore((st) => Object.keys(st.model.sectionLines).length);
      log.push(`render ${n}`);
      useLayoutEffect(() => {
        log.push(`commit ${n}`);
      }, [n]);
      return null;
    };
    render(
      <>
        <InvalidateOnStore />
        <Marker />
      </>,
    );
    log.length = 0;
    act(() => {
      s().startSectionLine();
      s().placeSectionPoint([0, 0]);
      s().placeSectionPoint([5000, 0]);
    });
    // The frame must be asked for in the commit that shows the marker (a
    // commit is atomic, so no frame can be drawn between its layout effects);
    // the subscription's invalidates all come before React renders it.
    const rendered = log.indexOf('render 1');
    expect(rendered).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('commit 1')).toBeGreaterThan(rendered);
    expect(log.slice(rendered + 1)).toContain('invalidate');
  });
});

describe('a plan canvas starts on the camera it is about to take', () => {
  it('takes a parked tile camera first', () => {
    loadDemo();
    const tileId = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
    useStore.setState({ pendingTileCameras: { [tileId]: { camera: { x: 10, y: 20, zoom: 0.4 } } } });
    expect(initialPlanCamera(s(), tileId)).toEqual({ x: 10, y: 20, zoom: 0.4 });
  });

  it('takes the shared session camera only in the primary 2D tile', () => {
    loadDemo();
    const tileId = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
    useStore.setState({ pendingCamera2d: { x: 7, y: 8, zoom: 0.2 } });
    expect(initialPlanCamera(s(), tileId)).toEqual({ x: 7, y: 8, zoom: 0.2 });
    expect(initialPlanCamera(s(), 'not-the-primary').zoom).not.toBe(0.2);
  });

  it('with no camera known, starts at the model centre and fits the zoom on mount, before the controls exist', () => {
    loadDemo();
    const tileId = Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;
    useStore.setState({ pendingCamera2d: null, pendingTileCameras: {} });
    const initial = initialPlanCamera(s(), tileId);
    const b = modelPlanBounds(s().model)!;
    expect(initial).toEqual({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, zoom: null });

    const camera = new THREE.OrthographicCamera();
    camera.position.set(initial.x, initial.y, 100);
    camera.zoom = 0.07;
    Object.assign(three, { camera, controls: null, invalidate: () => {}, size: { width: 800, height: 600 } });
    render(
      <TileIdContext.Provider value={tileId}>
        <CameraSync initial={initial} />
      </TileIdContext.Provider>,
    );
    const fit = planFitCamera(b, { width: 800, height: 600 })!;
    expect(camera.zoom).toBeCloseTo(fit.zoom);
    expect(camera.position.x).toBeCloseTo(fit.x);
    expect(camera.position.y).toBeCloseTo(fit.y);
  });
});

describe('split buttons on half-width tiles', () => {
  it('hides them only on a tile narrower than about 300 px', () => {
    const css = readFileSync(join(ROOT, 'src', 'ui', 'tiles', 'tiles.css'), 'utf8');
    const rule = /@container vt \(max-width: (\d+)px\) \{\s*\.vt-tov:not\(:hover\):not\(:focus-within\) \.vt-split/.exec(css);
    expect(rule).not.toBeNull();
    // Two tiles side by side in a 1600 px window are about 460 px wide each.
    expect(Number(rule![1])).toBeLessThanOrEqual(300);
  });
});
