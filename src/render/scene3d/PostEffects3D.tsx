/**
 * 3D screen effects switch, mounted once per 3D canvas.
 * Off (the default) mounts nothing that draws, so the canvas renders exactly
 * as before. On, it loads the composer (`EffectsComposer3D.tsx`) on demand,
 * so the effects libraries stay out of the main bundle until someone turns
 * them on. Realistic light always draws through it: haze and bloom work on the
 * scene's own light, before tone mapping.
 *
 * The composer draws the frame at useFrame priority 1, so the gizmo's Hud has
 * to move to 2 while it runs (at 1 the Hud renders the scene itself, over the
 * effects). `children` receives whether the composer is live, not merely
 * switched on: while its chunk loads, or if the load fails, R3F keeps drawing
 * and the Hud stays at 1.
 */
import { Suspense, lazy, useEffect, useState, type ReactNode } from 'react';
import { useThree } from '@react-three/fiber';
import { useLight3dPrefs, useQuality3d } from '@state/realLight';
import { usePlantsStand } from '../vegetation/pictured';
import { ChunkBoundary } from './ChunkBoundary';
import { EarlyFrames3D } from './EarlyFrames3D';
import { useLight3d } from './Light3D';
import { MovingPicture3D } from './MovingPicture3D';
import { previewMode } from './adaptiveScale';

const EffectsComposer3D = lazy(() => import('./EffectsComposer3D'));

/** Frame timing for scripted checks (dev): synchronous frames, GPU-finished each. */
const FrameTimer = () => {
  const gl = useThree((s) => s.gl);
  const advance = useThree((s) => s.advance);
  const get = useThree((s) => s.get);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as Record<string, unknown>;
    const ctx = gl.getContext();
    const px = new Uint8Array(4);
    const measure = (frames = 30): { meanMs: number; medianMs: number } => {
      const times: number[] = [];
      for (let i = 0; i < frames; i++) {
        const t0 = performance.now();
        advance(t0);
        ctx.readPixels(0, 0, 1, 1, ctx.RGBA, ctx.UNSIGNED_BYTE, px);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      return { meanMs: times.reduce((a, b) => a + b, 0) / frames, medianMs: times[Math.floor(frames / 2)] };
    };
    // `state()` gives the canvas's R3F state (camera, controls) for scripted camera moves.
    w.__caddFrame3d = { gl, measure, state: get };
    let active = true;
    let detach: (() => void) | undefined;
    if (import.meta.env.DEV && new URLSearchParams(location.search).get('bench') === 'orbit') {
      void import('../../../scripts/stress/viewportBenchmark').then(({ attachBenchmark }) => {
        if (active) detach = attachBenchmark(get);
      });
    }
    return () => {
      active = false;
      detach?.();
      if ((w.__caddFrame3d as { gl?: unknown } | undefined)?.gl === gl) delete w.__caddFrame3d;
    };
  }, [gl, advance, get]);
  return null;
};

export const PostEffects3D = ({ children, liveView }: { liveView: boolean; children: (composerLive: boolean) => ReactNode }) => {
  const { on, effects, bloom } = useLight3d();
  const quality = useQuality3d();
  const automatic = useLight3dPrefs((s) => s.quality === 'auto');
  const preview = previewMode(liveView, automatic, quality);
  const runs = on || effects !== 'off';
  const [live, setLive] = useState(false);
  // Manual Laptop retains its plant-only reduction in plain views.
  const plants = usePlantsStand();
  const lean = !runs && (preview === 'adaptive' || (plants && preview === 'laptop'));
  return (
    <>
      {import.meta.env.DEV && liveView && <FrameTimer />}
      {runs && (
        <ChunkBoundary what="3D effects">
          <Suspense fallback={on && <EarlyFrames3D />}>
            <EffectsComposer3D mode={effects} bloom={on ? bloom : 0} daylight={on} quality={quality} preview={preview} onLive={setLive} />
          </Suspense>
        </ChunkBoundary>
      )}
      {lean && <MovingPicture3D quality={quality} preview={preview} />}
      {children((live && runs) || lean)}
    </>
  );
};
