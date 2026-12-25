// @vitest-environment jsdom
/**
 * Browser-test round 21:
 * 1. A 2D drawing whose content is a DXF opens framed on the whole file: the
 *    plan canvas's first camera counts the drawn underlays (as Ctrl+' does),
 *    a DXF still being read is framed once it is ready (unless the view was
 *    moved), a fit that lands before the controls exist is the camera they
 *    get, and Escape from a cut back to a plan frames its underlays too.
 * 2. A real double-click on a section marker opens the section: the action
 *    palette the first click opened has no click-away backdrop, so the
 *    second press reaches the marker and its own double-click handler.
 */
import './ui/indexedDBStub'; // must load before @state/store
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Reference, type SceneModel } from '@core/index';
import { useStore } from '@state/store';
import { useDxfDrawings } from '@state/dxf/dxfDrawings';
import type { PreparedDxf } from '@state/dxf/prepareDxf';
import { planFitCamera, underlayRefitArmed } from '@render/cameraBridge';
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
const { CameraSync, initialPlanCamera, START_PLAN_CAMERA } = await import('@render/scene2d/CameraSync');
const { ZoomExtents2D, fitBoundsOf } = await import('@render/scene2d/ZoomExtents2D');
const { ContextPalette } = await import('@ui/ContextPalette');
const { openSectionFromMarker } = await import('@render/scene2d/SectionLines2D');

const ROOT = join(__dirname, '..');
const INITIAL_STATE = useStore.getState();
const INITIAL_DXF = useDxfDrawings.getState();
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useStore.setState(INITIAL_STATE, true);
  useDxfDrawings.setState(INITIAL_DXF, true);
});
const s = () => useStore.getState();
const loadDemo = () => s().loadJson(readFileSync(join(ROOT, 'examples', 'demo.json'), 'utf8'));
const planTileId = () => Object.values(s().tiles.tiles).find((t) => t.item.kind === 'plan')!.id;

const newCamera = (): THREE.OrthographicCamera => {
  const c = new THREE.OrthographicCamera();
  c.position.set(0, 0, 100);
  return c;
};
const newControls = (): Controls =>
  Object.assign(new THREE.EventDispatcher<{ start: object }>(), { target: new THREE.Vector3(), update: () => {} });

const DXF_BOUNDS = { min: [-15000, -30000], max: [40000, 33000] };
const readyDxf = (id: string) => ({
  [id]: { status: 'ready' as const, prepared: { bounds: DXF_BOUNDS } as unknown as PreparedDxf },
});

/** The demo with its plan content removed and one DXF reference: a drawing whose only content is the DXF. */
const dxfOnlyDrawing = (): string => {
  loadDemo();
  const ref: Reference = { id: 'rdx', name: 'SURVEY.dxf', kind: 'dxf' };
  const m = s().model;
  useStore.setState({
    model: { ...m, edges: {}, walls: {}, terrains: {}, annotations: {}, groups: {}, references: { rdx: ref } } as SceneModel,
  });
  return 'rdx';
};

const mount = (tileId: string, initial: ReturnType<typeof initialPlanCamera>) =>
  render(
    <TileIdContext.Provider value={tileId}>
      <CameraSync initial={initial} />
      <ZoomExtents2D />
    </TileIdContext.Provider>,
  );

