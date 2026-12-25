// @vitest-environment jsdom
/**
 * Review round 29, render group: Ctrl+' in a section (cut) tile frames the
 * section's own drawn extent (its h/v coordinates, the bounds SectionView2D
 * frames on first open), never the plan's XY extent.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render } from '@testing-library/react';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildSectionScene, planFitBounds } from '@core/index';
import { useStore } from '@state/store';
import { requestFit } from '@render/fitRequest';
import { TileIdContext } from '@render/tileContext';

type Controls = THREE.EventDispatcher<{ start: object }> & { target: THREE.Vector3; update: () => void };
const three: {
  camera: THREE.OrthographicCamera;
  controls: Controls | null;
  invalidate: () => void;
  size: { width: number; height: number };
  gl: { domElement: HTMLElement };
} = {
  camera: new THREE.OrthographicCamera(),
  controls: null,
  invalidate: () => {},
  size: { width: 800, height: 600 },
  gl: { domElement: document.createElement('canvas') },
};
vi.mock('@react-three/fiber', () => ({
  useFrame: () => {},
  useThree: <T,>(sel: (s: typeof three) => T): T => sel(three),
}));
const { ZoomExtents2D, fitBoundsOf, sectionFitBounds } = await import('@render/scene2d/ZoomExtents2D');
const { initialPlanCamera } = await import('@render/scene2d/CameraSync');

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
afterEach(() => {
  cleanup();
  useStore.setState(INITIAL_STATE, true);
});
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));

/** The demo with a section cut across the middle of its plan, shown in a tile. */
const openSection = () => {
  loadDemo();
  const plan = planFitBounds(s().model)!;
  const y = (plan.minY + plan.maxY) / 2;
  act(() => {
    s().startSectionLine();
    s().placeSectionPoint([plan.minX, y]);
    s().placeSectionPoint([plan.maxX, y]);
  });
  const line = Object.values(s().model.sectionLines)[0];
  act(() => s().setActiveView(line.viewId));
  const tileId = Object.keys(s().tiles.tiles).find((id) => s().tiles.tiles[id].item.kind === 'cut')!;
  return { plan, line, tileId };
};

describe("Ctrl+' in a section tile", () => {
  it('fits the section bounds in section coordinates, not the plan extent', () => {
    const { plan, line } = openSection();
    const b = buildSectionScene(s().model, line, s().hiddenLayerIds).bounds!;
    expect(b).toBeTruthy();
    const fit = fitBoundsOf(s(), {}, line)!;
    expect(fit).toEqual({ minX: b.hMin, minY: b.vMin, maxX: b.hMax, maxY: b.vMax });
    expect(sectionFitBounds(s().model, line, s().hiddenLayerIds)).toEqual(fit);
    // The section's vertical range is its height, nothing like the plan's Y span.
    expect(fit.minY).not.toBeCloseTo(plan.minY);
  });

  it('frames the whole section after a pan away', () => {
    const { line, tileId } = openSection();
    useStore.setState({ pendingCamera2d: null, pendingTileCameras: {} });
    three.camera = new THREE.OrthographicCamera();
    three.camera.position.set(0, 0, 100);
    three.controls = Object.assign(new THREE.EventDispatcher<{ start: object }>(), {
      target: new THREE.Vector3(),
      update: () => {},
    });
    render(
      <TileIdContext.Provider value={tileId}>
        <ZoomExtents2D />
      </TileIdContext.Provider>,
    );
    // Panned far away.
    three.camera.position.set(9e6, 9e6, 100);
    three.controls.target.set(9e6, 9e6, 0);
    three.camera.zoom = 5;
    act(() => requestFit('2d', tileId));
    const b = buildSectionScene(s().model, line, s().hiddenLayerIds).bounds!;
    expect(three.controls.target.x).toBeCloseTo((b.hMin + b.hMax) / 2);
    expect(three.controls.target.y).toBeCloseTo((b.vMin + b.vMax) / 2);
    // The whole section fits the 800 x 600 canvas.
    const z = three.camera.zoom;
    expect((b.hMax - b.hMin) * z).toBeLessThanOrEqual(800);
    expect((b.vMax - b.vMin) * z).toBeLessThanOrEqual(600);
    expect(Math.max((b.hMax - b.hMin) * z / 800, (b.vMax - b.vMin) * z / 600)).toBeCloseTo(0.9);
  });

  it("a cut tile's first camera centres on the section, not the plan", () => {
    const { plan, line, tileId } = openSection();
    useStore.setState({ pendingCamera2d: null, pendingTileCameras: {} });
    const b = buildSectionScene(s().model, line, s().hiddenLayerIds).bounds!;
    const initial = initialPlanCamera(s(), tileId);
    expect(initial.y).toBeCloseTo((b.vMin + b.vMax) / 2);
    expect(initial.y).not.toBeCloseTo((plan.minY + plan.maxY) / 2);
  });
});
