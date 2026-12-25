// @vitest-environment jsdom
/**
 * The picture stage in a browser tab that is in the background, where neither
 * a ResizeObserver nor an animation frame ever comes: the first picture is
 * taken and so is one of another size. The 3D view is stood in for by one that
 * measures itself with the hook the 3D canvas uses and is complete once an
 * animation frame has run, like the real one's bodies.
 */
import './indexedDBStub'; // must load before @state/store
import { useEffect, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useMeasure from 'react-use-measure';
import Module from 'manifold-3d';

vi.mock('../../src/render/Viewport3D', () => ({
  Viewport3D: ({ picture }: { picture: { onState: (get: () => unknown) => void } }) => {
    const [ref, size] = useMeasure({ scroll: true, debounce: { scroll: 50, resize: 0 } });
    const [drawn, setDrawn] = useState(false);
    const state = useRef<unknown>(null);
    const canvas = useRef(document.createElement('canvas'));
    state.current = { size, controls: drawn ? {} : null, scene: { fog: null }, camera: {}, advance: () => undefined, gl: { domElement: canvas.current, dispose: () => undefined, forceContextLoss: () => undefined } };
    const { onState } = picture;
    useEffect(() => {
      onState(() => state.current);
      requestAnimationFrame(() => setDrawn(true));
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div ref={ref} />;
  },
}));

import { emptyModel, serializeModel, setBooleanEngine } from '@core/index';
import { startPictureStage } from '@render/picture/pictureStage';

const host = document.createElement('div');
/** Runs what the page asks of a worker's clock. */
class TimerWorker {
  onmessage: ((e: { data: number }) => void) | null = null;
  private static readonly later = globalThis.setTimeout.bind(globalThis);
  postMessage({ id, ms }: { id: number; ms: number }): void {
    TimerWorker.later(() => this.onmessage?.({ data: id }), ms);
  }
  terminate(): void {}
}

beforeEach(async () => {
  const wasm = await Module();
  wasm.setup();
  setBooleanEngine(wasm);
  document.body.append(host);
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('Worker', TimerWorker);
  vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => {
    const [width, height] = [parseFloat(host.style.width) || 0, parseFloat(host.style.height) || 0];
    return { left: 0, top: 0, x: 0, y: 0, width, height, right: width, bottom: height } as DOMRect;
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((function (this: HTMLCanvasElement) {
    return { canvas: this, fillRect: () => undefined, drawImage: () => undefined, getImageData: () => ({ data: new Uint8ClampedArray(4) }) };
  }) as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob(['picture'])));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  host.remove();
});

describe('pictures taken with the tab in the background', () => {
  it('start, and go on with a frame of another size in the same page', async () => {
    const m = emptyModel();
    m.views.v3 = { id: 'v3', name: 'Garden side', kind: '3d', scale: 100, camera3d: { position: [-9000, -12_000, 5000], target: [0, 0, 1500] } };
    const stage = await startPictureStage(host);
    stage.open(serializeModel(m));
    // The camera is handed over to the 3D canvas, which is not here to take it.
    const first = await stage.take('v3', { width: 2550, height: 1658 }, null);
    expect([first.width, first.height]).toEqual([2550, 1658]);
    expect(stage.sound()).toBe(true);
    const second = await stage.take('v3', { width: 1417, height: 945 }, null);
    expect([second.width, second.height]).toEqual([1417, 945]);
    stage.close();
  }, 40_000);
});
