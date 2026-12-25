/**
 * Where pictures of 3D views are taken (v129): a page of its own, opened by
 * `pictureJob.ts` in a hidden frame, with one 3D canvas and nothing else.
 *
 * Light, shadows, quality and the shown view are module state that every 3D
 * canvas of a page shares, so taking a picture on the app's page would turn
 * its open 3D tiles. The frame is the same build with its own module state:
 * it loads the model, opens the saved view and draws it exactly as a tile
 * does, at print size and always at high quality.
 */
import { createRoot, type Root } from 'react-dom/client';
import type { RootState } from '@react-three/fiber';
import { PICTURE_MAX_BYTES, type EmbeddedImage, type Id, type ViewCamera3D } from '@core/index';
import { useStore } from '@state/store';
import { useLight3dPrefs } from '@state/realLight';
import { useVegetation3d } from '@state/vegetation3d';
import { useDisplayPrefs } from '@state/displayPrefs';
import { workTime } from '@state/workTime';
import { COLORS } from '../edgeStyle';
import { Viewport3D } from '../Viewport3D';
import { sharedTextureStore } from '../scene3d/textureStore';
import { plantingFault } from '../vegetation/pictured';
import { runInBackground } from './pageClock';
import { stillFrame, viewLoading } from './stillFrame';

export interface PictureStage {
  /** Show this model (a saved one, as JSON). */
  open: (json: string) => void;
  /** Take one of its 3D views, at this size in pixels and with this camera (null: the view's own), once everything in it stands. */
  take: (viewId: Id, size: { width: number; height: number }, camera: ViewCamera3D | null) => Promise<EmbeddedImage>;
  /** Whether the page can take the next picture after one failed: its graphics card still draws, no plant is missing and nothing it asked for hangs. */
  sound: () => boolean;
  close: () => void;
}

/** A view that does not come to rest within this much work fails: an incomplete picture is never taken, ms. */
const LIMIT_MS = 180_000;
const STEP_MS = 120;
/** The drawn frame is up to twice the picture's size, within what graphics cards give a canvas. */
const DRAWN_MAX_PX = 4096;
const DRAWN_MAX_AREA = 9_500_000;

/** A request from which nothing has come for this long hangs, ms. */
const HANGS_MS = 60_000;

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Requests under way, by when something last came of each: plant pictures and their leaf images come by `fetch`. */
const requests = new Map<symbol, number>();
const countRequests = (): void => {
  const real = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const key = Symbol();
    const heard = (): void => void requests.set(key, performance.now());
    heard();
    try {
      const res = await real(...args);
      if (!res.body) {
        requests.delete(key);
        return res;
      }
      const from = res.body.getReader();
      // It counts until all of its body is here, and is read on whether or not someone takes it.
      const read = async (to: ReadableStreamDefaultController<Uint8Array>): Promise<void> => {
        try {
          for (let part = await from.read(); !part.done; part = await from.read()) {
            heard();
            to.enqueue(part.value);
          }
          to.close();
        } catch (e) {
          to.error(e);
        } finally {
          requests.delete(key);
        }
      };
      const body = new ReadableStream<Uint8Array>({ start: (to) => void read(to) });
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (e) {
      requests.delete(key);
      throw e;
    }
  };
};

/** The parts of the 3D view that load on first need, loaded up front: none may be missing from a picture. */
const loadParts = (): Promise<unknown> =>
  Promise.all([
    import('../scene3d/RealLight3D'),
    import('../scene3d/EffectsComposer3D'),
    import('../scene3d/GlassMirrorStage3D'),
    import('../scene3d/Vegetation3D'),
  ]);

const canvas2d = (width: number, height: number): CanvasRenderingContext2D => {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d', { willReadFrequently: width < 600 });
  if (!ctx) throw new Error('This browser gives no canvas to take the picture with');
  ctx.imageSmoothingQuality = 'high';
  return ctx;
};

const toJpeg = (ctx: CanvasRenderingContext2D, quality: number): Promise<Blob> =>
  new Promise((done, fail) => ctx.canvas.toBlob((b) => (b ? done(b) : fail(new Error('The picture could not be compressed'))), 'image/jpeg', quality));

const base64 = (b: Blob): Promise<string> =>
  new Promise((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result).replace(/^[^,]*,/, ''));
    r.onerror = () => fail(r.error ?? new Error('The picture could not be read'));
    r.readAsDataURL(b);
  });

/**
 * The picture as a JPEG within the size a project can carry: less quality first, then fewer pixels.
 * It starts at 0.8: at 200 pixels to the inch of paper a higher quality adds about a tenth to the file and nothing a reader sees.
 */