describe('1. a 2D drawing whose content is a DXF opens framed on the whole file', () => {
  it('the first camera of a plan canvas counts a ready DXF (no fit request needed)', () => {
    const id = dxfOnlyDrawing();
    useDxfDrawings.setState({ entries: readyDxf(id) });
    const tileId = planTileId();
    useStore.setState({ pendingCamera2d: null, pendingTileCameras: {} });
    const initial = initialPlanCamera(s(), tileId);
    expect(initial).toEqual({ x: (-15000 + 40000) / 2, y: (-30000 + 33000) / 2, zoom: null });

    three.camera = newCamera();
    three.controls = null;
    mount(tileId, initial);
    const fit = planFitCamera({ minX: -15000, minY: -30000, maxX: 40000, maxY: 33000 }, three.size)!;
    expect(three.camera.zoom).toBeCloseTo(fit.zoom);
  });

  it('a DXF still being read: the canvas opens where it can and frames the DXF once it is ready', () => {
    const id = dxfOnlyDrawing();
    useDxfDrawings.setState({ entries: {} });
    const tileId = planTileId();
    useStore.setState({ pendingCamera2d: null, pendingTileCameras: {} });
    const initial = initialPlanCamera(s(), tileId);
    expect(initial.zoom).toBeNull();

    three.camera = newCamera();
    three.controls = newControls();
    mount(tileId, initial);
    expect(three.camera.zoom).toBeCloseTo(START_PLAN_CAMERA.zoom);
    expect(underlayRefitArmed(three.camera)).toBe(true);

    act(() => useDxfDrawings.setState({ entries: readyDxf(id) }));
    const fit = planFitCamera(fitBoundsOf(s(), readyDxf(id), null), three.size)!;
    expect(three.camera.zoom).toBeCloseTo(fit.zoom);
    expect(three.controls.target.x).toBeCloseTo(fit.x);
    expect(underlayRefitArmed(three.camera)).toBe(false);
  });

  it('moving the view by hand while the DXF is read keeps the hand-set view', () => {
    const id = dxfOnlyDrawing();
    useDxfDrawings.setState({ entries: {} });
    const tileId = planTileId();
    useStore.setState({ pendingCamera2d: null, pendingTileCameras: {} });
    three.camera = newCamera();
    three.controls = newControls();
    mount(tileId, initialPlanCamera(s(), tileId));
    three.controls.dispatchEvent({ type: 'start' });
    three.camera.zoom = 0.33;
    act(() => useDxfDrawings.setState({ entries: readyDxf(id) }));
    expect(three.camera.zoom).toBe(0.33);
  });

  it('opening a section before the DXF is read drops the plan re-fit (the cut keeps its camera)', () => {
    // A plan with model content (a cut fit has something to frame) and a DXF still being read.
    loadDemo();
    const id = 'rdx';
    const ref: Reference = { id, name: 'SURVEY.dxf', kind: 'dxf' };
    useStore.setState({ model: { ...s().model, references: { ...s().model.references, rdx: ref } } });
    const others = Object.values(s().model.references ?? {}).filter((r) => r.kind === 'dxf' && r.id !== id);
    const ready = Object.fromEntries(others.map((r) => [r.id, readyDxf(r.id)[r.id]]));
    useDxfDrawings.setState({ entries: ready });
    const tileId = planTileId();
    useStore.setState({ pendingCamera2d: null, pendingTileCameras: {} });
    three.camera = newCamera();
    three.controls = newControls();
    mount(tileId, initialPlanCamera(s(), tileId));
    expect(underlayRefitArmed(three.camera)).toBe(true);
    act(() => {
      s().startSectionLine();
      s().placeSectionPoint([0, 0]);
      s().placeSectionPoint([5000, 0]);
    });
    const line = Object.values(s().model.sectionLines)[0];
    act(() => s().setActiveView(line.viewId));
    expect(s().tiles.tiles[tileId].item.kind).toBe('cut');
    // The section's own camera (SectionView2D frames the cut).
    three.camera.position.set(2500, 1500, 100);
    three.camera.zoom = 0.2;
    three.controls.target.set(2500, 1500, 0);
    act(() => useDxfDrawings.setState({ entries: { ...ready, ...readyDxf(id) } }));
    expect(three.camera.zoom).toBe(0.2);
    expect(three.controls.target.x).toBe(2500);
    expect(underlayRefitArmed(three.camera)).toBe(false);
  });

  it('a fit that lands before the controls exist is the camera the controls get', () => {
    loadDemo();
    const tileId = planTileId();
    useStore.setState({ pendingCamera2d: null, pendingTileCameras: {} });
    three.camera = newCamera();
    three.controls = null;
    const view = mount(tileId, { x: 1, y: 2, zoom: 0.5 });
    expect(three.camera.zoom).toBe(0.5);
    act(() => requestFit('2d', tileId));
    const fitted = three.camera.zoom;
    expect(fitted).not.toBe(0.5);

    three.controls = newControls();
    view.rerender(
      <TileIdContext.Provider value={tileId}>
        <CameraSync initial={{ x: 1, y: 2, zoom: 0.5 }} />
        <ZoomExtents2D />
      </TileIdContext.Provider>,
    );
    expect(three.camera.zoom).toBeCloseTo(fitted);
  });

  it('Escape from a cut back to a plan with no kept plan camera frames the plan with its underlays', () => {
    loadDemo();
    const ref: Reference = { id: 'rdx', name: 'SURVEY.dxf', kind: 'dxf' };
    useStore.setState({ model: { ...s().model, references: { ...s().model.references, rdx: ref } } });
    const entries = Object.fromEntries(
      Object.values(s().model.references ?? {})
        .filter((r) => r.kind === 'dxf')
        .map((r) => [r.id, readyDxf(r.id)[r.id]]),
    );
    useDxfDrawings.setState({ entries });
    act(() => {
      s().startSectionLine();
      s().placeSectionPoint([0, 0]);
      s().placeSectionPoint([5000, 0]);
    });
    const line = Object.values(s().model.sectionLines)[0];
    act(() => s().setActiveView(line.viewId));
    const tileId = Object.keys(s().tiles.tiles).find((id) => s().tiles.tiles[id].item.kind === 'cut')!;
    useStore.setState({ pendingCamera2d: null, pendingTileCameras: {} });
    three.camera = newCamera();
    three.controls = newControls();
    mount(tileId, initialPlanCamera(s(), tileId));

    act(() => s().setActiveView(null));
    const fit = planFitCamera(fitBoundsOf(s(), entries, null), three.size)!;
    expect(three.camera.zoom).toBeCloseTo(fit.zoom);
    expect(three.controls.target.x).toBeCloseTo(fit.x);
  });
});

describe('2. a real double-click on a section marker opens the section', () => {
  // The palette the first click opened has no click-away backdrop any more:
  // the second press goes straight to the marker, whose own onDoubleClick
  // (openSectionFromMarker) opens the section.
  const openMarkerPalette = () => {
    loadDemo();
    act(() => {
      s().startSectionLine();
      s().placeSectionPoint([0, 0]);
      s().placeSectionPoint([5000, 0]);
    });
    const line = Object.values(s().model.sectionLines)[0];
    act(() => {
      s().selectSectionLine(line.id);
      s().openPalette({ kind: 'sectionLine', id: line.id }, 200, 150);
    });
    const view = render(<ContextPalette />);
    return { line, view };
  };

  it('no backdrop covers the marker, so the second press reaches it', () => {
    const { line, view } = openMarkerPalette();
    expect(view.container.querySelector('.palette')).toBeTruthy();
    expect(view.container.querySelector('.palette-backdrop')).toBeNull();
    // The press lands on the canvas under the anchor: it closes the palette
    // and is not swallowed, so the marker's dblclick handler runs.
    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    let reached = 0;
    canvas.addEventListener('pointerdown', () => reached++);
    act(() => {
      fireEvent.pointerDown(canvas, { button: 0, clientX: 201, clientY: 151 });
    });
    expect(reached).toBe(1);
    expect(s().palette).toBeNull();
    act(() => openSectionFromMarker(line));
    expect(s().activeViewId).toBe(line.viewId);
    canvas.remove();
  });
});
