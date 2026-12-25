/**
 * Always-on frame-time watcher, mounted inside the 2D <Canvas>. Under
 * `frameloop="demand"` its `useFrame` fires only on rendered frames — i.e. during
 * interaction (pan/zoom/drag/edit), never at idle — so watching every frame costs
 * nothing when nothing is happening.
 *
 * Each frame it measures the period since the previous frame and reads the draw
 * calls three issued. It pushes a throttled live readout for the HUD, and when a
 * frame busts the budget it captures a full {@link PerfSample} (see collect.ts).
 * It never calls `invalidate()` — watching must not itself schedule renders.
 *
 * Timing caveat: a frame whose period exceeds `IDLE_GAP_MS` is treated as the
 * first frame of a new interaction after idle (its period is mostly idle time,
 * not render cost) and skipped — so a lone multi-second gap isn't mislabelled a
 * slow frame. Sustained interaction lag (the actual complaint) is caught on the
 * frames that follow.
 */

import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { usePerf, setSnapshotImpl } from './perfStore';
import { collectSample } from './collect';

const BUDGET_MS = 32; // slower than ~30fps during interaction → worth capturing
const IDLE_GAP_MS = 500; // a longer period is an idle boundary, not a slow frame
const LIVE_THROTTLE_MS = 200; // HUD readout updates ≤5×/s to avoid React churn
const CAPTURE_COOLDOWN_MS = 800; // ≤1 auto-capture/window so one drag can't flood `worst`

export const PerfRecorder = () => {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const advance = useThree((s) => s.advance);
  const lastTs = useRef<number | null>(null);
  const lastDt = useRef(0);
  const lastLive = useRef(0);
  const lastCapture = useRef(0);
  const lastRenderMs = useRef(0);

  // Time the WebGL render itself, so a captured slow frame says whether the
  // cost is draw submission (`renderMs` high → too many draw calls / GPU state
  // churn) or everything else in the frame — React commits, store work, GC
  // (`ms - renderMs` high). The two need entirely different fixes.
  useEffect(() => {
    const orig = gl.render.bind(gl);
    gl.render = ((...args: Parameters<typeof orig>) => {
      const t0 = performance.now();
      const out = orig(...args);
      lastRenderMs.current = performance.now() - t0;
      return out;
    }) as typeof gl.render;
    return () => {
      gl.render = orig;
    };
  }, [gl]);

  // Wire the DOM HUD's "snapshot now" button to a capture built from this loop.
  useEffect(() => {
    setSnapshotImpl(() => {
      usePerf.getState().add(collectSample(gl, scene, lastDt.current, 'manual', lastRenderMs.current));
    });
    return () => setSnapshotImpl(null);
  }, [gl, scene]);

  // Dev-only debug hook: lets scripted profiling (console / agent evals) drive
  // frames synchronously via r3f's advance() — works even in a hidden tab where
  // rAF is frozen — and time gl.render directly. No-op in production builds.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as Record<string, unknown>).__caddPerfDebug = { gl, scene, advance };
    return () => {
      delete (window as unknown as Record<string, unknown>).__caddPerfDebug;
    };
  }, [gl, scene, advance]);

  useFrame(() => {
    const now = performance.now();
    const prev = lastTs.current;
    lastTs.current = now;
    if (prev === null) return; // first frame — no interval yet
    const dt = now - prev;
    lastDt.current = dt;
    const calls = gl.info.render.calls;

    if (now - lastLive.current > LIVE_THROTTLE_MS) {
      lastLive.current = now;
      usePerf.getState().setLive(Math.round(dt * 10) / 10, calls);
    }

    if (dt >= BUDGET_MS && dt < IDLE_GAP_MS && now - lastCapture.current > CAPTURE_COOLDOWN_MS) {
      lastCapture.current = now;
      // renderMs is the PREVIOUS frame's gl.render time — this useFrame runs
      // before the current frame renders. Same frame class either way: under
      // sustained lag (the case captures exist for) consecutive frames match.
      usePerf.getState().add(collectSample(gl, scene, dt, 'auto', lastRenderMs.current));
    }
  });

  return null;
};