const compress = async (full: CanvasRenderingContext2D): Promise<EmbeddedImage> => {
  let ctx = full;
  for (;;) {
    for (const q of [0.8, 0.74, 0.68, 0.62]) {
      const blob = await toJpeg(ctx, q);
      if (blob.size <= PICTURE_MAX_BYTES) return { mime: 'image/jpeg', data: await base64(blob), width: ctx.canvas.width, height: ctx.canvas.height };
    }
    const next = canvas2d(Math.round(ctx.canvas.width * 0.85), Math.round(ctx.canvas.height * 0.85));
    next.drawImage(full.canvas, 0, 0, next.canvas.width, next.canvas.height);
    ctx = next;
  }
};

/** Start the page's picture stage in `host`. */
export const startPictureStage = async (host: HTMLElement): Promise<PictureStage> => {
  const stopClock = runInBackground();
  countRequests();
  await loadParts();
  // In this frame's memory only: what the setters would also write to the browser belongs to the app.
  useLight3dPrefs.setState({ quality: 'high' });
  useVegetation3d.setState({ detailed: true, wind: 0, still: true });
  useDisplayPrefs.setState({ shadowsAutoOff: false, shadowsAutoOffArmed: false });
  sharedTextureStore();

  let root: Root | null = null;
  let state: (() => RootState) | null = null;
  let lost = false;
  const probe = canvas2d(160, 90);

  const draw = (): HTMLCanvasElement | null => {
    const s = state?.();
    if (!s || s.size.width === 0) return null;
    s.advance(performance.now());
    return s.gl.domElement;
  };

  /** Draw until the frame stands still with nothing left to load; returns the canvas holding it. */
  const settled = async (viewId: Id, width: number, height: number): Promise<HTMLCanvasElement> => {
    const worked = workTime(performance.now());
    const still = stillFrame();
    for (;;) {
      await wait(STEP_MS);
      const now = performance.now();
      if (lost) throw new Error('The graphics card ran out of memory');
      if (plantingFault.why) throw new Error(plantingFault.why);
      if (worked(now) > LIMIT_MS) throw new Error('The 3D view did not finish loading');
      const c = draw();
      const s = state?.();
      const { activeView3dId, pendingCamera3d } = useStore.getState();
      const sized = s?.size.width === width && s.size.height === height;
      // A tab in the background runs no ResizeObserver, which the canvas waits for: it measures itself on this event too.
      if (!sized) window.dispatchEvent(new Event('resize'));
      const ready = s?.controls && sized && activeView3dId === viewId && !pendingCamera3d;
      if (!c || !ready || requests.size > 0 || viewLoading()) {
        still.restart();
        continue;
      }
      probe.fillStyle = COLORS.background;
      probe.fillRect(0, 0, 160, 90);
      probe.drawImage(c, 0, 0, 160, 90);
      if (still.seen(now, probe.getImageData(0, 0, 160, 90).data)) return c;
    }
  };

  return {
    open: (json) => useStore.getState().loadJson(json),
    take: async (viewId, { width, height }, camera) => {
      lost = false;
      Object.assign(host.style, { width: `${width}px`, height: `${height}px` });
      const k = Math.max(1, Math.min(2, DRAWN_MAX_PX / Math.max(width, height), Math.sqrt(DRAWN_MAX_AREA / (width * height))));
      useStore.getState().openView(viewId);
      // Handed over like a loaded file's camera: the canvas takes it once it has its size.
      useStore.setState({ pendingCamera3d: camera });
      root ??= createRoot(host);
      root.render(
        <Viewport3D
          picture={{
            dpr: k,
            onState: (s) => {
              state = s;
              s().gl.domElement.addEventListener('webglcontextlost', () => (lost = true));
            },
          }}
        />,
      );
      const drawn = await settled(viewId, width, height);
      const full = canvas2d(width, height);
      full.fillStyle = COLORS.background;
      full.fillRect(0, 0, width, height);
      // The frame is on the canvas only within the task that drew it.
      draw();
      full.drawImage(drawn, 0, 0, width, height);
      return compress(full);
    },
    sound: () => !lost && !plantingFault.why && !!state?.().controls && ![...requests.values()].some((at) => performance.now() - at > HANGS_MS),
    close: () => {
      stopClock();
      const gl = state?.().gl;
      root?.unmount();
      root = null;
      state = null;
      gl?.dispose();
      gl?.forceContextLoss();
    },
  };
};
